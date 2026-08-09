import { SecretsManagerClient, ListSecretsCommand, GetSecretValueCommand } from "@aws-sdk/client-secrets-manager";
import { slugify } from "../../shared/index.js";
import {
  ImportSourceAuthError,
  pooledMap,
  withRetry,
  type ImportSource,
  type SourceNode,
} from "../../lib/import-source.js";

export interface AwsSecretsManagerSourceOptions {
  region?: string;
  concurrency?: number;
  client?: Pick<SecretsManagerClient, "send">;
}

interface AwsRef {
  name: string;
  key: string;
}

/** AWS Secrets Manager names are flat and `/`-delimited by convention (no native project/
 *  environment hierarchy) — this adapter groups by the first two path segments into one node per
 *  (project, environment) pair, per docs/features/migration-importers.md's source table.
 *  `ListSecretsCommand` only ever returns names/metadata, never values, so `discover()` never
 *  pulls a plaintext value across the wire — only `fetch()` does, via `GetSecretValueCommand`. */
export class AwsSecretsManagerSource implements ImportSource {
  kind = "aws-secrets-manager" as const;
  skipped: Array<{ path: string[]; reason: string }> = [];
  private client: Pick<SecretsManagerClient, "send">;
  private concurrency: number;

  constructor(opts: AwsSecretsManagerSourceOptions = {}) {
    this.client = opts.client ?? new SecretsManagerClient({ region: opts.region });
    this.concurrency = opts.concurrency ?? 4;
  }

  /** No STS dependency for a plain identity string — a scoped `ListSecrets` call both proves
   *  the SDK's default credential chain resolved to *something* usable and doubles as the
   *  cheapest possible connectivity check. */
  async authenticate(): Promise<{ identity: string }> {
    try {
      await withRetry(() => this.client.send(new ListSecretsCommand({ MaxResults: 1 })));
    } catch (err) {
      const name = (err as { name?: string })?.name ?? "";
      if (/Credential|UnrecognizedClient|AccessDenied|ExpiredToken/i.test(name)) {
        throw new ImportSourceAuthError(
          `AWS rejected the request (${name}). Set AWS_ACCESS_KEY_ID/AWS_SECRET_ACCESS_KEY (or another entry in the SDK's default credential chain) with read access to Secrets Manager.`
        );
      }
      throw err;
    }
    return { identity: "AWS Secrets Manager (SDK default credential chain)" };
  }

  async discover(): Promise<SourceNode[]> {
    const groups = new Map<string, AwsRef[]>();
    let nextToken: string | undefined;
    do {
      const res = await withRetry(() => this.client.send(new ListSecretsCommand({ NextToken: nextToken })));
      for (const secret of res.SecretList ?? []) {
        const name = secret.Name;
        if (!name) continue;
        const segments = name.split("/").filter(Boolean);
        if (segments.length < 3) {
          this.skipped.push({ path: [name], reason: `doesn't match the "<project>/<env>/<key>" naming convention` });
          continue;
        }
        const [project, env, ...keyParts] = segments;
        const groupKey = `${project}/${env}`;
        const list = groups.get(groupKey) ?? [];
        list.push({ name, key: keyParts.join("/") });
        groups.set(groupKey, list);
      }
      nextToken = res.NextToken;
    } while (nextToken);

    return Array.from(groups.entries()).map(([groupKey, refs]) => ({
      path: groupKey.split("/"),
      secretCount: refs.length,
      ref: refs,
    }));
  }

  async fetch(node: SourceNode): Promise<Record<string, string>> {
    const refs = node.ref as AwsRef[];
    const values = await pooledMap(refs, this.concurrency, async (ref) => {
      const res = await withRetry(() => this.client.send(new GetSecretValueCommand({ SecretId: ref.name })));
      return [ref.key, res.SecretString ?? ""] as const;
    });
    return Object.fromEntries(values);
  }

  defaultMap(node: SourceNode): { project: string; environment: string } {
    const [project, env] = node.path;
    return { project: slugify(project), environment: slugify(env) };
  }
}

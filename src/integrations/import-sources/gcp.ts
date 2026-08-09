import { SecretManagerServiceClient } from "@google-cloud/secret-manager";
import { slugify } from "../../shared/index.js";
import {
  ImportSourceAuthError,
  pooledMap,
  withRetry,
  type ImportSource,
  type SourceNode,
} from "../../lib/import-source.js";

export interface GcpSourceOptions {
  /** the GCP project ID to scan (distinct from the Vaultic --project override) */
  gcpProject: string;
  concurrency?: number;
  client?: Pick<SecretManagerServiceClient, "listSecretsAsync" | "accessSecretVersion">;
}

interface GcpRef {
  secretId: string;
  key: string;
}

/** GCP Secret Manager secrets are flat, one payload per secret, with optional labels. Mapping
 *  (per docs/features/migration-importers.md's source table): the `project`/`env` labels win
 *  when both are present; otherwise the secret ID is split on "-" into
 *  `<project>-<env>-<key...>`. `listSecretsAsync` only ever returns metadata — `discover()` never
 *  touches a payload, only `fetch()`'s `accessSecretVersion` does. */
export class GcpSource implements ImportSource {
  kind = "gcp" as const;
  skipped: Array<{ path: string[]; reason: string }> = [];
  private client: Pick<SecretManagerServiceClient, "listSecretsAsync" | "accessSecretVersion">;
  private gcpProject: string;
  private concurrency: number;

  constructor(opts: GcpSourceOptions) {
    this.client = opts.client ?? new SecretManagerServiceClient();
    this.gcpProject = opts.gcpProject;
    this.concurrency = opts.concurrency ?? 4;
  }

  private parent(): string {
    return `projects/${this.gcpProject}`;
  }

  async authenticate(): Promise<{ identity: string }> {
    try {
      const iterable = this.client.listSecretsAsync({ parent: this.parent(), pageSize: 1 });
      // eslint-disable-next-line @typescript-eslint/no-unused-vars
      for await (const _secret of iterable) break;
    } catch (err) {
      throw new ImportSourceAuthError(
        `GCP rejected the request for project "${this.gcpProject}": ${err instanceof Error ? err.message : err}. ` +
          `Set GOOGLE_APPLICATION_CREDENTIALS to a service account key with Secret Manager read access.`
      );
    }
    return { identity: `GCP Secret Manager (Application Default Credentials, project ${this.gcpProject})` };
  }

  async discover(): Promise<SourceNode[]> {
    const groups = new Map<string, GcpRef[]>();
    const iterable = this.client.listSecretsAsync({ parent: this.parent() });
    for await (const secret of iterable) {
      const secretId = secret.name?.split("/").pop();
      if (!secretId) continue;
      const labels = secret.labels ?? {};
      let project: string;
      let env: string;
      let key: string;
      if (labels.project && labels.env) {
        project = labels.project;
        env = labels.env;
        key = secretId;
      } else {
        const segments = secretId.split("-");
        if (segments.length < 3) {
          this.skipped.push({
            path: [secretId],
            reason: `no "project"/"env" labels and secret ID doesn't split into "<project>-<env>-<key...>"`,
          });
          continue;
        }
        [project, env] = segments;
        key = segments.slice(2).join("-");
      }
      const groupKey = `${project}/${env}`;
      const list = groups.get(groupKey) ?? [];
      list.push({ secretId, key });
      groups.set(groupKey, list);
    }
    return Array.from(groups.entries()).map(([groupKey, refs]) => ({
      path: groupKey.split("/"),
      secretCount: refs.length,
      ref: refs,
    }));
  }

  async fetch(node: SourceNode): Promise<Record<string, string>> {
    const refs = node.ref as GcpRef[];
    const values = await pooledMap(refs, this.concurrency, async (ref) => {
      const [res] = await withRetry(() =>
        this.client.accessSecretVersion({ name: `${this.parent()}/secrets/${ref.secretId}/versions/latest` })
      );
      return [ref.key, res.payload?.data?.toString() ?? ""] as const;
    });
    return Object.fromEntries(values);
  }

  defaultMap(node: SourceNode): { project: string; environment: string } {
    const [project, env] = node.path;
    return { project: slugify(project), environment: slugify(env) };
  }
}

import { SecretClient } from "@azure/keyvault-secrets";
import { DefaultAzureCredential } from "@azure/identity";
import { slugify } from "../../shared/index.js";
import {
  ImportSourceAuthError,
  pooledMap,
  withRetry,
  type ImportSource,
  type SourceNode,
} from "../../lib/import-source.js";

export interface AzureKeyVaultSourceOptions {
  vaultUrl: string;
  /** Vaultic project name to map every secret in this vault into (a vault has no further
   *  sub-hierarchy — see the source table's "vault -> project" mapping). Defaults to the vault's
   *  hostname label. */
  project?: string;
  concurrency?: number;
  client?: Pick<SecretClient, "listPropertiesOfSecrets" | "getSecret">;
}

interface AzureRef {
  name: string;
  key: string;
}

/** One Key Vault, flat secret names. Mapping (per docs/features/migration-importers.md's source
 *  table): the vault itself becomes one Vaultic project; a secret name's first `-`-delimited
 *  segment becomes the environment, the rest becomes the key (e.g. "prod-database-url" ->
 *  environment "prod", key "DATABASE_URL"). `listPropertiesOfSecrets` never returns values —
 *  only `fetch()`'s `getSecret` does. */
export class AzureKeyVaultSource implements ImportSource {
  kind = "azure-keyvault" as const;
  skipped: Array<{ path: string[]; reason: string }> = [];
  private client: Pick<SecretClient, "listPropertiesOfSecrets" | "getSecret">;
  private project: string;
  private concurrency: number;

  constructor(opts: AzureKeyVaultSourceOptions) {
    this.client = opts.client ?? new SecretClient(opts.vaultUrl, new DefaultAzureCredential());
    this.project = opts.project ?? new URL(opts.vaultUrl).hostname.split(".")[0];
    this.concurrency = opts.concurrency ?? 4;
  }

  async authenticate(): Promise<{ identity: string }> {
    try {
      const iterable = this.client.listPropertiesOfSecrets();
      // eslint-disable-next-line @typescript-eslint/no-unused-vars
      for await (const _props of iterable) break;
    } catch (err) {
      throw new ImportSourceAuthError(
        `Azure rejected the request: ${err instanceof Error ? err.message : err}. Set AZURE_TENANT_ID/` +
          `AZURE_CLIENT_ID/AZURE_CLIENT_SECRET (or another entry in DefaultAzureCredential's chain) with read ` +
          `access to this vault's secrets.`
      );
    }
    return { identity: `Azure Key Vault (DefaultAzureCredential, project "${this.project}")` };
  }

  async discover(): Promise<SourceNode[]> {
    const groups = new Map<string, AzureRef[]>();
    for await (const props of this.client.listPropertiesOfSecrets()) {
      if (!props.enabled) continue;
      const segments = props.name.split("-");
      if (segments.length < 2) {
        this.skipped.push({ path: [props.name], reason: `doesn't match the "<env>-<key...>" naming convention` });
        continue;
      }
      const [env, ...keyParts] = segments;
      const list = groups.get(env) ?? [];
      list.push({ name: props.name, key: keyParts.join("-") });
      groups.set(env, list);
    }
    return Array.from(groups.entries()).map(([env, refs]) => ({
      path: [this.project, env],
      secretCount: refs.length,
      ref: refs,
    }));
  }

  async fetch(node: SourceNode): Promise<Record<string, string>> {
    const refs = node.ref as AzureRef[];
    const values = await pooledMap(refs, this.concurrency, async (ref) => {
      const secret = await withRetry(() => this.client.getSecret(ref.name));
      return [ref.key, secret.value ?? ""] as const;
    });
    return Object.fromEntries(values);
  }

  defaultMap(node: SourceNode): { project: string; environment: string } {
    const [project, env] = node.path;
    return { project: slugify(project), environment: slugify(env) };
  }
}

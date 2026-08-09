import { slugify } from "../../shared/index.js";
import { ImportSourceAuthError, withRetry, type ImportSource, type SourceNode } from "../../lib/import-source.js";

export interface VaultSourceOptions {
  /** defaults to $VAULT_ADDR */
  addr?: string;
  /** defaults to $VAULT_TOKEN */
  token?: string;
  /** the KV mount, e.g. "secret" */
  mount: string;
  /** path prefix within the mount to scan, e.g. "myapp/" (empty scans the whole mount) */
  basePath?: string;
  /** KV v1 and v2 use different API paths with no reliable way to detect which is in use from
   *  the mount alone — required rather than probed, per docs/features/migration-importers.md's
   *  "Open questions". */
  kvVersion: 1 | 2;
  fetchFn?: typeof fetch;
}

/** HashiCorp Vault's KV secrets engine — see https://developer.hashicorp.com/vault/api-docs/secret/kv.
 *  Every leaf path is itself a key/value map (like a Doppler config or an env file), so unlike
 *  the AWS/GCP/Azure adapters there's no grouping step: one leaf path = one SourceNode = one
 *  Vaultic environment, per the "last path segment -> environment, parent -> project" mapping in
 *  docs/features/migration-importers.md's source table. */
export class VaultSource implements ImportSource {
  kind = "vault" as const;
  private addr: string;
  private token: string;
  private mount: string;
  private basePath: string;
  private kvVersion: 1 | 2;
  private fetchFn: typeof fetch;

  constructor(opts: VaultSourceOptions) {
    const addr = opts.addr ?? process.env.VAULT_ADDR;
    const token = opts.token ?? process.env.VAULT_TOKEN;
    if (!addr) throw new ImportSourceAuthError("No Vault address found. Set VAULT_ADDR to your Vault server's URL.");
    if (!token) throw new ImportSourceAuthError("No Vault token found. Set VAULT_TOKEN to a token with read access.");
    this.addr = addr.replace(/\/$/, "");
    this.token = token;
    this.mount = opts.mount;
    this.basePath = (opts.basePath ?? "").replace(/^\/|\/$/g, "");
    this.kvVersion = opts.kvVersion;
    this.fetchFn = opts.fetchFn ?? fetch;
  }

  private async vaultRequest<T>(method: string, urlPath: string): Promise<T> {
    return withRetry(async () => {
      const res = await this.fetchFn(`${this.addr}/v1/${urlPath}`, {
        method,
        headers: { "X-Vault-Token": this.token },
      });
      if (res.status === 403 || res.status === 401) {
        throw new ImportSourceAuthError(`Vault rejected VAULT_TOKEN (${res.status}) for ${urlPath}`);
      }
      if (res.status === 404) return { data: null } as T;
      if (!res.ok) throw new Error(`Vault request to ${urlPath} failed: ${res.status} ${await res.text()}`);
      return res.json() as Promise<T>;
    });
  }

  private listUrl(path: string): string {
    return this.kvVersion === 2 ? `${this.mount}/metadata/${path}` : `${this.mount}/${path}`;
  }

  private dataUrl(path: string): string {
    return this.kvVersion === 2 ? `${this.mount}/data/${path}` : `${this.mount}/${path}`;
  }

  async authenticate(): Promise<{ identity: string }> {
    const res = await this.vaultRequest<{ data?: { display_name?: string; id?: string } }>(
      "GET",
      "auth/token/lookup-self"
    );
    return { identity: res.data?.display_name ?? res.data?.id ?? "vault token" };
  }

  private async walk(path: string, out: string[]): Promise<void> {
    const res = await this.vaultRequest<{ data: { keys: string[] } | null }>("LIST", this.listUrl(path));
    for (const entry of res.data?.keys ?? []) {
      const childPath = `${path}${entry}`;
      if (entry.endsWith("/")) {
        await this.walk(childPath, out);
      } else {
        out.push(childPath);
      }
    }
  }

  async discover(): Promise<SourceNode[]> {
    const leafPaths: string[] = [];
    await this.walk(this.basePath ? `${this.basePath}/` : "", leafPaths);

    const nodes: SourceNode[] = [];
    for (const leafPath of leafPaths) {
      // Vault has no "field names only" endpoint for a single KV entry (unlike its own LIST for
      // enumerating child paths) — getting an accurate secretCount means reading the entry, same
      // documented tradeoff as the Doppler adapter's `secrets/names` fallback. The value is
      // discarded immediately; nothing beyond the count is retained here.
      const res = await this.vaultRequest<{ data: Record<string, unknown> | { data: Record<string, unknown> } | null }>(
        "GET",
        this.dataUrl(leafPath)
      );
      const data = this.kvVersion === 2 ? (res.data as { data: Record<string, unknown> } | null)?.data : (res.data as Record<string, unknown> | null);
      if (!data) continue;
      nodes.push({ path: leafPath.split("/").filter(Boolean), secretCount: Object.keys(data).length });
    }
    return nodes;
  }

  async fetch(node: SourceNode): Promise<Record<string, string>> {
    const leafPath = node.path.join("/");
    const res = await this.vaultRequest<{ data: Record<string, unknown> | { data: Record<string, unknown> } | null }>(
      "GET",
      this.dataUrl(leafPath)
    );
    const data = this.kvVersion === 2 ? (res.data as { data: Record<string, unknown> } | null)?.data : (res.data as Record<string, unknown> | null);
    const values: Record<string, string> = {};
    for (const [k, v] of Object.entries(data ?? {})) values[k] = String(v);
    return values;
  }

  defaultMap(node: SourceNode): { project: string; environment: string } {
    const environment = slugify(node.path[node.path.length - 1] ?? "default");
    const project = slugify(node.path.slice(0, -1).join("-")) || "default";
    return { project, environment };
  }
}

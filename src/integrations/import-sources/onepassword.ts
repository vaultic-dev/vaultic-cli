import { slugify } from "../../shared/index.js";
import { ImportSourceAuthError, withRetry, type ImportSource, type SourceNode } from "../../lib/import-source.js";

export interface OnePasswordSourceOptions {
  /** defaults to $OP_CONNECT_HOST */
  connectHost?: string;
  /** defaults to $OP_CONNECT_TOKEN */
  connectToken?: string;
  fetchFn?: typeof fetch;
}

interface OpVault {
  id: string;
  name: string;
}
interface OpItemSummary {
  id: string;
  vaultId: string;
  title: string;
  category: string;
}
interface OpField {
  label?: string;
  purpose?: string;
  value?: string;
  type?: string;
}
interface OpItem {
  fields?: OpField[];
}

/** 1Password's items have multiple fields, attachments, and arbitrary types — a poor fit for a
 *  flat key/value environment. Per docs/features/migration-importers.md's "Open questions", v1
 *  supports only the "Password" and "API Credential" item categories and skips everything else
 *  with a printed list (`skipped`) rather than guessing at a mapping for arbitrary item schemas.
 *  Talks to a 1Password Connect server — see https://developer.1password.com/docs/connect/connect-api-reference. */
const SUPPORTED_CATEGORIES = new Set(["PASSWORD", "API_CREDENTIAL"]);

export class OnePasswordSource implements ImportSource {
  kind = "1password" as const;
  skipped: Array<{ path: string[]; reason: string }> = [];
  private host: string;
  private token: string;
  private fetchFn: typeof fetch;

  constructor(opts: OnePasswordSourceOptions = {}) {
    const host = opts.connectHost ?? process.env.OP_CONNECT_HOST;
    const token = opts.connectToken ?? process.env.OP_CONNECT_TOKEN;
    if (!host) {
      throw new ImportSourceAuthError("No 1Password Connect host found. Set OP_CONNECT_HOST to your Connect server's URL.");
    }
    if (!token) {
      throw new ImportSourceAuthError("No 1Password Connect token found. Set OP_CONNECT_TOKEN to a Connect access token.");
    }
    this.host = host.replace(/\/$/, "");
    this.token = token;
    this.fetchFn = opts.fetchFn ?? fetch;
  }

  private async get<T>(path: string): Promise<T> {
    return withRetry(async () => {
      const res = await this.fetchFn(`${this.host}${path}`, {
        headers: { authorization: `Bearer ${this.token}`, accept: "application/json" },
      });
      if (res.status === 401 || res.status === 403) {
        throw new ImportSourceAuthError(`1Password Connect rejected OP_CONNECT_TOKEN (${res.status})`);
      }
      if (!res.ok) throw new Error(`1Password Connect request to ${path} failed: ${res.status} ${await res.text()}`);
      return res.json() as Promise<T>;
    });
  }

  async authenticate(): Promise<{ identity: string }> {
    const vaults = await this.get<OpVault[]>("/v1/vaults");
    return { identity: `1Password Connect (${vaults.length} vault(s) visible to this token)` };
  }

  async discover(): Promise<SourceNode[]> {
    const nodes: SourceNode[] = [];
    const vaults = await this.get<OpVault[]>("/v1/vaults");
    for (const vault of vaults) {
      const items = await this.get<OpItemSummary[]>(`/v1/vaults/${vault.id}/items`);
      for (const item of items) {
        if (!SUPPORTED_CATEGORIES.has(item.category)) {
          this.skipped.push({
            path: [vault.name, item.title],
            reason: `item category "${item.category}" isn't Password or API Credential (v1 supports only those two)`,
          });
          continue;
        }
        nodes.push({
          path: [vault.name, item.title],
          secretCount: -1, // 1Password's item-list endpoint doesn't include field counts
          ref: { vaultId: vault.id, itemId: item.id },
        });
      }
    }
    return nodes;
  }

  async fetch(node: SourceNode): Promise<Record<string, string>> {
    const { vaultId, itemId } = node.ref as { vaultId: string; itemId: string };
    const item = await this.get<OpItem>(`/v1/vaults/${vaultId}/items/${itemId}`);
    const values: Record<string, string> = {};
    for (const field of item.fields ?? []) {
      if (field.value === undefined || field.value === "") continue;
      const label = field.label || field.purpose || field.type || "value";
      values[label] = field.value;
    }
    return values;
  }

  defaultMap(node: SourceNode): { project: string; environment: string } {
    const [vault, item] = node.path;
    return { project: slugify(vault), environment: slugify(item) };
  }
}

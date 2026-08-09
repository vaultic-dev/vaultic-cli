import { slugify } from "../../shared/index.js";
import { ImportSourceAuthError, withRetry, type ImportSource, type SourceNode } from "../../lib/import-source.js";

export interface InfisicalSourceOptions {
  /** defaults to $INFISICAL_API_URL, then https://app.infisical.com/api */
  apiUrl?: string;
  /** defaults to $INFISICAL_TOKEN (a service token or machine identity access token) */
  token?: string;
  fetchFn?: typeof fetch;
}

interface InfisicalWorkspace {
  id: string;
  name: string;
}
interface InfisicalEnvironment {
  name: string;
  slug: string;
}
interface InfisicalRawSecret {
  secretKey: string;
  secretValue: string;
}

/** Infisical's own hierarchy is already project -> environment, the same shape as Vaultic's — a
 *  direct 1:1 default mapping, per docs/features/migration-importers.md's source table. Talks to
 *  the Infisical REST API (https://infisical.com/docs/api-reference/overview/introduction). */
export class InfisicalSource implements ImportSource {
  kind = "infisical" as const;
  private apiUrl: string;
  private token: string;
  private fetchFn: typeof fetch;

  constructor(opts: InfisicalSourceOptions = {}) {
    const token = opts.token ?? process.env.INFISICAL_TOKEN;
    if (!token) {
      throw new ImportSourceAuthError(
        "No Infisical token found. Set INFISICAL_TOKEN to a service token or machine identity access token with read access."
      );
    }
    this.apiUrl = (opts.apiUrl ?? process.env.INFISICAL_API_URL ?? "https://app.infisical.com/api").replace(/\/$/, "");
    this.token = token;
    this.fetchFn = opts.fetchFn ?? fetch;
  }

  private async get<T>(path: string): Promise<T> {
    return withRetry(async () => {
      const res = await this.fetchFn(`${this.apiUrl}${path}`, {
        headers: { authorization: `Bearer ${this.token}`, accept: "application/json" },
      });
      if (res.status === 401 || res.status === 403) {
        throw new ImportSourceAuthError(`Infisical rejected INFISICAL_TOKEN (${res.status})`);
      }
      if (!res.ok) throw new Error(`Infisical request to ${path} failed: ${res.status} ${await res.text()}`);
      return res.json() as Promise<T>;
    });
  }

  async authenticate(): Promise<{ identity: string }> {
    const { workspaces } = await this.get<{ workspaces: InfisicalWorkspace[] }>("/v2/workspace");
    return { identity: `Infisical (${workspaces.length} project(s) visible to this token)` };
  }

  async discover(): Promise<SourceNode[]> {
    const nodes: SourceNode[] = [];
    const { workspaces } = await this.get<{ workspaces: InfisicalWorkspace[] }>("/v2/workspace");
    for (const ws of workspaces) {
      const { workspace } = await this.get<{ workspace: { environments: InfisicalEnvironment[] } }>(
        `/v1/workspace/${ws.id}/environments`
      );
      for (const env of workspace.environments) {
        // No values-free secret count endpoint — set unknown rather than pulling values just to
        // count them (same posture as the 1Password adapter's item-list response).
        nodes.push({ path: [ws.name, env.slug], secretCount: -1, ref: { workspaceId: ws.id, environment: env.slug } });
      }
    }
    return nodes;
  }

  async fetch(node: SourceNode): Promise<Record<string, string>> {
    const { workspaceId, environment } = node.ref as { workspaceId: string; environment: string };
    const { secrets } = await this.get<{ secrets: InfisicalRawSecret[] }>(
      `/v3/secrets/raw?workspaceId=${encodeURIComponent(workspaceId)}&environment=${encodeURIComponent(environment)}&secretPath=%2F`
    );
    const values: Record<string, string> = {};
    for (const secret of secrets) values[secret.secretKey] = secret.secretValue;
    return values;
  }

  defaultMap(node: SourceNode): { project: string; environment: string } {
    const [project, environment] = node.path;
    return { project: slugify(project), environment: slugify(environment) };
  }
}

import { slugify } from "../../shared/index.js";
import { ImportSourceAuthError, withRetry, type ImportSource, type SourceNode } from "../../lib/import-source.js";

const API_BASE = "https://api.doppler.com";

/** Doppler config names for root (non-branch) configs follow this convention; branch configs
 *  are suffixed (e.g. "dev_feature-x") and left as-is — mapped to their own environment rather
 *  than collapsed into the root one, since that's what the user actually created in Doppler. */
const CONFIG_NAME_TO_ENV: Record<string, string> = {
  dev: "development",
  stg: "staging",
  prd: "production",
};

export interface DopplerSourceOptions {
  /** defaults to $DOPPLER_TOKEN */
  token?: string;
  fetchFn?: typeof fetch;
}

interface DopplerProject {
  slug: string;
}
interface DopplerConfig {
  name: string;
  project: string;
}

/** Doppler's Enterprise API — see https://docs.doppler.com/reference. All calls go through
 *  `fetchFn` (defaults to the global fetch) so tests can inject a mock, same pattern as
 *  integrations/github.ts. */
export class DopplerSource implements ImportSource {
  kind = "doppler" as const;
  private token: string;
  private fetchFn: typeof fetch;

  constructor(opts: DopplerSourceOptions = {}) {
    const token = opts.token ?? process.env.DOPPLER_TOKEN;
    if (!token) {
      throw new ImportSourceAuthError(
        "No Doppler token found. Set DOPPLER_TOKEN to a service or personal token with read access."
      );
    }
    this.token = token;
    this.fetchFn = opts.fetchFn ?? fetch;
  }

  private headers(): Record<string, string> {
    return { authorization: `Bearer ${this.token}`, accept: "application/json" };
  }

  private async get<T>(path: string): Promise<T> {
    return withRetry(async () => {
      const res = await this.fetchFn(`${API_BASE}${path}`, { headers: this.headers() });
      if (res.status === 401 || res.status === 403) {
        throw new ImportSourceAuthError(`Doppler rejected DOPPLER_TOKEN (${res.status}): ${await res.text()}`);
      }
      if (!res.ok) throw new Error(`Doppler request to ${path} failed: ${res.status} ${await res.text()}`);
      return res.json() as Promise<T>;
    });
  }

  async authenticate(): Promise<{ identity: string }> {
    // /v3/me only resolves for personal tokens; service tokens (the recommended kind for CI/
    // migrations) 403 here but still work for every other call, so a 403 isn't a hard failure —
    // just a less specific identity string for the confirm prompt.
    try {
      const me = await this.get<{ email?: string; name?: string }>("/v3/me");
      return { identity: me.email ?? me.name ?? "doppler token" };
    } catch (err) {
      if (err instanceof ImportSourceAuthError) throw err;
      await this.get("/v3/projects");
      return { identity: "doppler service token" };
    }
  }

  async discover(): Promise<SourceNode[]> {
    const nodes: SourceNode[] = [];
    const { projects } = await this.get<{ projects: DopplerProject[] }>("/v3/projects?per_page=100");
    for (const project of projects) {
      const { configs } = await this.get<{ configs: DopplerConfig[] }>(
        `/v3/configs?project=${encodeURIComponent(project.slug)}&per_page=100`
      );
      for (const config of configs) {
        // "names" returns secret names without values — keeps discover() from pulling a single
        // plaintext value across the wire, per the ImportSource interface contract.
        const { names } = await this.get<{ names: string[] }>(
          `/v3/configs/config/secrets/names?project=${encodeURIComponent(project.slug)}&config=${encodeURIComponent(config.name)}`
        );
        nodes.push({ path: [project.slug, config.name], secretCount: names.length });
      }
    }
    return nodes;
  }

  async fetch(node: SourceNode): Promise<Record<string, string>> {
    const [project, config] = node.path;
    return this.get<Record<string, string>>(
      `/v3/configs/config/secrets/download?project=${encodeURIComponent(project)}&config=${encodeURIComponent(config)}&format=json`
    );
  }

  defaultMap(node: SourceNode): { project: string; environment: string } {
    const [project, config] = node.path;
    return { project: slugify(project), environment: CONFIG_NAME_TO_ENV[config] ?? slugify(config) };
  }
}

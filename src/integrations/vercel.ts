/**
 * Vercel project environment-variable adapter. All HTTP calls go through `fetchFn`
 * (defaults to the global fetch) so tests can inject a mock instead of hitting the real
 * Vercel API.
 */
export interface VercelClientOptions {
  token: string;
  projectId: string;
  teamId?: string;
  target?: string[];
  fetchFn?: typeof fetch;
}

export interface VercelEnvVar {
  id: string;
  key: string;
  target: string[];
}

export class VercelClient {
  private token: string;
  private projectId: string;
  private teamId?: string;
  private target: string[];
  private fetchFn: typeof fetch;

  constructor(opts: VercelClientOptions) {
    this.token = opts.token;
    this.projectId = opts.projectId;
    this.teamId = opts.teamId;
    this.target = opts.target ?? ["production"];
    this.fetchFn = opts.fetchFn ?? fetch;
  }

  private query(): string {
    return this.teamId ? `?teamId=${encodeURIComponent(this.teamId)}` : "";
  }

  private headers(): Record<string, string> {
    return { authorization: `Bearer ${this.token}`, "content-type": "application/json" };
  }

  async listEnvVars(): Promise<VercelEnvVar[]> {
    const res = await this.fetchFn(`https://api.vercel.com/v9/projects/${this.projectId}/env${this.query()}`, {
      headers: this.headers(),
    });
    if (!res.ok) throw new Error(`Vercel list env vars failed: ${res.status} ${await res.text()}`);
    const data = (await res.json()) as { envs?: VercelEnvVar[] };
    return data.envs ?? [];
  }

  async createEnvVar(key: string, value: string): Promise<void> {
    const res = await this.fetchFn(`https://api.vercel.com/v10/projects/${this.projectId}/env${this.query()}`, {
      method: "POST",
      headers: this.headers(),
      body: JSON.stringify({ key, value, type: "encrypted", target: this.target }),
    });
    if (!res.ok) throw new Error(`Vercel create env var "${key}" failed: ${res.status} ${await res.text()}`);
  }

  async updateEnvVar(envId: string, value: string): Promise<void> {
    const res = await this.fetchFn(`https://api.vercel.com/v9/projects/${this.projectId}/env/${envId}${this.query()}`, {
      method: "PATCH",
      headers: this.headers(),
      body: JSON.stringify({ value }),
    });
    if (!res.ok) throw new Error(`Vercel update env var failed: ${res.status} ${await res.text()}`);
  }
}

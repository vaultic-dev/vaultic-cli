import sodium from "libsodium-wrappers";

/**
 * GitHub Actions secrets adapter. All HTTP calls go through `fetchFn` (defaults to the
 * global fetch) so tests can inject a mock instead of hitting the real GitHub API.
 */
export interface GithubClientOptions {
  token: string;
  owner: string;
  repo: string;
  /** if set, targets repo *environment* secrets instead of repo-level Actions secrets */
  environment?: string;
  fetchFn?: typeof fetch;
}

export interface GithubPublicKey {
  key_id: string;
  key: string;
}

export class GithubClient {
  private token: string;
  private owner: string;
  private repo: string;
  private environment?: string;
  private fetchFn: typeof fetch;

  constructor(opts: GithubClientOptions) {
    this.token = opts.token;
    this.owner = opts.owner;
    this.repo = opts.repo;
    this.environment = opts.environment;
    this.fetchFn = opts.fetchFn ?? fetch;
  }

  private base(): string {
    return this.environment
      ? `https://api.github.com/repos/${this.owner}/${this.repo}/environments/${this.environment}/secrets`
      : `https://api.github.com/repos/${this.owner}/${this.repo}/actions/secrets`;
  }

  private headers(): Record<string, string> {
    return {
      authorization: `Bearer ${this.token}`,
      accept: "application/vnd.github+json",
      "content-type": "application/json",
      "x-github-api-version": "2022-11-28",
    };
  }

  async getPublicKey(): Promise<GithubPublicKey> {
    const res = await this.fetchFn(`${this.base()}/public-key`, { headers: this.headers() });
    if (!res.ok) throw new Error(`GitHub public key fetch failed: ${res.status} ${await res.text()}`);
    return res.json() as Promise<GithubPublicKey>;
  }

  async listSecretNames(): Promise<string[]> {
    const res = await this.fetchFn(this.base(), { headers: this.headers() });
    if (!res.ok) throw new Error(`GitHub list secrets failed: ${res.status} ${await res.text()}`);
    const data = (await res.json()) as { secrets?: Array<{ name: string }> };
    return (data.secrets ?? []).map((s) => s.name);
  }

  async putSecret(name: string, encryptedValue: string, keyId: string): Promise<void> {
    const res = await this.fetchFn(`${this.base()}/${name}`, {
      method: "PUT",
      headers: this.headers(),
      body: JSON.stringify({ encrypted_value: encryptedValue, key_id: keyId }),
    });
    if (!res.ok) throw new Error(`GitHub set secret "${name}" failed: ${res.status} ${await res.text()}`);
  }
}

/**
 * Encrypts a value with libsodium's sealed-box construction against GitHub's per-repo
 * public key, as required by the GitHub Actions secrets API (values are never sent
 * unencrypted — GitHub only ever sees ciphertext it can decrypt server-side).
 */
export async function encryptForGithub(publicKeyBase64: string, value: string): Promise<string> {
  await sodium.ready;
  const messageBytes = sodium.from_string(value);
  const keyBytes = sodium.from_base64(publicKeyBase64, sodium.base64_variants.ORIGINAL);
  const encryptedBytes = sodium.crypto_box_seal(messageBytes, keyBytes);
  return sodium.to_base64(encryptedBytes, sodium.base64_variants.ORIGINAL);
}

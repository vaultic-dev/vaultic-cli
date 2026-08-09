import { existsSync, readFileSync } from "node:fs";

/**
 * Ambient OIDC token discovery — the "keyless" half of `vaultic login --workload`.
 *
 * Every runtime a Vaultic customer runs CI in already hands the job a cryptographically
 * verifiable identity; this file's whole job is finding it without being told which one we're
 * in. See docs/features/workload-identity-federation-v1.md.
 */

export type OidcSourceKind = "explicit" | "github-actions" | "kubernetes" | "gitlab-ci";

export interface OidcSource {
  kind: OidcSourceKind;
  /** Human-readable description of where the token came from, for error messages and
   *  `vaultic workload-identity test` output. */
  description: string;
  /** `audience` is honoured only where the runtime lets us request one — GitHub Actions mints a
   *  token per request, so we can ask for the provider's audience directly. Kubernetes and
   *  GitLab hand us a token that was minted before we ran, with an audience fixed by the
   *  projected-volume / `id_tokens:` configuration; there the audience must be configured to
   *  match the Vaultic provider's, and we say so when it doesn't. */
  fetchToken(audience: string): Promise<string>;
}

export const K8S_TOKEN_PATH = "/var/run/secrets/kubernetes.io/serviceaccount/token";

/**
 * Detection order, most specific first: an explicitly supplied token, then GitHub Actions
 * (which can mint a fresh token with the right audience), then a projected Kubernetes
 * ServiceAccount token, then GitLab CI.
 *
 * Returns null when nothing ambient is available, so callers can print a diagnostic listing what
 * was looked for rather than a bare "not logged in".
 */
export function detectOidcSource(env: NodeJS.ProcessEnv = process.env): OidcSource | null {
  const explicit = env.VAULTIC_WORKLOAD_TOKEN;
  if (explicit) {
    return {
      kind: "explicit",
      description: "$VAULTIC_WORKLOAD_TOKEN",
      fetchToken: async () => explicit,
    };
  }

  const tokenFile = env.VAULTIC_WORKLOAD_TOKEN_FILE;
  if (tokenFile) {
    return {
      kind: "explicit",
      description: `$VAULTIC_WORKLOAD_TOKEN_FILE (${tokenFile})`,
      fetchToken: async () => readTokenFile(tokenFile),
    };
  }

  const requestUrl = env.ACTIONS_ID_TOKEN_REQUEST_URL;
  const requestToken = env.ACTIONS_ID_TOKEN_REQUEST_TOKEN;
  if (requestUrl && requestToken) {
    return {
      kind: "github-actions",
      description: "GitHub Actions OIDC token endpoint",
      fetchToken: (audience) => fetchGithubActionsToken(requestUrl, requestToken, audience),
    };
  }

  if (existsSync(K8S_TOKEN_PATH)) {
    return {
      kind: "kubernetes",
      description: `projected Kubernetes ServiceAccount token (${K8S_TOKEN_PATH})`,
      fetchToken: async () => readTokenFile(K8S_TOKEN_PATH),
    };
  }

  // `CI_JOB_JWT_V2` on older GitLab; `VAULTIC_ID_TOKEN` is the conventional name for a token
  // declared in a job's `id_tokens:` block on current GitLab, which is the supported path.
  const gitlabToken = env.VAULTIC_ID_TOKEN ?? env.CI_JOB_JWT_V2;
  if (gitlabToken) {
    return {
      kind: "gitlab-ci",
      description: env.VAULTIC_ID_TOKEN ? "GitLab CI id_tokens ($VAULTIC_ID_TOKEN)" : "GitLab CI ($CI_JOB_JWT_V2)",
      fetchToken: async () => gitlabToken,
    };
  }

  return null;
}

/** The message printed when nothing was found — enumerating what was looked for turns "it
 *  doesn't work" into a one-line diagnosis in almost every real case (usually a missing
 *  `permissions: id-token: write` in the workflow). */
export const NO_OIDC_SOURCE_MESSAGE = [
  "No ambient OIDC token found. Vaultic looked for, in order:",
  "  - $VAULTIC_WORKLOAD_TOKEN / $VAULTIC_WORKLOAD_TOKEN_FILE",
  "  - GitHub Actions ($ACTIONS_ID_TOKEN_REQUEST_URL) — needs `permissions: { id-token: write }` on the job",
  `  - Kubernetes (${K8S_TOKEN_PATH}) — needs a projected serviceAccountToken volume`,
  "  - GitLab CI ($VAULTIC_ID_TOKEN from an `id_tokens:` block, or $CI_JOB_JWT_V2)",
].join("\n");

function readTokenFile(path: string): string {
  try {
    const token = readFileSync(path, "utf8").trim();
    if (!token) throw new Error("file is empty");
    return token;
  } catch (err) {
    throw new Error(`Could not read the OIDC token at ${path}: ${err instanceof Error ? err.message : String(err)}`);
  }
}

/**
 * GitHub mints a token per request, so we ask for one with exactly the audience the Vaultic
 * provider expects. `ACTIONS_ID_TOKEN_REQUEST_TOKEN` is a short-lived, job-scoped bearer for
 * this endpoint only — it is never sent to Vaultic.
 */
async function fetchGithubActionsToken(requestUrl: string, requestToken: string, audience: string): Promise<string> {
  const url = new URL(requestUrl);
  url.searchParams.set("audience", audience);

  let res: Response;
  try {
    res = await fetch(url, {
      headers: { authorization: `Bearer ${requestToken}`, accept: "application/json" },
      signal: AbortSignal.timeout(10_000),
    });
  } catch (err) {
    throw new Error(
      `Could not reach the GitHub Actions OIDC token endpoint (${err instanceof Error ? err.message : String(err)}).`
    );
  }
  if (!res.ok) {
    throw new Error(
      `GitHub Actions OIDC token request failed with HTTP ${res.status}. ` +
        "Make sure the job declares `permissions: { id-token: write }`."
    );
  }
  const body = (await res.json()) as { value?: unknown };
  if (typeof body.value !== "string") {
    throw new Error("GitHub Actions OIDC token response had no `value` field.");
  }
  return body.value;
}

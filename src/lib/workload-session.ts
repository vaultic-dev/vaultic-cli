import type { WorkloadExchangeResponse } from "../shared/index.js";
import { detectOidcSource, NO_OIDC_SOURCE_MESSAGE } from "./workload-oidc.js";

/**
 * Holds the short-lived token `POST /auth/workload` returns, **in memory only** — it is never
 * written to `~/.vaultic/credentials.json`, unlike a normal `vaultic login`. What does get
 * persisted (by `vaultic login --workload`) is the provider reference, which is not a
 * credential: without an ambient OIDC token it grants nothing.
 *
 * See docs/features/workload-identity-federation-v1.md.
 */

export interface WorkloadLogin {
  /** the provider's globally-unique slug (or its name, with `workspace` set) */
  provider: string;
  workspace?: string;
  /** `aud` to request from the runtime; must match the provider's configured audience */
  audience?: string;
}

export const DEFAULT_WORKLOAD_AUDIENCE = "vaultic";

/** Re-exchange this far ahead of expiry. A long-running `vaultic run --watch` outliving its
 *  15-minute token must not die, and a request that starts inside this window would otherwise
 *  race the expiry check on the server. */
const RENEW_MARGIN_MS = 60_000;

interface CachedToken {
  key: string;
  token: string;
  expiresAtMs: number;
}

let cached: CachedToken | null = null;

function cacheKey(serverUrl: string, login: WorkloadLogin): string {
  return `${serverUrl}|${login.workspace ?? ""}|${login.provider}`;
}

/**
 * Resolves the provider reference from flags, environment, or a saved workload profile.
 * `VAULTIC_WORKLOAD_PROVIDER` is the form that matters in CI: it lets a workflow authenticate
 * with nothing checked in and nothing pre-run — no `vaultic login` step at all.
 */
export function resolveWorkloadLogin(
  explicit: Partial<WorkloadLogin> = {},
  saved?: WorkloadLogin,
  env: NodeJS.ProcessEnv = process.env
): WorkloadLogin | null {
  const provider = explicit.provider ?? env.VAULTIC_WORKLOAD_PROVIDER ?? saved?.provider;
  if (!provider) return null;
  return {
    provider,
    workspace: explicit.workspace ?? env.VAULTIC_WORKLOAD_WORKSPACE ?? saved?.workspace,
    audience: explicit.audience ?? env.VAULTIC_WORKLOAD_AUDIENCE ?? saved?.audience ?? DEFAULT_WORKLOAD_AUDIENCE,
  };
}

/** Drops the cached token so the next call re-exchanges. Used when the server rejects a token we
 *  thought was still valid (clock drift, or a rule deleted mid-job). */
export function invalidateWorkloadToken(): void {
  cached = null;
}

/**
 * Returns a usable Vaultic access token for `login`, exchanging a fresh OIDC token whenever the
 * cached one is missing, for a different provider, or within `RENEW_MARGIN_MS` of expiry.
 */
export async function getWorkloadToken(
  serverUrl: string,
  login: WorkloadLogin,
  opts: { force?: boolean } = {}
): Promise<string> {
  const key = cacheKey(serverUrl, login);
  if (!opts.force && cached && cached.key === key && cached.expiresAtMs - Date.now() > RENEW_MARGIN_MS) {
    return cached.token;
  }
  const result = await exchangeWorkloadToken(serverUrl, login);
  if (!result.token || !result.expiresAt) {
    throw new Error("The Vaultic server returned no token for this workload exchange.");
  }
  cached = { key, token: result.token, expiresAtMs: new Date(result.expiresAt).getTime() };
  return result.token;
}

/**
 * One exchange against `POST /auth/workload`. Deliberately uses plain `fetch` rather than
 * `ApiClient`: this is the call that *produces* the credential every `ApiClient` request needs,
 * so routing it back through the client would be circular.
 */
export async function exchangeWorkloadToken(
  serverUrl: string,
  login: WorkloadLogin,
  opts: { dryRun?: boolean } = {}
): Promise<WorkloadExchangeResponse> {
  const source = detectOidcSource();
  if (!source) throw new Error(NO_OIDC_SOURCE_MESSAGE);

  const audience = login.audience ?? DEFAULT_WORKLOAD_AUDIENCE;
  const oidcToken = await source.fetchToken(audience);

  let res: Response;
  try {
    res = await fetch(`${serverUrl}/auth/workload`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-vaultic-source": "cli" },
      body: JSON.stringify({
        workspace: login.workspace,
        provider: login.provider,
        token: oidcToken,
        dryRun: opts.dryRun ?? false,
      }),
      signal: AbortSignal.timeout(15_000),
    });
  } catch (err) {
    throw new Error(
      `Could not reach the Vaultic server at ${serverUrl} (${err instanceof Error ? err.message : String(err)}).`
    );
  }

  const text = await res.text();
  const data = text ? JSON.parse(text) : {};
  if (!res.ok) throw new Error(formatExchangeError(res.status, data, source.description));
  return data as WorkloadExchangeResponse;
}

/**
 * Turns the server's `code` into advice. A trust policy that silently doesn't match is the
 * single most common way this feature goes wrong, and the server deliberately withholds claim
 * *values* from the 403 — so the useful thing to say is "run the dry run, which does show them".
 */
function formatExchangeError(status: number, data: Record<string, unknown>, sourceDescription: string): string {
  const message = typeof data.error === "string" ? data.error : `Workload exchange failed with HTTP ${status}`;
  const code = typeof data.code === "string" ? data.code : "";

  switch (code) {
    case "workload_no_matching_rule": {
      const present = Array.isArray(data.presentClaims) ? (data.presentClaims as string[]).join(", ") : "";
      return [
        message,
        present && `Claims present on the token: ${present}`,
        "Compare these against your rule's predicates — `vaultic workload-identity rules <provider>` lists them.",
      ]
        .filter(Boolean)
        .join("\n");
    }
    case "workload_audience_mismatch":
      return `${message}\nThe token came from ${sourceDescription}. Set --audience (or $VAULTIC_WORKLOAD_AUDIENCE) to the provider's configured audience.`;
    case "workload_issuer_mismatch":
      return `${message}\nThe token came from ${sourceDescription}, which is not the issuer this provider trusts.`;
    case "workload_provider_ambiguous":
      return `${message}\nRun \`vaultic workload-identity list\` to get the provider's globally-unique slug.`;
    default:
      return message;
  }
}

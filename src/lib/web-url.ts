import type { ApiClient } from "./api.js";

/** The web app's base URL, including whatever path prefix it's served under (e.g. the hosted
 *  instance's `/app` — see packages/web/nginx.conf) -- ask the server for it via the same
 *  `/auth/providers` field the browser-login flow already relies on (see
 *  packages/cli/src/lib/browser-login.ts, packages/server/src/lib/auth-exchange.ts) instead of
 *  requiring a second, separately-configured env var that could drift from the server's actual
 *  `WEB_APP_URL`. VAULTIC_WEB_URL still wins if set, for local dev against a web app not proxied
 *  through the API server; falls back to the web UI's own local-dev default otherwise. */
export async function webUrl(api: ApiClient): Promise<string> {
  if (process.env.VAULTIC_WEB_URL) return process.env.VAULTIC_WEB_URL;
  const providers = await api.get<{ webAppUrl?: string }>("/auth/providers").catch(() => null);
  return providers?.webAppUrl ?? "http://localhost:5173";
}

import { createHash } from "node:crypto";
import type { ExportClient } from "../shared/index.js";
import { query, type FolderSelection } from "./context.js";
import { loadCredentials, DEFAULT_SERVER_URL } from "./credentials.js";
import {
  getWorkloadToken,
  invalidateWorkloadToken,
  resolveWorkloadLogin,
  type WorkloadLogin,
} from "./workload-session.js";

export class ApiError extends Error {
  status: number;
  /** Extra fields from the error response body beyond `error` — e.g. `suggestion` on a
   *  slug-conflict 409 (see server's HttpError.details). */
  details?: Record<string, unknown>;
  constructor(status: number, message: string, details?: Record<string, unknown>) {
    super(message);
    this.status = status;
    this.details = details;
  }
}

/** No response at all: DNS, connection or TLS failure, or a connection lost midway. */
export class ServerUnreachableError extends Error {}

/** What the server allows for the CLI's offline copy of an environment. */
export interface OfflinePolicy {
  maxAgeSeconds: number;
  /** a `forbid_plaintext_export` policy applies */
  plaintextDenied: boolean;
}

function offlinePolicy(headers: Headers): OfflinePolicy | null {
  const maxAgeSeconds = Number(headers.get("x-vaultic-offline-max-age"));
  if (!Number.isInteger(maxAgeSeconds) || maxAgeSeconds <= 0) return null;
  return { maxAgeSeconds, plaintextDenied: headers.get("x-vaultic-offline-plaintext") === "deny" };
}

export interface ApiClientOptions {
  serverUrl?: string;
  token?: string;
}

export class ApiClient {
  private serverUrl: string;
  private token: string;
  /**
   * Set when this client authenticates by exchanging the runtime's ambient OIDC token rather
   * than with a stored credential — from `vaultic login --workload`, or from
   * `$VAULTIC_WORKLOAD_PROVIDER` alone, which needs no prior login step at all. See
   * lib/workload-session.ts and docs/features/workload-identity-federation-v1.md.
   */
  private workload: WorkloadLogin | null;

  constructor(opts: ApiClientOptions = {}) {
    const creds = loadCredentials();
    this.serverUrl = opts.serverUrl ?? creds?.serverUrl ?? process.env.VAULTIC_API_URL ?? DEFAULT_SERVER_URL;
    this.token = opts.token ?? creds?.token ?? "";
    // An explicitly passed token always wins — `--token`/an already-minted credential means the
    // caller has said which identity to use, and silently exchanging a different one instead
    // would be surprising.
    this.workload = opts.token || this.token ? null : resolveWorkloadLogin({}, creds?.workload);
  }

  /** Resolves the bearer for one request. Workload tokens are re-exchanged transparently when
   *  the cached one is near expiry, so a long-running `vaultic run --watch` outlives its own
   *  15-minute token instead of dying mid-stream. */
  private async authToken(opts: { force?: boolean } = {}): Promise<string> {
    if (!this.workload) return this.token;
    return getWorkloadToken(this.serverUrl, this.workload, opts);
  }

  private async request<T>(method: string, urlPath: string, body?: unknown, headers?: Record<string, string>): Promise<T> {
    return this.unwrap<T>(await this.sendAuthed(method, urlPath, body, headers));
  }

  private async sendAuthed(method: string, urlPath: string, body?: unknown, headers?: Record<string, string>): Promise<Response> {
    const res = await this.send(method, urlPath, body, await this.authToken(), headers);

    // A 401 on a workload token means the server disagrees with our expiry arithmetic (clock
    // drift between the runner and the server is the usual cause). Re-exchange once and retry
    // before surfacing it — the ambient OIDC token is still there, so this is free to attempt.
    if (res.status === 401 && this.workload) {
      invalidateWorkloadToken();
      return this.send(method, urlPath, body, await this.authToken({ force: true }), headers);
    }
    return res;
  }

  private async send(method: string, urlPath: string, body: unknown, token: string, extra?: Record<string, string>): Promise<Response> {
    const headers: Record<string, string> = { "x-vaultic-source": "cli", ...extra };
    if (token) headers.authorization = `Bearer ${token}`;
    if (body !== undefined) headers["content-type"] = "application/json";

    try {
      return await fetch(`${this.serverUrl}${urlPath}`, {
        method,
        headers,
        body: body !== undefined ? JSON.stringify(body) : undefined,
      });
    } catch (err) {
      throw this.unreachable(err);
    }
  }

  private unreachable(err: unknown): ServerUnreachableError {
    const cause = err instanceof Error && err.cause instanceof Error ? err.cause : undefined;
    const detail = cause?.message ?? (err instanceof Error ? err.message : String(err));
    return new ServerUnreachableError(
      `Could not reach the Vaultic server at ${this.serverUrl} (${detail}). ` +
        `Check your internet connection, or if you're self-hosting, that VAULTIC_API_URL points to a running server.`
    );
  }

  private async unwrap<T>(res: Response): Promise<T> {
    if (res.status === 204) return undefined as T;

    const text = await res.text().catch((err) => {
      throw this.unreachable(err);
    });

    if (!res.ok) {
      let data: { error?: string } | undefined;
      try {
        data = text ? JSON.parse(text) : undefined;
      } catch {
        // an HTML error page from a proxy in front of the server
      }
      const { error: message, ...details } = data ?? {};
      throw new ApiError(
        res.status,
        message ?? `Request failed with status ${res.status}`,
        Object.keys(details).length ? details : undefined
      );
    }
    return (text ? JSON.parse(text) : undefined) as T;
  }

  get<T>(urlPath: string): Promise<T> {
    return this.request<T>("GET", urlPath);
  }
  /** `GET .../export`: every resolved value in the environment at `envPath`. `client` says what the
   *  values are for; the server audits it and may refuse plaintext uses (`forbid_plaintext_export`). */
  exportEnvironment(envPath: string, client: ExportClient, folder: FolderSelection = {}): Promise<Record<string, string>> {
    return this.request("GET", `${envPath}/export${query({ ...folder })}`, undefined, { "x-vaultic-client": client });
  }
  /** `exportEnvironment` for polling: `values` is null when nothing changed since `etag`. An
   *  unchanged poll writes no audit entry on the server. */
  async exportEnvironmentIfChanged(
    envPath: string,
    client: ExportClient,
    etag: string | null,
    folder: FolderSelection = {}
  ): Promise<{ values: Record<string, string> | null; etag: string | null; offline: OfflinePolicy | null }> {
    const res = await this.sendAuthed("GET", `${envPath}/export${query({ ...folder })}`, undefined, {
      "x-vaultic-client": client,
      ...(etag ? { "if-none-match": etag } : {}),
    });
    const offline = offlinePolicy(res.headers);
    if (res.status === 304) return { values: null, etag, offline };
    return { values: await this.unwrap(res), etag: res.headers.get("etag"), offline };
  }
  /** For endpoints that can return a non-JSON body (e.g. `?format=csv` exports) — bypasses
   *  `unwrap`'s unconditional `JSON.parse`, which would throw on CSV text. Still applies the
   *  same 401/workload-retry handling as `get`. */
  async getRaw(urlPath: string): Promise<string> {
    let res = await this.send("GET", urlPath, undefined, await this.authToken());
    if (res.status === 401 && this.workload) {
      invalidateWorkloadToken();
      res = await this.send("GET", urlPath, undefined, await this.authToken({ force: true }));
    }
    if (!res.ok) {
      const text = await res.text();
      let message = `Request failed with status ${res.status}`;
      try {
        message = JSON.parse(text)?.error ?? message;
      } catch {
        // body wasn't JSON either — fall back to the generic message above
      }
      throw new ApiError(res.status, message);
    }
    return res.text();
  }
  post<T>(urlPath: string, body?: unknown): Promise<T> {
    return this.request<T>("POST", urlPath, body ?? {});
  }
  put<T>(urlPath: string, body?: unknown): Promise<T> {
    return this.request<T>("PUT", urlPath, body ?? {});
  }
  patch<T>(urlPath: string, body?: unknown): Promise<T> {
    return this.request<T>("PATCH", urlPath, body ?? {});
  }
  delete<T>(urlPath: string): Promise<T> {
    return this.request<T>("DELETE", urlPath);
  }
  getServerUrl(): string {
    return this.serverUrl;
  }
  /** Stands for the stored credential in offline-cache ids. Null for a workload identity or when
   *  not logged in. */
  getCredentialHash(): string | null {
    if (this.workload || !this.token) return null;
    return createHash("sha256").update(this.token).digest("hex");
  }
}

import { PLAINTEXT_EXPORT_CLIENTS, type ExportClient, type ProjectConfig } from "../shared/index.js";
import { ApiError, ServerUnreachableError, type ApiClient } from "./api.js";
import { envBase, query, type FolderSelection } from "./context.js";
import { resolveProfile } from "./credentials.js";
import { CacheMissError, cacheId, expiresAt, formatDuration, loadEntry, removeEntry, saveEntry, type CacheScope } from "./offline-cache.js";

const OFFLINE_MODES = ["auto", "never", "only"] as const;
export type OfflineMode = (typeof OFFLINE_MODES)[number];

/** The `--offline` / `--no-cache-write` flags as commander passes them. */
export interface OfflineOptions {
  offline?: string;
  cacheWrite?: boolean;
}

/** `--offline` > $VAULTIC_OFFLINE > auto. */
export function parseOfflineMode(flag: string | undefined): OfflineMode {
  const raw = flag ?? (process.env.VAULTIC_OFFLINE || "auto");
  const mode = OFFLINE_MODES.find((m) => m === raw);
  if (!mode) throw new Error(`Invalid ${flag === undefined ? "VAULTIC_OFFLINE" : "--offline"} "${raw}" (expected ${OFFLINE_MODES.join(", ")}).`);
  return mode;
}

/** How often an unchanged `--watch` poll renews the saved copy. */
const RENEW_INTERVAL_MS = 60_000;

/** The server can't answer, as opposed to answering "no". */
const isOutage = (err: unknown) => err instanceof ServerUnreachableError || (err instanceof ApiError && err.status >= 500);
/** Access was revoked or the environment is gone, so a saved copy must go too. */
const isRefusal = (err: unknown) => err instanceof ApiError && [401, 403, 404].includes(err.status);

/** Fetches one environment, keeping an encrypted offline copy when the workspace allows it and
 *  falling back to that copy when the server is unreachable. */
export class EnvironmentSource {
  private readonly mode: OfflineMode;
  private readonly envPath: string;
  private readonly scope: CacheScope;
  /** null when this login can't have a copy: not logged in, or a workload identity, whose
   *  credential only exists while the server vouches for it. */
  private readonly id: string | null;
  private canWrite: boolean;
  private latest: Record<string, string> | null = null;
  private key: Buffer | undefined;
  private saved: { at: number; maxAgeSeconds: number; plaintextDenied: boolean } | null = null;

  constructor(
    private api: ApiClient,
    cfg: ProjectConfig,
    environment: string,
    private client: ExportClient,
    opts: OfflineOptions,
    private folder: FolderSelection = {}
  ) {
    this.mode = parseOfflineMode(opts.offline);
    this.canWrite = opts.cacheWrite !== false;
    this.envPath = envBase(cfg, environment);
    this.scope = {
      profile: resolveProfile(),
      serverUrl: api.getServerUrl(),
      workspace: cfg.workspace,
      project: cfg.project,
      environment,
    };
    const folderScope = query({ ...folder }).slice(1);
    if (folderScope) this.scope.folder = folderScope;
    const identity = api.getCredentialHash();
    this.id = identity && cacheId(this.scope, identity);
  }

  /** The first load: may come from the offline copy. */
  async load(): Promise<{ values: Record<string, string>; etag: string | null }> {
    if (this.mode === "only") {
      try {
        return this.loadSaved("offline mode");
      } catch (err) {
        if (err instanceof CacheMissError) throw new Error(`No usable offline copy: ${err.message}.`);
        throw err;
      }
    }
    try {
      const { values, etag } = await this.fetch(null);
      return { values: values ?? {}, etag };
    } catch (err) {
      if (this.mode !== "auto" || !isOutage(err)) throw err;
      try {
        return this.loadSaved("server unreachable");
      } catch (miss) {
        if (miss instanceof CacheMissError && miss.saved && err instanceof Error) {
          err.message += ` No usable offline copy: ${miss.message}.`;
        }
        throw err;
      }
    }
  }

  /** Always asks the server. `values` is null when nothing changed since `etag`. */
  async fetch(etag: string | null): Promise<{ values: Record<string, string> | null; etag: string | null }> {
    try {
      const res = await this.api.exportEnvironmentIfChanged(this.envPath, this.client, etag, this.folder);
      if (res.values) this.latest = res.values;
      this.updateSaved(res.values !== null, res.offline);
      return res;
    } catch (err) {
      if (isRefusal(err)) this.forget();
      throw err;
    }
  }

  private loadSaved(why: string): { values: Record<string, string>; etag: null } {
    if (!this.id) throw new CacheMissError("this login can't have one", false);
    const { values, header } = loadEntry(this.id, { plaintext: PLAINTEXT_EXPORT_CLIENTS.includes(this.client) });
    const now = Date.now();
    console.error(
      `vaultic: ${why} — using cached secrets from ${formatDuration(now - header.createdAt)} ago ` +
        `(expires in ${formatDuration(expiresAt(header) - now)})`
    );
    // No etag: the first successful poll must be a full, audited export.
    return { values, etag: null };
  }

  private updateSaved(changed: boolean, policy: { maxAgeSeconds: number; plaintextDenied: boolean } | null): void {
    if (!policy) return this.forget();
    if (!this.id || !this.canWrite || !this.latest) return;
    const s = this.saved;
    const samePolicy = s?.maxAgeSeconds === policy.maxAgeSeconds && s.plaintextDenied === policy.plaintextDenied;
    if (!changed && s && samePolicy && Date.now() - s.at < RENEW_INTERVAL_MS) return;
    try {
      this.key = saveEntry(this.id, this.scope, this.latest, policy, this.key);
      this.saved = { at: Date.now(), ...policy };
    } catch {
      // Caching never gets in the way of the command. `vaultic cache list` says why it's off.
      this.canWrite = false;
    }
  }

  private forget(): void {
    this.key = undefined;
    this.saved = null;
    if (!this.id) return;
    try {
      removeEntry(this.id);
    } catch (err) {
      console.error(`vaultic: could not delete the offline copy: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
}

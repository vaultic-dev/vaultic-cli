import type { ExportClient } from "../shared/index.js";
import type { ApiClient } from "./api.js";

const DEFAULT_POLL_INTERVAL_MS = 2000;
const MIN_POLL_INTERVAL_MS = 500;

export function parsePollInterval(raw: string | undefined): number {
  const ms = Number(raw ?? DEFAULT_POLL_INTERVAL_MS);
  if (!Number.isFinite(ms)) throw new Error(`Invalid poll interval "${raw}" (expected milliseconds).`);
  return Math.max(MIN_POLL_INTERVAL_MS, ms);
}

/** Fetches an environment once, then only reports real changes. Polls are conditional (ETag), so
 *  an unchanged environment costs the server no audit entry. */
export class EnvironmentPoller {
  values: Record<string, string> = {};
  private etag: string | null = null;
  private timer: NodeJS.Timeout | undefined;

  constructor(
    private api: ApiClient,
    private envPath: string,
    private client: ExportClient
  ) {}

  async fetch(): Promise<Record<string, string>> {
    await this.refresh();
    return this.values;
  }

  private async refresh(): Promise<boolean> {
    const res = await this.api.exportEnvironmentIfChanged(this.envPath, this.client, this.etag);
    if (!res) return false;
    const changed = !secretsEqual(this.values, res.values);
    this.values = res.values;
    this.etag = res.etag;
    return changed;
  }

  /** Polls until `stop()`. Never overlaps polls, or a poll with a running `onChange`. */
  start(intervalMs: number, onChange: (values: Record<string, string>) => void | Promise<void>): void {
    const tick = async () => {
      const timer = this.timer;
      try {
        if (await this.refresh()) {
          if (this.timer !== timer) return; // stopped meanwhile
          await onChange(this.values);
        }
      } catch (err) {
        console.error(`vaultic: watch poll failed: ${err instanceof Error ? err.message : String(err)}`);
      }
      if (this.timer === timer) this.timer = setTimeout(tick, intervalMs);
    };
    this.timer = setTimeout(tick, intervalMs);
  }

  stop(): void {
    clearTimeout(this.timer);
    this.timer = undefined;
  }
}

function secretsEqual(a: Record<string, string>, b: Record<string, string>): boolean {
  const keys = Object.keys(a);
  return keys.length === Object.keys(b).length && keys.every((k) => k in b && a[k] === b[k]);
}

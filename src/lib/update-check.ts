import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import os from "node:os";

const CONFIG_DIR = path.join(os.homedir(), ".vaultic");
const CACHE_PATH = path.join(CONFIG_DIR, "update-check.json");
const CHECK_INTERVAL_MS = 24 * 60 * 60 * 1000;
const FETCH_TIMEOUT_MS = 1500;
const REGISTRY_URL = "https://registry.npmjs.org/@vaultic-dev/cli/latest";

interface UpdateCache {
  lastChecked: number;
  latestVersion?: string;
}

function loadCache(): UpdateCache | null {
  if (!existsSync(CACHE_PATH)) return null;
  try {
    return JSON.parse(readFileSync(CACHE_PATH, "utf8"));
  } catch {
    return null;
  }
}

function saveCache(cache: UpdateCache): void {
  try {
    mkdirSync(CONFIG_DIR, { recursive: true });
    writeFileSync(CACHE_PATH, JSON.stringify(cache));
  } catch {
    // best-effort -- a missing/stale cache just means we check again next run
  }
}

async function fetchLatestVersion(): Promise<string | undefined> {
  try {
    const res = await fetch(REGISTRY_URL, { signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });
    if (!res.ok) return undefined;
    const data = (await res.json()) as { version?: string };
    return data.version;
  } catch {
    return undefined;
  }
}

export function isNewer(latest: string, current: string): boolean {
  const parse = (v: string) => v.replace(/^v/, "").split(".").map((n) => parseInt(n, 10) || 0);
  const [la, lb, lc] = parse(latest);
  const [ca, cb, cc] = parse(current);
  if (la !== ca) return la > ca;
  if (lb !== cb) return lb > cb;
  return lc > cc;
}

/**
 * Best-effort update notice, printed to stderr so it never pollutes stdout that scripts/tests
 * parse. Hits the npm registry at most once per 24h (cached under ~/.vaultic/update-check.json)
 * -- other invocations just read the cache, so there's no added latency on the common path.
 *
 * Skipped whenever stderr isn't a TTY (CI, piped output, the test suite's execFile-spawned CLI)
 * since there's no one to read the notice and, for tests, no reason to make a real network call.
 */
export async function checkForUpdates(currentVersion: string): Promise<void> {
  if (!process.stderr.isTTY || process.env.VAULTIC_NO_UPDATE_CHECK || process.env.CI) return;

  const cache = loadCache();
  const isStale = !cache || Date.now() - cache.lastChecked > CHECK_INTERVAL_MS;

  let latestVersion = cache?.latestVersion;
  if (isStale) {
    latestVersion = (await fetchLatestVersion()) ?? latestVersion;
    saveCache({ lastChecked: Date.now(), latestVersion });
  }

  if (latestVersion && isNewer(latestVersion, currentVersion)) {
    console.error(
      `\nUpdate available: ${currentVersion} -> ${latestVersion}\nRun \`npm install -g @vaultic-dev/cli\` to update.\n`
    );
  }
}

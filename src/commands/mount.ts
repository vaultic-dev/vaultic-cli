import { existsSync, lstatSync, realpathSync, rmSync } from "node:fs";
import path from "node:path";
import { parseDurationMs } from "../shared/index.js";
import { ApiClient } from "../lib/api.js";
import { folderSelection } from "../lib/context.js";
import { EnvironmentPoller, parsePollInterval } from "../lib/environment-poller.js";
import { EnvironmentSource } from "../lib/environment-source.js";
import { openMounts } from "../lib/mount/session.js";
import { isAlive, listRecords, removeStale } from "../lib/mount/state.js";
import { requireProjectConfig, resolveEnvironment } from "../lib/project-config.js";

export interface MountCommandOptions {
  env?: string;
  format?: string;
  maxReads?: string;
  ttl?: string;
  watch?: boolean;
  pollInterval?: string;
  backend?: string;
  replace?: boolean;
  status?: boolean;
  unmount?: boolean;
  path?: string;
  recursive?: boolean;
  flatten?: boolean;
}

const UNMOUNT_TIMEOUT_MS = 5000;
/** setTimeout fires at once for anything longer. */
const MAX_TTL_MS = 2 ** 31 - 1;

/** `vaultic mount [paths...]`: serve secrets as files from memory until stopped, out of reads or
 *  past `--ttl`. `--status` and `--unmount` act on mounts made by any vaultic process here. */
export async function mountCommand(paths: string[], opts: MountCommandOptions): Promise<void> {
  if (opts.status && opts.unmount) throw new Error("Pass either --status or --unmount, not both.");
  if (opts.status) return printStatus();
  if (opts.unmount) return unmount(paths);

  const cfg = requireProjectConfig();
  const env = resolveEnvironment(opts.env);
  const ttlMs = opts.ttl === undefined ? null : parseDurationMs(opts.ttl);
  if (ttlMs !== null && (ttlMs < 1 || ttlMs > MAX_TTL_MS)) throw new Error("--ttl must be between 1s and 24d.");
  const pollIntervalMs = parsePollInterval(opts.pollInterval);
  // No offline copy here: only run, export and substitute use one.
  const source = new EnvironmentSource(new ApiClient(), cfg, env, "mount", { offline: "never", cacheWrite: false }, folderSelection(cfg, opts));
  const poller = new EnvironmentPoller(source);
  await poller.fetch();

  // Before mounting: libfuse installs its own handlers for signals that have none.
  let stop: (signal: NodeJS.Signals) => void = (signal) => process.exit(signal === "SIGINT" ? 130 : 143);
  for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const) process.on(signal, () => stop(signal));

  const expiresAt = ttlMs === null ? undefined : new Date(Date.now() + ttlMs);
  const session = await openMounts(poller.values, {
    cfg,
    environment: env,
    paths: paths.length > 0 ? paths : [""],
    format: opts.format,
    maxReads: opts.maxReads,
    backend: opts.backend,
    replace: opts.replace,
    expiresAt,
  });

  let reason = "unmounted";
  stop = () => session.close();
  if (ttlMs !== null) {
    setTimeout(() => {
      reason = `--ttl ${opts.ttl} is over, unmounted`;
      session.close();
    }, ttlMs);
  }
  if (opts.watch) {
    poller.start(pollIntervalMs, (values) => {
      session.update(values);
      console.log(`vaultic: secrets changed in "${env}" -> updated ${session.labels.join(", ")}`);
    });
  }
  console.log(
    `vaultic: serving "${env}" at ${session.labels.join(", ")} from memory` +
      `${expiresAt ? ` until ${expiresAt.toLocaleString()}` : ""}. Press Ctrl+C to unmount.`
  );
  await session.done;
  console.log(`vaultic: ${reason}.`);
  process.exit(0);
}

function stateDir(): string {
  return path.join(process.cwd(), ".vaultic");
}

const displayPath = (abs: string) => path.relative(realpathSync(process.cwd()), abs) || abs;

function printStatus(): void {
  const records = listRecords(stateDir());
  if (records.length === 0) {
    console.log("No mounts in this project.");
    return;
  }
  for (const { record } of records) {
    const state = isAlive(record) ? `pid ${record.pid}` : "stale: its process is gone, clear it with --unmount";
    const expiry = record.expiresAt ? `  until ${new Date(record.expiresAt).toLocaleString()}` : "";
    console.log(`${displayPath(record.path)}  ${record.environment}  ${record.format}  ${record.backend}  ${state}${expiry}`);
  }
}

async function unmount(paths: string[]): Promise<void> {
  const dir = stateDir();
  const records = listRecords(dir);
  const wanted = paths.map((p) => {
    const abs = path.resolve(p);
    const real = existsSync(path.dirname(abs)) ? path.join(realpathSync(path.dirname(abs)), path.basename(abs)) : abs;
    const match = records.find(({ record }) => record.path === real);
    if (!match) throw new Error(`${p} is not mounted.`);
    return match;
  });
  const selected = paths.length > 0 ? wanted : records;
  if (selected.length === 0) {
    console.log("No mounts in this project.");
    return;
  }
  for (const { file, record } of selected) {
    const label = displayPath(record.path);
    if (isAlive(record)) {
      rmSync(file, { force: true }); // the request to stop; see lib/mount/state.ts
      if (!(await waitGone(record.path))) {
        throw new Error(`${label} is still mounted by pid ${record.pid}, which isn't responding.`);
      }
    } else removeStale(dir, record.path);
    console.log(`Unmounted ${label}`);
  }
}

async function waitGone(file: string): Promise<boolean> {
  const deadline = Date.now() + UNMOUNT_TIMEOUT_MS;
  while (Date.now() < deadline) {
    if (!lstatSync(file, { throwIfNoEntry: false })) return true;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  return false;
}

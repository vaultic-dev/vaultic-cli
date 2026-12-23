import { spawn, type ChildProcess } from "node:child_process";
import { constants } from "node:os";
import { ApiClient } from "../lib/api.js";
import { EnvironmentPoller, parsePollInterval } from "../lib/environment-poller.js";
import { EnvironmentSource, parseOfflineMode, type OfflineOptions } from "../lib/environment-source.js";
import { openMounts, type MountSession } from "../lib/mount/session.js";
import { folderSelection } from "../lib/context.js";
import { requireProjectConfig, resolveEnvironment } from "../lib/project-config.js";

export interface RunOptions extends OfflineOptions {
  env?: string;
  watch?: boolean;
  pollInterval?: string;
  command?: string;
  /** Paths to serve from memory; `true` (or an empty path) means the configured one. */
  mount?: string[] | true;
  mountFormat?: string;
  mountMaxReads?: string;
  mountBackend?: string;
  mountOnly?: boolean;
  restartOnChange?: boolean;
  replace?: boolean;
  path?: string;
  recursive?: boolean;
  flatten?: boolean;
}

const USAGE =
  'Usage: vaultic run [-e <environment>] [--mount <path>] [--watch] -- <command> [args...]\n' +
  '   or: vaultic run [-e <environment>] [--watch] --command "<cmd1> && <cmd2>"';

/**
 * Resolves the child process invocation from either `-- <command> [args...]` or
 * `--command "<shell string>"`. The latter is handed to a shell so operators like
 * `&&`, `||`, and `;` work, mirroring `doppler run --command`.
 */
function resolveCommand(commandParts: string[], commandString?: string): { cmd: string; args: string[] } {
  if (commandString) {
    if (commandParts.length > 0) {
      console.error("vaultic run: pass either `-- <command>` or `--command <string>`, not both");
      process.exit(1);
    }
    return process.platform === "win32"
      ? { cmd: process.env.ComSpec ?? "cmd.exe", args: ["/d", "/s", "/c", commandString] }
      : { cmd: "/bin/sh", args: ["-c", commandString] };
  }
  if (commandParts.length === 0) {
    console.error(USAGE);
    process.exit(1);
  }
  const [cmd, ...args] = commandParts;
  return { cmd, args };
}

/** Signals that end `vaultic run`; the child gets them too. */
const STOP_SIGNALS: NodeJS.Signals[] = ["SIGINT", "SIGTERM", "SIGHUP"];

/**
 * `vaultic run -- <command>`: inject secrets as env vars into a subprocess.
 *
 * With `--mount <path>`, also serves them as a file from memory (see lib/mount/), for tools that
 * insist on reading `.env` from disk. `--mount-only` skips the env vars.
 *
 * With `--watch`, polls the environment for secret changes (there's no push mechanism to the CLI
 * yet — webhooks are server-outbound only, see README) and restarts the subprocess whenever the
 * resolved secret set changes, analogous to `nodemon`. With `--mount` a change only updates the
 * mounted content, since most dev servers re-read the file themselves; `--restart-on-change` also
 * restarts.
 */
export async function runCommand(commandParts: string[], opts: RunOptions) {
  const { cmd, args } = resolveCommand(commandParts, opts.command);
  const mountPaths = opts.mount === true ? [""] : (opts.mount ?? []);
  if (mountPaths.length === 0) {
    const stray = (["mountFormat", "mountMaxReads", "mountBackend", "mountOnly", "replace", "restartOnChange"] as const).find((k) => opts[k]);
    if (stray) throw new Error(`--${stray.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`)} needs --mount.`);
  } else if (opts.restartOnChange && !opts.watch) throw new Error("--restart-on-change needs --watch.");
  if (opts.watch && parseOfflineMode(opts.offline) === "only") throw new Error("--watch needs the server, so it can't be used with --offline=only.");

  const cfg = requireProjectConfig();
  const env = resolveEnvironment(opts.env);
  const pollIntervalMs = parsePollInterval(opts.pollInterval);
  const source = new EnvironmentSource(new ApiClient(), cfg, env, mountPaths.length > 0 ? "mount" : "run", opts, folderSelection(cfg, opts));
  const poller = new EnvironmentPoller(source);
  await poller.fetch();

  let child: ChildProcess | null = null;
  let mounts: MountSession | null = null;
  let stopping: NodeJS.Signals | null = null;
  let restarting = false;

  async function finish(code: number | null, signal: NodeJS.Signals | null): Promise<void> {
    poller.stop();
    mounts?.close();
    await mounts?.done.catch(() => {}); // lets the backend finish cleaning up
    if (signal) {
      // Die of the same signal, so the caller sees the real reason. Our own handlers go first.
      for (const s of STOP_SIGNALS) process.removeAllListeners(s);
      process.kill(process.pid, signal);
    } else process.exit(code ?? 0);
  }

  function spawnChild(): void {
    const secrets = opts.mountOnly ? {} : poller.values;
    child = spawn(cmd, args, { stdio: "inherit", env: { ...process.env, ...secrets } });
    child.on("exit", (code, signal) => {
      if (restarting && !stopping) return;
      void finish(code, signal);
    });
    child.on("error", (err) => {
      console.error(`Failed to run "${cmd}": ${err.message}`);
      void finish(1, null);
    });
  }

  async function killChild(): Promise<void> {
    if (!child || child.exitCode !== null || child.signalCode !== null) return;
    await new Promise<void>((resolve) => {
      child!.once("exit", () => resolve());
      child!.kill("SIGTERM");
    });
  }

  // Without a mount or a watcher there's nothing to clean up: signals keep their default effect.
  if (opts.watch || mountPaths.length > 0) {
    for (const signal of STOP_SIGNALS) {
      process.on(signal, () => {
        stopping = signal;
        poller.stop();
        if (child && child.exitCode === null && child.signalCode === null) {
          // Ctrl-C already reached the child through the terminal; many tools treat a second one
          // as "quit without cleaning up".
          if (signal !== "SIGINT" || !process.stdin.isTTY) child.kill(signal);
        } else process.exit(128 + constants.signals[signal]); // runs the mounts' exit handler
      });
    }
  }

  if (mountPaths.length > 0) {
    mounts = await openMounts(poller.values, {
      cfg,
      environment: env,
      paths: mountPaths,
      format: opts.mountFormat,
      maxReads: opts.mountMaxReads,
      backend: opts.mountBackend,
      replace: opts.replace,
    });
    // Losing a mount doesn't stop the command: it may well have read what it needed.
    mounts.done.catch((err: Error) => console.error(`vaultic: ${err.message}`));
    console.error(`vaultic: serving "${env}" at ${mounts.labels.join(", ")} (from memory)`);
  }

  if (opts.watch) console.log(`vaultic: watching "${env}" for secret changes (polling every ${pollIntervalMs}ms)`);
  spawnChild();
  if (!opts.watch) return;

  poller.start(pollIntervalMs, async (values) => {
    mounts?.update(values);
    if (mounts && !opts.restartOnChange) {
      console.log(`vaultic: secrets changed in "${env}" -> updated ${mounts.labels.join(", ")}`);
      return;
    }
    console.log(`vaultic: secrets changed in "${env}" -> restarting "${cmd}"`);
    restarting = true;
    await killChild();
    if (stopping) return;
    restarting = false;
    spawnChild();
  });
}

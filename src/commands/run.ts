import { spawn, type ChildProcess } from "node:child_process";
import { ApiClient } from "../lib/api.js";
import { requireProjectConfig, resolveEnvironment } from "../lib/project-config.js";
import { envBase } from "../lib/context.js";

function secretsEqual(a: Record<string, string>, b: Record<string, string>): boolean {
  const aKeys = Object.keys(a).sort();
  const bKeys = Object.keys(b).sort();
  if (aKeys.length !== bKeys.length) return false;
  return aKeys.every((k, i) => k === bKeys[i] && a[k] === b[k]);
}

export interface RunOptions {
  env?: string;
  watch?: boolean;
  pollInterval?: string;
  command?: string;
}

const USAGE =
  'Usage: vaultic run [-e <environment>] [--watch] -- <command> [args...]\n' +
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

/**
 * `vaultic run -- <command>`: inject secrets as env vars into a subprocess.
 * With `--watch`, polls the environment for secret changes (there's no push mechanism to
 * the CLI yet — webhooks are server-outbound only, see README) and restarts the subprocess
 * whenever the resolved secret set changes, analogous to `nodemon`.
 */
export async function runCommand(commandParts: string[], opts: RunOptions) {
  const { cmd, args } = resolveCommand(commandParts, opts.command);
  const cfg = requireProjectConfig();
  const env = resolveEnvironment(opts.env);
  const api = new ApiClient();

  const fetchSecrets = () => api.get<Record<string, string>>(`${envBase(cfg, env)}/export`);

  if (!opts.watch) {
    const secrets = await fetchSecrets();
    const child = spawn(cmd, args, { stdio: "inherit", env: { ...process.env, ...secrets } });
    child.on("exit", (code, signal) => {
      if (signal) process.kill(process.pid, signal);
      else process.exit(code ?? 0);
    });
    child.on("error", (err) => {
      console.error(`Failed to run "${cmd}": ${err.message}`);
      process.exit(1);
    });
    return;
  }

  const pollIntervalMs = Math.max(500, Number(opts.pollInterval ?? "2000"));
  let current = await fetchSecrets();
  let child: ChildProcess | null = null;
  let stopped = false;
  let restarting = false;

  function spawnChild() {
    child = spawn(cmd, args, { stdio: "inherit", env: { ...process.env, ...current } });
    child.on("exit", (code, signal) => {
      if (stopped || restarting) return;
      // the wrapped process exited on its own (not because we restarted it) -> stop watching
      stopped = true;
      clearInterval(poller);
      if (signal) process.kill(process.pid, signal);
      else process.exit(code ?? 0);
    });
    child.on("error", (err) => {
      console.error(`Failed to run "${cmd}": ${err.message}`);
      process.exit(1);
    });
  }

  async function killChild(): Promise<void> {
    if (!child || child.exitCode !== null || child.signalCode !== null) return;
    await new Promise<void>((resolve) => {
      child!.once("exit", () => resolve());
      child!.kill("SIGTERM");
    });
  }

  console.log(`vaultic: watching "${env}" for secret changes (polling every ${pollIntervalMs}ms)`);
  spawnChild();

  const poller = setInterval(async () => {
    if (stopped || restarting) return;
    let next: Record<string, string>;
    try {
      next = await fetchSecrets();
    } catch (err) {
      console.error(`vaultic: watch poll failed: ${err instanceof Error ? err.message : String(err)}`);
      return;
    }
    if (secretsEqual(current, next)) return;

    restarting = true;
    console.log(`vaultic: secrets changed in "${env}" -> restarting "${cmd}"`);
    current = next;
    await killChild();
    restarting = false;
    if (!stopped) spawnChild();
  }, pollIntervalMs);

  const shutdown = async (signal: NodeJS.Signals) => {
    if (stopped) return;
    stopped = true;
    clearInterval(poller);
    await killChild();
    process.kill(process.pid, signal);
  };
  process.on("SIGINT", () => void shutdown("SIGINT"));
  process.on("SIGTERM", () => void shutdown("SIGTERM"));
}

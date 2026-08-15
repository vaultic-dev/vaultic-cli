import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import os from "node:os";
import type { Command } from "commander";
import { loadCredentials, DEFAULT_SERVER_URL } from "./credentials.js";
import { ServerInfoSchema, type ServerInfo } from "../shared/index.js";

const CONFIG_DIR = path.join(os.homedir(), ".vaultic");
const CACHE_PATH = path.join(CONFIG_DIR, "server-info.json");
const CHECK_INTERVAL_MS = 24 * 60 * 60 * 1000;
const FETCH_TIMEOUT_MS = 1500;

interface CacheEntry {
  checkedAt: number;
  info: ServerInfo | null;
}
type Cache = Record<string, CacheEntry>;

function loadCache(): Cache {
  if (!existsSync(CACHE_PATH)) return {};
  try {
    return JSON.parse(readFileSync(CACHE_PATH, "utf8"));
  } catch {
    return {};
  }
}

function saveCache(cache: Cache): void {
  try {
    mkdirSync(CONFIG_DIR, { recursive: true });
    writeFileSync(CACHE_PATH, JSON.stringify(cache));
  } catch {
    // best-effort -- a missing/stale cache just means the next command re-detects
  }
}

/** Same precedence `ApiClient` uses to pick a server, without constructing a full client. */
export function resolveServerUrl(): string {
  return loadCredentials()?.serverUrl ?? process.env.VAULTIC_API_URL ?? DEFAULT_SERVER_URL;
}

/** Sync, no network -- whatever was cached as of the last `refreshServerInfo` call (possibly
 *  none, or over 24h stale). Used to decide what to show in `--help`, where a network round trip
 *  on every invocation would be a bad trade for hiding a handful of commands. */
export function getCachedServerInfo(serverUrl: string): ServerInfo | null {
  return loadCache()[serverUrl]?.info ?? null;
}

/**
 * `GET /version`, cached for 24h per server URL. Only `guardSaasOnlyCommand` below calls this --
 * every command that isn't SaaS-only never pays for it. Best-effort: a network failure keeps
 * whatever was last cached (or null) rather than blocking the command -- an unreachable
 * `/version` endpoint shouldn't be what stops `vaultic agent list` from at least trying and
 * surfacing the *real* connectivity error.
 */
export async function refreshServerInfo(serverUrl: string): Promise<ServerInfo | null> {
  const cache = loadCache();
  const entry = cache[serverUrl];
  if (entry && Date.now() - entry.checkedAt < CHECK_INTERVAL_MS) return entry.info;

  let info: ServerInfo | null = entry?.info ?? null;
  try {
    const res = await fetch(`${serverUrl}/version`, { signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });
    if (res.ok) {
      const parsed = ServerInfoSchema.safeParse(await res.json());
      if (parsed.success) info = parsed.data;
    }
  } catch {
    // keep previous cached info (or null) -- see doc comment above
  }
  cache[serverUrl] = { checkedAt: Date.now(), info };
  saveCache(cache);
  return info;
}

/** Top-level command groups, and `secrets`/`env` subcommands, that only exist on the full
 *  Vaultic server -- Open Vaultic's route table has no equivalent at all (verified against both
 *  codebases' `packages/server/src/routes/`, not inferred from docs). Used both to hide these
 *  from `--help` once we know the server is Open Vaultic, and to short-circuit them with a clear
 *  message instead of a raw 404 when we don't know yet. */
export const SAAS_ONLY_TOP_LEVEL_COMMANDS = new Set([
  "agent",
  "access-review",
  "policy",
  "workload-identity",
  "ca",
  "apps",
  "profiles",
  "certs",
  "share",
  "webhooks",
  "push",
  "git-integration",
  "workspace",
  "access",
  "rotation-providers",
]);

/** `secrets <name>` subcommands with no route in Open Vaultic (list/get/set/delete/history/
 *  rollback/rename all work there and are left alone). */
export const SAAS_ONLY_SECRETS_SUBCOMMANDS = new Set([
  "rotate",
  "consumers",
  "dependents",
  "unused",
  "validate",
  "normalize",
  "search-by-value",
  "override",
]);

/** `env <name>` subcommands with no route in Open Vaultic (list/create/duplicate/diff/rm all
 *  work there and are left alone). */
export const SAAS_ONLY_ENV_SUBCOMMANDS = new Set(["lock", "unlock", "promote", "proposals", "approve", "reject"]);

interface NamedCommand {
  name(): string;
  parent: NamedCommand | null;
}

/** `['secrets', 'rotate']`-style path for an action command, walking up `.parent` to the root. */
function commandPath(cmd: NamedCommand): string[] {
  const parts: string[] = [];
  for (let c: NamedCommand | null = cmd; c && c.parent; c = c.parent) parts.unshift(c.name());
  return parts;
}

function isSaasOnly(commandPathParts: string[]): boolean {
  const [group, sub] = commandPathParts;
  if (!group) return false;
  if (SAAS_ONLY_TOP_LEVEL_COMMANDS.has(group)) return true;
  if (group === "secrets" && sub && SAAS_ONLY_SECRETS_SUBCOMMANDS.has(sub)) return true;
  if (group === "env" && sub && SAAS_ONLY_ENV_SUBCOMMANDS.has(sub)) return true;
  return false;
}

/**
 * Commander `preAction` hook. Only pays for a `/version` round trip when the command about to
 * run is actually one of the SaaS-only ones above -- every other command (the overwhelming
 * majority) returns immediately with no network call. On a confirmed Open Vaultic server, prints
 * a short explanation and exits 1 instead of letting the request go out and fail with a 404.
 */
export async function guardSaasOnlyCommand(actionCommand: NamedCommand): Promise<void> {
  const parts = commandPath(actionCommand);
  if (!isSaasOnly(parts)) return;

  const info = await refreshServerInfo(resolveServerUrl());
  if (info?.product !== "open-vaultic") return;

  console.error(
    `Error: \`vaultic ${parts.join(" ")}\` isn't available on this server -- it's running self-hosted ` +
      "Open Vaultic, which doesn't have this feature. See https://vaultic.dev for Vaultic Cloud, or " +
      "self-host Vaultic Enterprise instead of Open Vaultic."
  );
  process.exit(1);
}

/** Hides SaaS-only commands from `--help` when the cached server info (no network call here --
 *  see `refreshServerInfo`) already says this server is Open Vaultic. Best-effort and can lag a
 *  day behind reality (the cache TTL) or simply be absent on a machine's first run -- that's
 *  fine, `guardSaasOnlyCommand` is the actual enforcement and always sees fresh info. */
export function hideSaasOnlyCommandsFromHelp(program: Command, secrets: Command, env: Command): void {
  const info = getCachedServerInfo(resolveServerUrl());
  if (info?.product !== "open-vaultic") return;

  for (const cmd of program.commands) {
    if (SAAS_ONLY_TOP_LEVEL_COMMANDS.has(cmd.name())) hide(cmd);
  }
  for (const cmd of secrets.commands) {
    if (SAAS_ONLY_SECRETS_SUBCOMMANDS.has(cmd.name())) hide(cmd);
  }
  for (const cmd of env.commands) {
    if (SAAS_ONLY_ENV_SUBCOMMANDS.has(cmd.name())) hide(cmd);
  }
}

/** Commander only exposes `hidden` as a constructor-time option (`.command(name, {hidden:
 *  true})`), not a settable property on an already-built `Command` -- `_hidden` is the same
 *  field `.command()` itself writes internally (see commander's lib/command.js), just applied
 *  after the fact since these commands are already registered by the time we know the server. */
function hide(cmd: Command): void {
  (cmd as unknown as { _hidden: boolean })._hidden = true;
}

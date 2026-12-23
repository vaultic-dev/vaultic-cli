import { existsSync, mkdirSync, readFileSync, writeFileSync, rmSync } from "node:fs";
import path from "node:path";
import os from "node:os";
import { removeEntries } from "./offline-cache.js";

export interface Credentials {
  serverUrl: string;
  /** Empty string for a workload profile (see `workload`), which holds no credential at all. */
  token: string;
  email?: string;
  /**
   * Set by `vaultic login --workload`: which workload-identity provider to exchange the
   * runtime's ambient OIDC token against (see docs/features/workload-identity-federation-v1.md).
   *
   * This is a *reference*, not a credential — on its own it grants nothing, which is exactly
   * why it's the only part of the workload flow that touches disk. The token it yields lives in
   * memory for the life of one CLI process (lib/workload-session.ts) and is never written here.
   */
  workload?: { provider: string; workspace?: string; audience?: string };
}

interface CredentialsFile {
  activeProfile: string;
  profiles: Record<string, Credentials>;
}

const CONFIG_DIR = path.join(os.homedir(), ".vaultic");
const CREDENTIALS_PATH = path.join(CONFIG_DIR, "credentials.json");
const DEFAULT_PROFILE = "default";

/**
 * The CLI is bound to this Vaultic instance by default — no server-URL prompt, no config
 * needed to get started. Self-hosters running their own instance can still point the CLI
 * elsewhere via `VAULTIC_API_URL` or `vaultic login --server <url>`; neither is surfaced in the
 * normal login flow (mirrors the web login's collapsed "using a different server?" toggle).
 *
 * `/api` because the production deployment proxies the API on the same domain as the web UI,
 * path-prefixed (the reverse proxy strips `/api` before forwarding — the server itself has no
 * prefix on its routes; see docs/deployment/). Not `https://vaultic.dev` alone.
 */
export const DEFAULT_SERVER_URL = "https://vaultic.dev/api";

function loadFile(): CredentialsFile | null {
  if (!existsSync(CREDENTIALS_PATH)) return null;
  try {
    const raw = JSON.parse(readFileSync(CREDENTIALS_PATH, "utf8"));
    // Migrate the pre-profile single-credential format (just {serverUrl, token, email}).
    if (raw && typeof raw === "object" && "token" in raw && !("profiles" in raw)) {
      return { activeProfile: DEFAULT_PROFILE, profiles: { [DEFAULT_PROFILE]: raw as Credentials } };
    }
    return raw as CredentialsFile;
  } catch {
    return null;
  }
}

function writeFile(file: CredentialsFile): void {
  mkdirSync(CONFIG_DIR, { recursive: true });
  writeFileSync(CREDENTIALS_PATH, JSON.stringify(file, null, 2), { mode: 0o600 });
}

/** Precedence: explicit `--profile` flag > $VAULTIC_PROFILE (for scripting) > the active profile. */
export function resolveProfile(explicit?: string): string {
  return explicit ?? process.env.VAULTIC_PROFILE ?? loadFile()?.activeProfile ?? DEFAULT_PROFILE;
}

export function loadCredentials(profile?: string): Credentials | null {
  const file = loadFile();
  if (!file) return null;
  return file.profiles[resolveProfile(profile)] ?? null;
}

/** Offline copies belong to the credential that fetched them, so they go when it does. */
function clearOfflineCopies(profile: string): void {
  try {
    removeEntries((h) => h.profile === profile);
  } catch (err) {
    console.error(`vaultic: could not delete offline copies: ${err instanceof Error ? err.message : String(err)}`);
  }
}

/** Saves under `profile` (default profile if omitted) and makes it the active profile. */
export function saveCredentials(creds: Credentials, profile?: string): void {
  const file = loadFile() ?? { activeProfile: DEFAULT_PROFILE, profiles: {} };
  const name = profile ?? DEFAULT_PROFILE;
  clearOfflineCopies(name);
  file.profiles[name] = creds;
  file.activeProfile = name;
  writeFile(file);
}

/** Clears `profile` (active profile if omitted). Falls back the active pointer to another
 *  remaining profile, if any, so `whoami`/`logout` keep working without an explicit --profile. */
export function clearCredentials(profile?: string): void {
  const name = resolveProfile(profile);
  clearOfflineCopies(name);
  const file = loadFile();
  if (!file) return;
  delete file.profiles[name];
  if (Object.keys(file.profiles).length === 0) {
    if (existsSync(CREDENTIALS_PATH)) rmSync(CREDENTIALS_PATH);
    return;
  }
  if (file.activeProfile === name) {
    file.activeProfile = Object.keys(file.profiles)[0];
  }
  writeFile(file);
}

export function listProfiles(): { name: string; active: boolean; serverUrl: string; email?: string }[] {
  const file = loadFile();
  if (!file) return [];
  return Object.entries(file.profiles).map(([name, creds]) => ({
    name,
    active: name === file.activeProfile,
    serverUrl: creds.serverUrl,
    email: creds.email,
  }));
}

/** Switches the active profile to an already-saved one, without re-authenticating. */
export function useProfile(name: string): Credentials {
  const file = loadFile();
  const creds = file?.profiles[name];
  if (!file || !creds) {
    throw new Error(`No saved profile named "${name}". Run \`vaultic login --profile ${name}\` first.`);
  }
  file.activeProfile = name;
  writeFile(file);
  return creds;
}

export function requireCredentials(profile?: string): Credentials {
  const creds = loadCredentials(profile);
  if (!creds) {
    throw new Error("Not logged in. Run `vaultic login` first.");
  }
  return creds;
}

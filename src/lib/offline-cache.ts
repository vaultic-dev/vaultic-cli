import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { deleteKey, readKey, storeKey } from "./keychain.js";

/**
 * Encrypted last-known-good copies of environments, for when the server is unreachable. One file
 * per (profile, server, workspace, project, environment, credential) in ~/.vaultic/cache, sealed
 * with AES-256-GCM under a key held in the OS keychain. The header is readable, for `vaultic cache
 * list`, but authenticated: editing it, say to extend the expiry, makes the file undecryptable.
 * See docs/feature/13-offline-cache.md in the server repo.
 */

const CACHE_DIR = path.join(os.homedir(), ".vaultic", "cache");
const EXTENSION = ".enc";

export interface CacheScope {
  profile: string;
  serverUrl: string;
  workspace: string;
  project: string;
  environment: string;
  /** The folder part of the export request ("path=%2Fdb&recursive=true"); absent for the root
   *  folder alone, so copies saved before folders existed keep their id. */
  folder?: string;
}

export interface CacheHeader extends CacheScope {
  v: 1;
  createdAt: number;
  maxAgeSeconds: number;
  /** Latest local time this file was written or used at. An earlier clock was set back. */
  lastSeenAt: number;
  keyCount: number;
  /** `forbid_plaintext_export` applied at save time: only `vaultic run` may use this copy. */
  plaintextDenied: boolean;
}

interface CacheFile extends CacheHeader {
  iv: string;
  ciphertext: string;
  tag: string;
}

/** Why there is no usable copy; the message completes "No usable offline copy: ...". */
export class CacheMissError extends Error {
  constructor(
    message: string,
    readonly saved = true
  ) {
    super(message);
  }
}

const filePath = (id: string) => path.join(CACHE_DIR, id + EXTENSION);

/** `identity` stands for the credential (a hash of it), so no other login can match the file. */
export function cacheId(scope: CacheScope, identity: string): string {
  const tuple = [scope.profile, scope.serverUrl, scope.workspace, scope.project, scope.environment, identity];
  if (scope.folder) tuple.push(scope.folder);
  return createHash("sha256").update(JSON.stringify(tuple)).digest("hex");
}

function associatedData(id: string, h: CacheHeader): Buffer {
  return Buffer.from(
    JSON.stringify([
      id, h.v, h.profile, h.serverUrl, h.workspace, h.project, h.environment,
      h.createdAt, h.maxAgeSeconds, h.lastSeenAt, h.keyCount, h.plaintextDenied,
      ...(h.folder ? [h.folder] : []),
    ])
  );
}

function writeSealed(id: string, key: Buffer, header: CacheHeader, values: Record<string, string>): void {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  cipher.setAAD(associatedData(id, header));
  const ciphertext = Buffer.concat([cipher.update(JSON.stringify(values), "utf8"), cipher.final()]);
  const file: CacheFile = {
    ...header,
    iv: iv.toString("base64"),
    ciphertext: ciphertext.toString("base64"),
    tag: cipher.getAuthTag().toString("base64"),
  };
  mkdirSync(CACHE_DIR, { recursive: true, mode: 0o700 });
  chmodSync(CACHE_DIR, 0o700);
  const tmp = `${filePath(id)}.${process.pid}.tmp`;
  try {
    writeFileSync(tmp, JSON.stringify(file), { mode: 0o600 });
    renameSync(tmp, filePath(id));
  } finally {
    rmSync(tmp, { force: true });
  }
}

function readFile(id: string): CacheFile | null {
  try {
    const file = JSON.parse(readFileSync(filePath(id), "utf8")) as CacheFile;
    return file?.v === 1 ? file : null;
  } catch {
    return null;
  }
}

export const expiresAt = (h: CacheHeader) => h.createdAt + h.maxAgeSeconds * 1000;

/** Saves a copy and returns its key, to pass back as `key` when saving again: reading the
 *  keychain starts a process. Throws when the keychain or the disk doesn't cooperate. */
export function saveEntry(
  id: string,
  scope: CacheScope,
  values: Record<string, string>,
  policy: { maxAgeSeconds: number; plaintextDenied: boolean },
  key?: Buffer
): Buffer {
  let dataKey = key ?? readKey(id);
  if (!dataKey) {
    dataKey = randomBytes(32);
    storeKey(id, dataKey);
  }
  const now = Date.now();
  writeSealed(
    id,
    dataKey,
    {
      v: 1,
      profile: scope.profile,
      serverUrl: scope.serverUrl,
      workspace: scope.workspace,
      project: scope.project,
      environment: scope.environment,
      ...(scope.folder ? { folder: scope.folder } : {}),
      createdAt: now,
      lastSeenAt: now,
      keyCount: Object.keys(values).length,
      ...policy,
    },
    values
  );
  for (const entry of listEntries()) if (entry.header && now > expiresAt(entry.header)) removeEntry(entry.id);
  return dataKey;
}

/** Decrypts a copy that is still within its max age, or throws `CacheMissError`. */
export function loadEntry(id: string, opts: { plaintext: boolean }): { values: Record<string, string>; header: CacheHeader } {
  if (!existsSync(filePath(id))) throw new CacheMissError("none is saved for this environment and login", false);
  const file = readFile(id);
  if (!file) throw new CacheMissError("the saved one is damaged");
  const now = Date.now();
  if (now > expiresAt(file)) {
    removeEntry(id);
    throw new CacheMissError(`the saved one expired ${formatDuration(now - expiresAt(file))} ago`);
  }
  if (now < file.lastSeenAt) throw new CacheMissError("the system clock is behind the time it was last used");
  if (file.plaintextDenied && opts.plaintext) throw new CacheMissError("a workspace policy forbids plaintext export");

  let key: Buffer | null;
  try {
    key = readKey(id);
  } catch (err) {
    throw new CacheMissError(err instanceof Error ? err.message : String(err));
  }
  if (!key) throw new CacheMissError("its key is no longer in the OS keychain");

  let values: Record<string, string>;
  try {
    const decipher = createDecipheriv("aes-256-gcm", key, Buffer.from(file.iv, "base64"), { authTagLength: 16 });
    decipher.setAAD(associatedData(id, file));
    decipher.setAuthTag(Buffer.from(file.tag, "base64"));
    const plain = Buffer.concat([decipher.update(Buffer.from(file.ciphertext, "base64")), decipher.final()]);
    values = JSON.parse(plain.toString("utf8"));
  } catch {
    throw new CacheMissError("the saved one is damaged or was modified");
  }
  const { iv: _iv, ciphertext: _ciphertext, tag: _tag, ...header } = file;
  try {
    writeSealed(id, key, { ...header, lastSeenAt: now }, values);
  } catch {
    // read-only home: still usable, only the clock check gets weaker
  }
  return { values, header };
}

export function removeEntry(id: string): void {
  if (!existsSync(filePath(id))) return; // spares starting the keychain tool
  rmSync(filePath(id), { force: true });
  deleteKey(id);
}

/** Every saved copy; `header` is null for a file that can't be read. */
export function listEntries(): { id: string; header: CacheHeader | null }[] {
  if (!existsSync(CACHE_DIR)) return [];
  return readdirSync(CACHE_DIR)
    .filter((f) => f.endsWith(EXTENSION))
    .map((f) => f.slice(0, -EXTENSION.length))
    .map((id) => ({ id, header: readFile(id) }));
}

/** Removes the copies `match` selects (all of them, unreadable ones included, when omitted). */
export function removeEntries(match?: (header: CacheHeader) => boolean): number {
  const selected = listEntries().filter(({ header }) => !match || (header !== null && match(header)));
  for (const { id } of selected) removeEntry(id);
  return selected.length;
}

/** "45s", "12m", "5h", "3d" */
export function formatDuration(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  if (s < 60) return `${s}s`;
  if (s < 3600) return `${Math.floor(s / 60)}m`;
  if (s < 2 * 86400) return `${Math.floor(s / 3600)}h`;
  return `${Math.floor(s / 86400)}d`;
}

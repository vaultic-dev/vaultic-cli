import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, readlinkSync, rmSync, rmdirSync, unlinkSync, writeFileSync } from "node:fs";
import path from "node:path";
import type { MountBackend, MountFormat } from "./types.js";

/**
 * Bookkeeping for live mounts: one `.vaultic/mount-<hash>.pid` file per mounted path, removed when
 * the mount goes away. It holds no secrets. It's how a pipe left behind by a killed CLI is told
 * apart from one that's still being served, and how `vaultic mount --unmount` asks the owner to
 * stop: deleting the file is the request, so no signal is ever sent to a pid that may have been
 * reused.
 */
export interface MountRecord {
  pid: number;
  /** The owner's start time as `ps` prints it; guards against pid reuse. Null where unavailable. */
  processStart: string | null;
  path: string;
  backend: MountBackend;
  format: MountFormat;
  environment: string;
  startedAt: string;
  expiresAt: string | null;
}

const STATE_DIR = ".vaultic";

/** `.vaultic/` in the project directory, created on first use with a `.gitignore` of its own. */
export function ensureStateDir(cwd = process.cwd()): string {
  const dir = path.join(cwd, STATE_DIR);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const ignore = path.join(dir, ".gitignore");
  if (!existsSync(ignore)) writeFileSync(ignore, "*\n");
  return dir;
}

export function pathHash(absPath: string): string {
  return createHash("sha256").update(absPath).digest("hex").slice(0, 12);
}

export function recordPath(stateDir: string, absPath: string): string {
  return path.join(stateDir, `mount-${pathHash(absPath)}.pid`);
}

/** Prefix of the pipe backend's private names for `absPath`. Next to the path itself when
 *  `.vaultic/` is on another filesystem. */
export function privatePipePrefix(stateDir: string, absPath: string, sameDevice: boolean): string {
  return sameDevice
    ? path.join(stateDir, `pipe-${pathHash(absPath)}-`)
    : path.join(path.dirname(absPath), `.vaultic-pipe-${pathHash(absPath)}-`);
}

export function removePrivatePipes(prefix: string): void {
  const dir = path.dirname(prefix);
  try {
    for (const name of readdirSync(dir)) if (name.startsWith(path.basename(prefix))) removeIfPipe(path.join(dir, name));
  } catch {
    // no such directory
  }
}

export function fuseMountPoint(stateDir: string, absPath: string): string {
  return path.join(stateDir, "mnt", pathHash(absPath));
}

export function processStartTime(pid: number): string | null {
  if (process.platform === "win32") return null;
  try {
    const out = execFileSync("ps", ["-o", "lstart=", "-p", String(pid)], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
      env: { ...process.env, LC_ALL: "C" },
    });
    return out.trim() || null;
  } catch {
    return null;
  }
}

export function isAlive(record: MountRecord): boolean {
  try {
    process.kill(record.pid, 0);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "EPERM") return false;
  }
  const start = processStartTime(record.pid);
  return !record.processStart || !start || start === record.processStart;
}

export function readRecord(file: string): MountRecord | null {
  try {
    const record = JSON.parse(readFileSync(file, "utf8")) as MountRecord;
    return typeof record.pid === "number" && typeof record.path === "string" ? record : null;
  } catch {
    return null;
  }
}

export function listRecords(stateDir: string): Array<{ file: string; record: MountRecord }> {
  if (!existsSync(stateDir)) return [];
  return readdirSync(stateDir)
    .filter((name) => /^mount-[0-9a-f]{12}\.pid$/.test(name))
    .flatMap((name) => {
      const file = path.join(stateDir, name);
      const record = readRecord(file);
      // The name is derived from the path, so a mismatch means the file was tampered with or
      // copied from elsewhere; never act on the path inside it.
      return record && recordPath(stateDir, record.path) === file ? [{ file, record }] : [];
    });
}

/** Exclusive: throws EEXIST if another CLI claimed the path first. */
export function writeRecord(stateDir: string, record: MountRecord): string {
  const file = recordPath(stateDir, record.path);
  writeFileSync(file, JSON.stringify(record, null, 2) + "\n", { flag: "wx", mode: 0o600 });
  return file;
}

export function removeIfPipe(p: string): boolean {
  try {
    if (!lstatSync(p).isFIFO()) return false;
    unlinkSync(p);
    return true;
  } catch {
    return false;
  }
}

/** Removes `link` only if it's the symlink the FUSE backend made for this mount point. */
export function removeMountLink(link: string, mountPoint: string): void {
  try {
    const target = path.resolve(path.dirname(link), readlinkSync(link));
    if (target === path.join(mountPoint, path.basename(link))) unlinkSync(link);
  } catch {
    // not there, or not a symlink
  }
}

/** Unmounts a FUSE mount point without touching the filesystem behind it, whose owner may be dead
 *  (or be this very process, which couldn't answer while blocked here). */
export function detachFuse(mountPoint: string): void {
  const attempts: Array<[string, string[]]> =
    process.platform === "linux"
      ? [
          ["fusermount3", ["-u", "-z", mountPoint]],
          ["fusermount", ["-u", "-z", mountPoint]],
        ]
      : process.platform === "darwin"
        ? [
            ["umount", [mountPoint]],
            ["diskutil", ["unmount", "force", mountPoint]],
          ]
        : []; // WinFsp drops the mount when its process ends
  for (const [cmd, args] of attempts) {
    try {
      execFileSync(cmd, args, { stdio: "ignore", timeout: 3000 });
      break;
    } catch {
      // try the next tool
    }
  }
  try {
    rmdirSync(mountPoint);
  } catch {
    // still busy, or already gone
  }
}

/** Clears what a killed CLI left at `absPath`. Only ever removes pipes and Vaultic's own links. */
export function removeStale(stateDir: string, absPath: string): void {
  const mountPoint = fuseMountPoint(stateDir, absPath);
  const record = readRecord(recordPath(stateDir, absPath));
  if (record?.backend === "fuse") {
    detachFuse(mountPoint);
    removeMountLink(absPath, mountPoint);
  } else {
    removeIfPipe(absPath);
  }
  for (const sameDevice of [true, false]) removePrivatePipes(privatePipePrefix(stateDir, absPath, sameDevice));
  rmSync(recordPath(stateDir, absPath), { force: true });
}

/** `vaultic export` onto a live mount would block on the pipe forever, or fail oddly on FUSE. */
export function assertNotMounted(file: string, cwd = process.cwd()): void {
  const info = lstatSync(path.resolve(cwd, file), { throwIfNoEntry: false });
  if (info?.isFIFO() || (info?.isSymbolicLink() && isMountLink(path.resolve(cwd, file)))) {
    throw new Error(`${file} is a vaultic mount. Remove it first with: vaultic mount --unmount ${file}`);
  }
}

function isMountLink(link: string): boolean {
  return readlinkSync(link).split(path.sep).join("/").includes(`${STATE_DIR}/mnt/`);
}

import { spawnSync } from "node:child_process";
import { existsSync, lstatSync, readFileSync, realpathSync, statSync, unlinkSync } from "node:fs";
import path from "node:path";
import type { ProjectConfig } from "../../shared/index.js";
import { parseDotenv } from "../formats.js";
import { isAlive, readRecord, recordPath, removeStale } from "./state.js";
import { MOUNT_FORMATS, type MountFormat } from "./types.js";

export interface MountTarget {
  /** As the user wrote it, for messages. */
  label: string;
  /** Absolute, with the directory's symlinks resolved. */
  path: string;
  format: MountFormat;
}

const EXTENSION_FORMATS: Record<string, MountFormat> = { ".json": "json", ".yaml": "yaml", ".yml": "yaml", ".sh": "shell" };

/** Flag, then `mount.format` for the configured path, then extension, then `export.format`. */
export function resolveFormat(file: string, flag: string | undefined, cfg: ProjectConfig): MountFormat {
  if (flag !== undefined) {
    if (!(MOUNT_FORMATS as readonly string[]).includes(flag)) {
      throw new Error(`Unknown mount format "${flag}". Use one of: ${MOUNT_FORMATS.join(", ")}.`);
    }
    return flag as MountFormat;
  }
  if (cfg.mount?.format && path.normalize(file) === path.normalize(cfg.mount.path ?? ".env")) return cfg.mount.format;
  const base = path.basename(file);
  const byExtension = EXTENSION_FORMATS[path.extname(base).toLowerCase()];
  if (byExtension) return byExtension;
  if (base === ".env" || base.startsWith(".env.") || base.endsWith(".env")) return "dotenv";
  const exported = cfg.export?.format;
  return exported && exported !== "appsettings" ? exported : "dotenv";
}

export function resolveTarget(file: string, flag: string | undefined, cfg: ProjectConfig, cwd = process.cwd()): MountTarget {
  const abs = path.resolve(cwd, file);
  const dir = path.dirname(abs);
  if (!existsSync(dir) || !statSync(dir).isDirectory()) throw new Error(`Can't mount ${file}: ${dir} is not a directory.`);
  return { label: file, path: path.join(realpathSync(dir), path.basename(abs)), format: resolveFormat(file, flag, cfg) };
}

const SYNC_FOLDERS: Array<[RegExp, string]> = [
  [/\/Library\/Mobile Documents(\/|$)/, "iCloud Drive"],
  [/\/Library\/CloudStorage(\/|$)/, "a cloud storage folder"],
  [/[\\/]Dropbox( \([^\\/]*\))?([\\/]|$)/, "Dropbox"],
  [/[\\/]OneDrive( - [^\\/]*)?([\\/]|$)/, "OneDrive"],
  [/[\\/]Google Drive([\\/]|$)/, "Google Drive"],
];

export function syncFolderName(absPath: string): string | null {
  return SYNC_FOLDERS.find(([pattern]) => pattern.test(absPath))?.[1] ?? null;
}

/** False only when git says the path isn't ignored; true outside a repository or without git. */
function isGitignored(absPath: string): boolean {
  const res = spawnSync("git", ["check-ignore", "-q", "--", absPath], { cwd: path.dirname(absPath), stdio: "ignore" });
  return res.status !== 1;
}

/**
 * Makes sure `target.path` is free: refuses a live mount or an existing file, clears what a killed
 * CLI left behind, and with `replace` deletes a plaintext file, but never one holding keys that
 * would be lost with it. Returns warnings to print.
 */
export function prepareTarget(target: MountTarget, stateDir: string, opts: { replace?: boolean; servedKeys: string[] }): string[] {
  const { label, path: abs } = target;
  const warnings: string[] = [];

  const synced = syncFolderName(abs);
  if (synced) {
    throw new Error(`Can't mount ${label}: it is inside ${synced}, which can't sync mounts and may copy what it reads. Move the project out of it.`);
  }

  const record = readRecord(recordPath(stateDir, abs));
  if (record && isAlive(record)) {
    throw new Error(`${label} is already mounted by another vaultic process (pid ${record.pid}). Stop it with: vaultic mount --unmount ${label}`);
  }
  removeStale(stateDir, abs);

  const info = lstatSync(abs, { throwIfNoEntry: false });
  if (info) {
    if (!info.isFile()) throw new Error(`Can't mount ${label}: something that isn't a regular file is already there. Remove it first.`);
    if (!opts.replace) {
      throw new Error(
        `${label} already exists as a plaintext file. Check that its secrets are in Vaultic, then delete it or pass --replace. ` +
          `Consider rotating the values it held.`
      );
    }
    const served = new Set(opts.servedKeys);
    const missing = localKeys(abs, target.format).filter((k) => !served.has(k));
    if (missing.length > 0) {
      throw new Error(
        `Not replacing ${label}: it has keys this mount wouldn't serve (${missing.join(", ")}). ` +
          `Import them with \`vaultic import ${label}\`, or delete the file yourself.`
      );
    }
    unlinkSync(abs);
    warnings.push(`Deleted the plaintext ${label}. Consider rotating the values it held.`);
  }

  if (!isGitignored(abs)) {
    warnings.push(`${label} is not in .gitignore. The mount itself can't leak through git, but a later \`vaultic export\` could.`);
  }
  return warnings;
}

/** Top-level keys of an existing file; throws when it can't be read, so it's never deleted blind. */
function localKeys(file: string, format: MountFormat): string[] {
  const text = readFileSync(file, "utf8");
  if (format === "dotenv" || format === "shell") return Object.keys(parseDotenv(text));
  if (format === "json") {
    try {
      return Object.keys(JSON.parse(text) as object);
    } catch {
      throw new Error(`Not replacing ${file}: it isn't valid JSON, so its keys can't be checked. Delete it yourself.`);
    }
  }
  return text.split("\n").flatMap((line) => /^([^\s#:][^:]*):/.exec(line)?.[1] ?? []);
}

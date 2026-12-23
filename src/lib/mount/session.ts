import { existsSync, rmSync } from "node:fs";
import type { ProjectConfig } from "../../shared/index.js";
import { renderFile } from "../formats.js";
import { filterKeys } from "../glob.js";
import { mountFuse } from "./fuse.js";
import { MAX_PIPE_MOUNTS, mountPipe } from "./pipe.js";
import { ensureStateDir, processStartTime, writeRecord } from "./state.js";
import { prepareTarget, resolveTarget } from "./target.js";
import { MOUNT_BACKENDS, type MountBackend, type MountFormat, type SecretMount } from "./types.js";

export interface SessionOptions {
  cfg: ProjectConfig;
  environment: string;
  /** Paths to mount; an empty string means the configured (or default) path. */
  paths: string[];
  format?: string;
  maxReads?: string;
  backend?: string;
  replace?: boolean;
  expiresAt?: Date;
}

export interface MountSession {
  labels: string[];
  update(values: Record<string, string>): void;
  /** Removes every mount. Synchronous and idempotent. */
  close(): void;
  /** Settles when no mount is left, however that came about; rejects if one broke. */
  done: Promise<void>;
}

const UNMOUNT_POLL_MS = 500;

export function parseMaxReads(raw: string | undefined, cfg: ProjectConfig): number | null {
  if (raw === undefined) return cfg.mount?.max_reads ?? null;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 1) throw new Error(`Invalid max reads "${raw}" (expected a whole number, 1 or more).`);
  return n;
}

export function resolveBackend(raw: string | undefined, cfg: ProjectConfig, platform: string = process.platform): MountBackend {
  const backend = raw ?? cfg.mount?.backend ?? "pipe";
  if (!(MOUNT_BACKENDS as readonly string[]).includes(backend)) {
    throw new Error(`Unknown mount backend "${backend}". Use one of: ${MOUNT_BACKENDS.join(", ")}.`);
  }
  if (backend === "pipe" && platform === "win32") {
    throw new Error(
      "Windows has no named pipes at file paths. Use `vaultic run` without --mount to inject environment variables, " +
        "or the experimental fuse backend with WinFsp (see the docs)."
    );
  }
  return backend as MountBackend;
}

/** Applies the same `export.include`/`exclude` filters as `vaultic export`. */
export function renderMount(values: Record<string, string>, format: MountFormat, cfg: ProjectConfig): Buffer {
  const keys = servedKeys(values, cfg);
  return Buffer.from(renderFile(Object.fromEntries(keys.map((k) => [k, values[k]])), format));
}

function servedKeys(values: Record<string, string>, cfg: ProjectConfig): string[] {
  return filterKeys(Object.keys(values), cfg.export?.include ?? ["*"], cfg.export?.exclude ?? []);
}

/** Mounts every path, or none: a failure part-way removes the ones already up. */
export async function openMounts(values: Record<string, string>, opts: SessionOptions): Promise<MountSession> {
  const { cfg } = opts;
  const backend = resolveBackend(opts.backend, cfg);
  const maxReads = parseMaxReads(opts.maxReads, cfg);
  const targets = opts.paths.map((p) => resolveTarget(p || cfg.mount?.path || ".env", opts.format, cfg));
  if (new Set(targets.map((t) => t.path)).size !== targets.length) throw new Error("The same path is mounted twice.");
  if (backend === "pipe" && targets.length > MAX_PIPE_MOUNTS) {
    throw new Error(`At most ${MAX_PIPE_MOUNTS} paths can be mounted as pipes at once. The fuse backend has no such limit.`);
  }

  const stateDir = ensureStateDir();
  const processStart = processStartTime(process.pid);
  const live: Array<{ mount: SecretMount; format: MountFormat; record: string }> = [];

  const close = () => {
    clearInterval(unmountPoll);
    for (const { mount, record } of live) {
      mount.close();
      rmSync(record, { force: true });
    }
  };
  // Deleting a record is how `vaultic mount --unmount` asks for that path to go.
  const unmountPoll = setInterval(() => {
    for (const { mount, record } of live) if (!existsSync(record)) mount.close();
  }, UNMOUNT_POLL_MS);
  unmountPoll.unref();
  // Covers process.exit() and uncaught errors; signals are the caller's to handle.
  process.on("exit", close);

  try {
    for (const target of targets) {
      const warnings = prepareTarget(target, stateDir, { replace: opts.replace, servedKeys: servedKeys(values, cfg) });
      for (const w of warnings) console.error(`vaultic: ${w}`);
      const record = writeRecord(stateDir, {
        pid: process.pid,
        processStart,
        path: target.path,
        backend,
        format: target.format,
        environment: opts.environment,
        startedAt: new Date().toISOString(),
        expiresAt: opts.expiresAt?.toISOString() ?? null,
      });
      try {
        const start = backend === "fuse" ? mountFuse : mountPipe;
        const mount = await start({ path: target.path, content: renderMount(values, target.format, cfg), maxReads, stateDir });
        live.push({ mount, format: target.format, record });
      } catch (err) {
        rmSync(record, { force: true });
        throw err;
      }
    }
  } catch (err) {
    close();
    process.off("exit", close);
    throw err;
  }

  const done = Promise.all(live.map(({ mount, record }) => mount.done.finally(() => rmSync(record, { force: true })))).then(
    () => {},
    (err) => {
      close();
      throw err;
    }
  );
  done.catch(() => {}); // callers attach theirs later
  return {
    labels: targets.map((t) => t.label),
    close,
    done: done.finally(() => clearInterval(unmountPoll)),
    update(next) {
      for (const { mount, format } of live) mount.update(renderMount(next, format, cfg));
    },
  };
}

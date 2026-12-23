import { existsSync, lutimesSync, mkdirSync, rmdirSync, symlinkSync } from "node:fs";
import path from "node:path";
import { FH_OFFSET, opCount, opIndex, statLayout, writeStat, type FuseFlavor, type FuseOp } from "./fuse-abi.js";
import { detachFuse, fuseMountPoint, removeMountLink } from "./state.js";
import type { MountOptions, SecretMount } from "./types.js";

type Koffi = typeof import("koffi");
type Library = ReturnType<Koffi["load"]>;

const ENOENT = 2;
const EACCES = 13;
const EROFS = 30;
const S_IFREG = 0o100000;
const S_IFDIR = 0o040000;
const START_TIMEOUT_MS = 10_000;

/** The FFI package is an optional peer dependency: only this backend needs native code. */
async function loadKoffi(): Promise<Koffi> {
  try {
    const mod = (await import("koffi")) as unknown as Koffi & { default?: Koffi };
    return mod.default ?? mod;
  } catch {
    throw new Error("The fuse backend needs the optional `koffi` package. Install it next to the CLI: npm install -g koffi");
  }
}

function libraryCandidates(): Array<{ file: string; flavor: FuseFlavor }> {
  switch (process.platform) {
    case "linux":
      return [
        { file: "libfuse3.so.4", flavor: "fuse3" },
        { file: "libfuse3.so.3", flavor: "fuse3" },
        { file: "libfuse.so.2", flavor: "fuse2" },
      ];
    case "darwin":
      return ["/usr/local/lib/libfuse.2.dylib", "/usr/local/lib/libfuse-t.dylib"].map((file) => ({ file, flavor: "fuse2" }));
    case "win32": {
      const base = process.env["ProgramFiles(x86)"] ?? "C:\\Program Files (x86)";
      const dll = process.arch === "arm64" ? "winfsp-a64.dll" : "winfsp-x64.dll";
      return [{ file: path.win32.join(base, "WinFsp", "bin", dll), flavor: "winfsp" }];
    }
    default:
      return [];
  }
}

const INSTALL_HINT: Record<string, string> = {
  linux: "Install libfuse 3 (package `fuse3`).",
  darwin: "Install macFUSE (https://macfuse.io) or FUSE-T (https://www.fuse-t.org).",
  win32: "Install WinFsp (https://winfsp.dev).",
};

function openLibrary(koffi: Koffi): { lib: Library; flavor: FuseFlavor } {
  for (const { file, flavor } of libraryCandidates()) {
    try {
      return { lib: koffi.load(file), flavor };
    } catch {
      // try the next one
    }
  }
  throw new Error(`No FUSE library found. ${INSTALL_HINT[process.platform] ?? "FUSE isn't supported on this platform."}`);
}

/**
 * Serves content as a regular read-only file on a FUSE filesystem of its own, mounted at
 * `.vaultic/mnt/<hash>/`, with a symlink to it at `path`. Unlike a pipe the file can be stat'ed,
 * seeked and read by several processes at once.
 *
 * The filesystem is answered by this process's event loop, so nothing here may touch the mount
 * synchronously once it's up: the call would wait for an answer that can't be given.
 */
export async function mountFuse(opts: MountOptions): Promise<SecretMount> {
  const layout = statLayout(process.platform, process.arch);
  if (!layout) throw new Error(`The fuse backend doesn't support ${process.platform}/${process.arch}.`);
  const koffi = await loadKoffi();
  const { lib, flavor } = openLibrary(koffi);

  const fileName = path.basename(opts.path);
  const mountPoint = fuseMountPoint(opts.stateDir, opts.path);
  mkdirSync(path.dirname(mountPoint), { recursive: true, mode: 0o700 });
  // WinFsp creates the mount point itself and refuses one that exists.
  if (flavor === "winfsp") {
    if (existsSync(mountPoint)) rmdirSync(mountPoint);
  } else mkdirSync(mountPoint, { recursive: true, mode: 0o700 });

  let content = opts.content;
  let mtime = new Date();
  let opens = 0;
  let nextHandle = 1n;
  let closed = false;
  /** Each open file keeps the content it was opened with, so an update can't tear a read. */
  const handles = new Map<bigint, Buffer>();
  const exhausted = () => opts.maxReads !== null && opens >= opts.maxReads;

  const uid = process.getuid?.() ?? 0;
  const gid = process.getgid?.() ?? 0;
  const memory = (ptr: unknown, length: number) => Buffer.from(koffi.view(ptr, length));
  const handleOf = (fi: unknown) => memory(fi, FH_OFFSET[flavor] + 8).readBigUInt64LE(FH_OFFSET[flavor]);
  const isFile = (p: string) => p === `/${fileName}`;

  let started = () => {};
  let onClose = () => {};
  const ready = new Promise<void>((resolve) => (started = resolve));

  const getattr = (p: string, st: unknown): number => {
    const common = { uid, gid, mtime };
    const out = memory(st, layout.size);
    if (p === "/") writeStat(out, layout, { ...common, mode: S_IFDIR | 0o500, nlink: 2, size: 0 });
    else if (isFile(p) && (!exhausted() || handles.size > 0)) {
      writeStat(out, layout, { ...common, mode: S_IFREG | 0o400, nlink: 1, size: content.length });
    } else return -ENOENT;
    return 0;
  };
  const openFile = (p: string, fi: unknown): number => {
    if (!isFile(p) || exhausted()) return -ENOENT;
    const info = memory(fi, FH_OFFSET[flavor] + 8);
    if ((info.readInt32LE(0) & 3) !== 0) return flavor === "winfsp" ? -EACCES : -EROFS;
    opens++;
    const handle = nextHandle++;
    handles.set(handle, Buffer.from(content));
    info.writeBigUInt64LE(handle, FH_OFFSET[flavor]);
    return 0;
  };
  const read = (_p: string, buf: unknown, size: number | bigint, offset: number | bigint, fi: unknown): number => {
    const data = handles.get(handleOf(fi));
    if (!data) return -EACCES;
    const chunk = data.subarray(Number(offset), Number(offset) + Number(size));
    if (chunk.length > 0) chunk.copy(memory(buf, chunk.length));
    return chunk.length;
  };
  const release = (_p: string, fi: unknown): number => {
    const handle = handleOf(fi);
    handles.get(handle)?.fill(0);
    handles.delete(handle);
    if (exhausted() && handles.size === 0) setImmediate(close);
    return 0;
  };
  const fillerType =
    flavor === "fuse3"
      ? koffi.proto("int", ["void *", "str", "void *", "int64_t", "int"])
      : koffi.proto("int", ["void *", "str", "void *", "int64_t"]);
  const readdir = (p: string, buf: unknown, filler: unknown): number => {
    if (p !== "/") return -ENOENT;
    for (const name of [".", "..", ...(exhausted() ? [] : [fileName])]) {
      if (flavor === "fuse3") koffi.call(filler, fillerType, buf, name, null, 0, 0);
      else koffi.call(filler, fillerType, buf, name, null, 0);
    }
    return 0;
  };
  const init = (): null => {
    started();
    return null;
  };

  const info = flavor === "fuse3" ? ["void *"] : [];
  const registered: bigint[] = [];
  const callback = (fn: (...args: never[]) => unknown, result: string, args: string[]) => {
    const ptr = koffi.register(fn, koffi.pointer(koffi.proto(result, args)));
    registered.push(ptr);
    return ptr;
  };
  const table: Array<[FuseOp, bigint]> = [
    ["getattr", callback(getattr, "int", ["str", "void *", ...info])],
    ["open", callback(openFile, "int", ["str", "void *"])],
    ["read", callback(read, "int", ["str", "void *", "size_t", "int64_t", "void *"])],
    ["release", callback(release, "int", ["str", "void *"])],
    ["readdir", callback(readdir, "int", ["str", "void *", "void *", "int64_t", "void *", ...(flavor === "fuse3" ? ["int"] : [])])],
    ["init", callback(init, "void *", flavor === "fuse3" ? ["void *", "void *"] : ["void *"])],
  ];
  const ops = Buffer.alloc(opCount(flavor) * 8);
  for (const [op, ptr] of table) ops.writeBigUInt64LE(ptr, opIndex(flavor, op) * 8);

  // Zero timeouts: the kernel asks again on every lookup, so updates and --max-reads show at once.
  const mountOptions =
    flavor === "winfsp"
      ? ["uid=-1", "gid=-1", "FileSystemName=vaultic"]
      : ["ro", "fsname=vaultic", "default_permissions", "attr_timeout=0", "entry_timeout=0"];
  const argv = ["vaultic", "-f", "-s", "-o", mountOptions.join(","), mountPoint];

  const exit = new Promise<number>((resolve, reject) => {
    const finish = (err: unknown, code: number) => (err ? reject(err) : resolve(code));
    if (flavor === "winfsp") {
      const main = lib.func("fsp_fuse_main_real", "int", ["void *", "int", "str *", "void *", "size_t", "void *"]);
      main.async(winfspEnv(koffi, callback), argv.length, argv, ops, ops.length, null, finish);
    } else {
      const main = lib.func("fuse_main_real", "int", ["int", "str *", "void *", "size_t", "void *"]);
      main.async(argv.length, argv, ops, ops.length, null, finish);
    }
  });

  function close(): void {
    if (closed) return;
    closed = true;
    removeMountLink(opts.path, mountPoint);
    detachFuse(mountPoint);
    content.fill(0);
    for (const data of handles.values()) data.fill(0);
    onClose();
  }

  const cwd = process.cwd();
  let timer: NodeJS.Timeout | undefined;
  try {
    await Promise.race([
      ready,
      exit.then((code) => {
        throw new Error(`Could not mount the FUSE filesystem (exit code ${code}).`);
      }),
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error("Timed out mounting the FUSE filesystem.")), START_TIMEOUT_MS);
      }),
    ]);
    // Fails if something appeared at the path meanwhile, rather than replacing it.
    symlinkSync(path.join(path.relative(path.dirname(opts.path), mountPoint), fileName), opts.path, "file");
  } catch (err) {
    close();
    if (process.platform === "win32" && (err as NodeJS.ErrnoException).code === "EPERM") {
      throw new Error(`Windows didn't allow a link at ${opts.path}. Turn on Developer Mode, or run as administrator.`);
    }
    throw err;
  } finally {
    clearTimeout(timer);
    // fuse_main() changes to "/" for the whole process, even in the foreground, before it answers
    // the first request. Commands started later would inherit that.
    process.chdir(cwd);
  }

  // WinFsp has no unmount call we can make from here; the mount goes away with the process.
  const stopped = flavor === "winfsp" ? new Promise<void>((resolve) => (onClose = resolve)) : null;
  const done = Promise.race([exit, ...(stopped ? [stopped] : [])]).then(() => {
    const expected = closed;
    close();
    if (!stopped) for (const ptr of registered) koffi.unregister(ptr);
    if (!expected) throw new Error(`The FUSE filesystem behind ${opts.path} was unmounted.`);
  });

  return {
    done,
    close,
    update(updated) {
      content.fill(0);
      content = updated;
      mtime = new Date();
      if (closed) return;
      try {
        // inotify can't see inside a FUSE filesystem; touching the link is what tells watchers.
        lutimesSync(opts.path, mtime, mtime);
      } catch {
        // the link was removed; reads through the mount point still work
      }
    },
  };
}

/** `struct fsp_fuse_env`, which WinFsp's headers fill in for C programs (FSP_FUSE_ENV_INIT). */
function winfspEnv(koffi: Koffi, callback: (fn: (...args: never[]) => unknown, result: string, args: string[]) => bigint): Buffer {
  const crt = koffi.load("msvcrt.dll");
  const env = Buffer.alloc(9 * 8);
  env.writeUInt32LE("W".charCodeAt(0), 0);
  env.writeBigUInt64LE(koffi.address(crt.symbol("malloc")), 8);
  env.writeBigUInt64LE(koffi.address(crt.symbol("free")), 16);
  env.writeBigUInt64LE(callback(() => 0, "int", ["int"]), 24); // daemonize
  env.writeBigUInt64LE(callback(() => 0, "int", ["void *"]), 32); // set_signal_handlers
  return env;
}

/**
 * The parts of the FUSE high-level C API the read-only backend needs, for the three libraries that
 * provide it: libfuse 3 and 2 on Linux, macFUSE/FUSE-T (libfuse 2 API) on macOS, and WinFsp's FUSE 2
 * layer on Windows. Operation tables and struct layouts are plain data here so they can be tested
 * without the libraries. Only 64-bit platforms are supported.
 *
 * Sources: /usr/include/fuse3/fuse.h, /usr/include/fuse/fuse.h, sys/stat.h, and WinFsp's
 * inc/fuse/{fuse,fuse_common,winfsp_fuse}.h.
 */

export type FuseFlavor = "fuse3" | "fuse2" | "winfsp";

const FUSE3_OPS = [
  "getattr", "readlink", "mknod", "mkdir", "unlink", "rmdir", "symlink", "rename", "link", "chmod",
  "chown", "truncate", "open", "read", "write", "statfs", "flush", "release", "fsync", "setxattr",
  "getxattr", "listxattr", "removexattr", "opendir", "readdir", "releasedir", "fsyncdir", "init",
] as const;

const FUSE2_OPS = [
  "getattr", "readlink", "getdir", "mknod", "mkdir", "unlink", "rmdir", "symlink", "rename", "link",
  "chmod", "chown", "truncate", "utime", "open", "read", "write", "statfs", "flush", "release",
  "fsync", "setxattr", "getxattr", "listxattr", "removexattr", "opendir", "readdir", "releasedir",
  "fsyncdir", "init",
] as const;

export type FuseOp = "getattr" | "open" | "read" | "release" | "readdir" | "init";

// WinFsp swaps getdir and readlink, which we don't implement; the rest is in FUSE 2 order.
const OPS: Record<FuseFlavor, readonly string[]> = { fuse3: FUSE3_OPS, fuse2: FUSE2_OPS, winfsp: FUSE2_OPS };

/** Number of pointers in the (truncated) `struct fuse_operations` we pass; its size is an argument. */
export const opCount = (flavor: FuseFlavor): number => OPS[flavor].length;
export const opIndex = (flavor: FuseFlavor, op: FuseOp): number => OPS[flavor].indexOf(op);

/** Offset of `fh` in `struct fuse_file_info`. */
export const FH_OFFSET: Record<FuseFlavor, number> = { fuse3: 16, fuse2: 24, winfsp: 16 };

export interface FileAttr {
  mode: number;
  nlink: number;
  uid: number;
  gid: number;
  size: number;
  mtime: Date;
}

interface StatLayout {
  size: number;
  mode: number;
  modeBytes: 2 | 4;
  nlink: number;
  nlinkBytes: 2 | 4 | 8;
  uid: number;
  gid: number;
  length: number;
  /** atime, mtime, ctime: each { int64 sec, int64 nsec } */
  times: [number, number, number];
}

const STAT_LAYOUTS: Record<string, StatLayout> = {
  "linux-x64": { size: 144, nlink: 16, nlinkBytes: 8, mode: 24, modeBytes: 4, uid: 28, gid: 32, length: 48, times: [72, 88, 104] },
  "linux-arm64": { size: 128, mode: 16, modeBytes: 4, nlink: 20, nlinkBytes: 4, uid: 24, gid: 28, length: 48, times: [72, 88, 104] },
  darwin: { size: 144, mode: 4, modeBytes: 2, nlink: 6, nlinkBytes: 2, uid: 16, gid: 20, length: 96, times: [32, 48, 64] },
  win32: { size: 128, mode: 16, modeBytes: 4, nlink: 20, nlinkBytes: 2, uid: 24, gid: 28, length: 40, times: [48, 64, 80] },
};

export function statLayout(platform: string, arch: string): StatLayout | null {
  if (arch !== "x64" && arch !== "arm64") return null;
  return STAT_LAYOUTS[`${platform}-${arch}`] ?? STAT_LAYOUTS[platform] ?? null;
}

/** Fills a zeroed `struct stat`. */
export function writeStat(out: Buffer, layout: StatLayout, attr: FileAttr): void {
  out.fill(0);
  out.writeUIntLE(attr.mode, layout.mode, layout.modeBytes);
  if (layout.nlinkBytes === 8) out.writeBigUInt64LE(BigInt(attr.nlink), layout.nlink);
  else out.writeUIntLE(attr.nlink, layout.nlink, layout.nlinkBytes);
  out.writeUInt32LE(attr.uid >>> 0, layout.uid);
  out.writeUInt32LE(attr.gid >>> 0, layout.gid);
  out.writeBigInt64LE(BigInt(attr.size), layout.length);
  const ms = attr.mtime.getTime();
  for (const offset of layout.times) {
    out.writeBigInt64LE(BigInt(Math.floor(ms / 1000)), offset);
    out.writeBigInt64LE(BigInt((ms % 1000) * 1_000_000), offset + 8);
  }
}

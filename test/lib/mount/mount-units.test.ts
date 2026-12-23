import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { FH_OFFSET, opCount, opIndex, statLayout, writeStat } from "../../../src/lib/mount/fuse-abi.js";
import { parseMaxReads, resolveBackend } from "../../../src/lib/mount/session.js";
import { listRecords, recordPath, writeRecord, type MountRecord } from "../../../src/lib/mount/state.js";
import { resolveFormat, syncFolderName } from "../../../src/lib/mount/target.js";
import { ProjectConfigSchema } from "../../../src/shared/index.js";

const cfg = (extra: object = {}) => ProjectConfigSchema.parse({ version: 1, workspace: "w", project: "p", ...extra });

describe("resolveFormat", () => {
  it("prefers the flag, then the mount block, the extension and export.format", () => {
    expect(resolveFormat("a.json", "yaml", cfg())).toBe("yaml");
    expect(resolveFormat("./.env", undefined, cfg({ mount: { format: "shell" } }))).toBe("shell");
    expect(resolveFormat("other.json", undefined, cfg({ mount: { format: "shell" } }))).toBe("json");
    expect(resolveFormat("a.yml", undefined, cfg())).toBe("yaml");
    expect(resolveFormat(".env.local", undefined, cfg({ export: { format: "json" } }))).toBe("dotenv");
    expect(resolveFormat("secrets", undefined, cfg({ export: { format: "json" } }))).toBe("json");
    expect(resolveFormat("secrets", undefined, cfg({ export: { format: "appsettings" } }))).toBe("dotenv");
    expect(() => resolveFormat(".env", "appsettings", cfg())).toThrow(/Unknown mount format/);
  });
});

describe("session options", () => {
  it("validates max reads and backend", () => {
    expect(parseMaxReads(undefined, cfg())).toBeNull();
    expect(parseMaxReads(undefined, cfg({ mount: { max_reads: 3 } }))).toBe(3);
    for (const bad of ["0", "-1", "1.5", "x", ""]) expect(() => parseMaxReads(bad, cfg())).toThrow(/Invalid max reads/);
    expect(resolveBackend(undefined, cfg(), "linux")).toBe("pipe");
    expect(resolveBackend(undefined, cfg({ mount: { backend: "fuse" } }), "win32")).toBe("fuse");
    expect(() => resolveBackend(undefined, cfg(), "win32")).toThrow(/Windows/);
    expect(() => resolveBackend("nfs", cfg(), "linux")).toThrow(/Unknown mount backend/);
  });

  it("spots sync folders without tripping on lookalikes", () => {
    expect(syncFolderName("/Users/a/Library/Mobile Documents/com~apple~CloudDocs/app/.env")).toBe("iCloud Drive");
    expect(syncFolderName("/home/a/Dropbox (Work)/app/.env")).toBe("Dropbox");
    expect(syncFolderName("C:\\Users\\a\\OneDrive - Acme\\app\\.env")).toBe("OneDrive");
    expect(syncFolderName("/home/a/dropbox-client/.env")).toBeNull();
    expect(syncFolderName("/home/a/OneDriveTools/.env")).toBeNull();
  });
});

describe("mount records", () => {
  let dir: string;
  beforeEach(() => (dir = realpathSync(mkdtempSync(path.join(tmpdir(), "vaultic-state-")))));
  afterEach(() => rmSync(dir, { recursive: true, force: true }));
  const record = (p: string): MountRecord => ({
    pid: 1, processStart: null, path: p, backend: "pipe", format: "dotenv", environment: "dev", startedAt: "", expiresAt: null,
  });

  it("claims a path once, and ignores a record whose path doesn't match its name", async () => {
    writeRecord(dir, record("/a/.env"));
    expect(() => writeRecord(dir, record("/a/.env"))).toThrow(/EEXIST/);
    const { renameSync } = await import("node:fs");
    expect(listRecords(dir)).toHaveLength(1);
    renameSync(recordPath(dir, "/a/.env"), recordPath(dir, "/etc/passwd"));
    expect(listRecords(dir)).toEqual([]);
  });
});

// Expected numbers come from the C headers (see fuse-abi.ts), via sizeof/offsetof.
describe("fuse ABI", () => {
  it("indexes the operation tables", () => {
    expect([opIndex("fuse3", "open"), opIndex("fuse3", "read"), opIndex("fuse3", "readdir"), opCount("fuse3")]).toEqual([12, 13, 24, 28]);
    for (const flavor of ["fuse2", "winfsp"] as const) {
      expect([opIndex(flavor, "open"), opIndex(flavor, "read"), opIndex(flavor, "readdir"), opCount(flavor)]).toEqual([14, 15, 26, 30]);
    }
    expect(FH_OFFSET).toEqual({ fuse3: 16, fuse2: 24, winfsp: 16 });
  });

  it.each([
    ["linux", "x64", 144, 24, 48, 88],
    ["linux", "arm64", 128, 16, 48, 88],
    ["darwin", "arm64", 144, 4, 96, 48],
    ["win32", "x64", 128, 16, 40, 64],
  ])("lays out struct stat on %s/%s", (platform, arch, size, mode, length, mtime) => {
    const layout = statLayout(platform, arch)!;
    const out = Buffer.alloc(layout.size, 0xff);
    writeStat(out, layout, { mode: 0o100400, nlink: 1, uid: 501, gid: 20, size: 1234, mtime: new Date(1_700_000_000_250) });
    expect(out.length).toBe(size);
    expect(out.readUInt16LE(mode)).toBe(0o100400);
    expect(out.readBigInt64LE(length)).toBe(1234n);
    expect(out.readBigInt64LE(mtime)).toBe(1_700_000_000n);
    expect(out.readBigInt64LE(mtime + 8)).toBe(250_000_000n);
  });

  it("refuses 32-bit and unknown platforms", () => {
    expect(statLayout("linux", "arm")).toBeNull();
    expect(statLayout("aix", "x64")).toBeNull();
  });
});

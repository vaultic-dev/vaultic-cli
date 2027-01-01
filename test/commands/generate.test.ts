import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { ApiClient } from "../../src/lib/api.js";
import { buildGeneratorSpec, rotationGenerate, secretsKeypairCommand } from "../../src/commands/generate.js";
import { secretsRotateCommand, secretsSetCommand } from "../../src/commands/secrets.js";

describe("generator flags", () => {
  it("turn into rules", () => {
    expect(buildGeneratorSpec(true, { symbols: true })).toMatchObject({ kind: "password", length: 32, symbols: true });
    expect(buildGeneratorSpec("password", { length: "20", symbols: false, exclude: "O0" })).toMatchObject({ length: 20, symbols: false, exclude: "O0" });
    expect(buildGeneratorSpec("base64url", { bytes: "16" })).toEqual({ kind: "base64", bytes: 16, urlSafe: true, padding: false });
    expect(buildGeneratorSpec("aes-128", {})).toEqual({ kind: "symmetric_key", algorithm: "aes-128", encoding: "base64" });
  });

  it("are refused when they can't apply", () => {
    expect(() => buildGeneratorSpec("pin", {})).toThrow(/Can't generate "pin"/);
    expect(() => buildGeneratorSpec("hex", { length: "20" })).toThrow(/--length doesn't apply to hex/);
    expect(() => buildGeneratorSpec("uuid", { symbols: false })).toThrow(/--no-symbols/);
    expect(() => buildGeneratorSpec("password", { length: "abc" })).toThrow(/--length/);
    expect(() => buildGeneratorSpec("password", { length: "4" })).toThrow(/--length/);
  });

  it("reuse the stored rules on a rotation only when nothing is given", () => {
    expect(rotationGenerate(true, { symbols: true })).toBe(true);
    expect(rotationGenerate(true, { length: "40", symbols: true })).toMatchObject({ kind: "password", length: 40 });
  });
});

describe("generate commands", () => {
  const cwd = process.cwd();
  let dir: string;
  let post: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    dir = mkdtempSync(path.join(tmpdir(), "vaultic-generate-"));
    writeFileSync(path.join(dir, ".vaultic.yaml"), "version: 1\nworkspace: ws\nproject: api\ndefault_environment: dev\n");
    process.chdir(dir);
    post = vi.spyOn(ApiClient.prototype, "post").mockResolvedValue({ key: "K", version: 1, privateKey: { key: "A", version: 1 }, publicKey: { key: "B", version: 1 }, publicKeyValue: "PUBLIC" });
    vi.spyOn(ApiClient.prototype, "get").mockResolvedValue({ dependentCount: 0, dependents: [], consumerCount: 0, recentConsumers: [], cloudSyncTargets: [] });
    vi.spyOn(console, "log").mockImplementation(() => {});
    vi.spyOn(console, "error").mockImplementation(() => {});
  });
  afterEach(() => {
    vi.restoreAllMocks();
    process.chdir(cwd);
    rmSync(dir, { recursive: true });
  });

  it("send rules instead of a value", async () => {
    await secretsSetCommand("K", undefined, { env: "dev", generate: "hex", symbols: true });
    expect(post).toHaveBeenLastCalledWith(expect.stringContaining("/environments/dev/secrets"), { key: "K", generate: { kind: "hex", bytes: 32 } });
    await secretsRotateCommand("K", undefined, { env: "dev", generate: true, symbols: true, yes: true });
    expect(post).toHaveBeenLastCalledWith(expect.stringContaining("/secrets/K/rotate"), { generate: true, graceWindow: undefined });
  });

  it("refuse a second source for the value, and generator flags without --generate", async () => {
    await expect(secretsSetCommand("K", "v", { env: "dev", generate: true })).rejects.toThrow(/Don't combine/);
    await expect(secretsRotateCommand("K", undefined, { env: "dev", generate: true, provider: "postgres" })).rejects.toThrow(/Don't combine/);
    await expect(secretsSetCommand("K", "v", { env: "dev", length: "20" })).rejects.toThrow(/--length only works with --generate/);
    expect(post).not.toHaveBeenCalled();
  });

  it("ask for a key pair in one folder and print the public key alone on stdout", async () => {
    await secretsKeypairCommand("/jwt/A", "/jwt/B", { env: "dev", algorithm: "ed25519", format: "pem" });
    expect(post).toHaveBeenLastCalledWith(
      expect.stringMatching(/generate-keypair\?path=%2Fjwt$/),
      expect.objectContaining({ privateKey: "A", publicKey: "B", algorithm: "ed25519" })
    );
    expect(vi.mocked(console.log).mock.calls).toEqual([["PUBLIC"]]);
    await expect(secretsKeypairCommand("/a/A", "/b/B", { env: "dev", algorithm: "ed25519", format: "pem" })).rejects.toThrow(/same folder/);
    await expect(secretsKeypairCommand("A", "B", { env: "dev", algorithm: "dsa", format: "pem" })).rejects.toThrow(/--algorithm/);
  });
});

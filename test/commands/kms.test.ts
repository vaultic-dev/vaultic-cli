import { describe, expect, it } from "vitest";
import { buildKmsUpdate, kmsCreateCommand, kmsDeleteCommand, parseContext, parseCount } from "../../src/commands/kms.js";
import { tokensCreateCommand } from "../../src/commands/tokens.js";

describe("kms flags", () => {
  it("parses the context", () => {
    expect(parseContext(["table=orders", "note=a=b", "empty="])).toEqual({ table: "orders", note: "a=b", empty: "" });
    expect(() => parseContext(["table"])).toThrow(/name=value/);
  });

  it("sends only what changed", () => {
    expect(buildKmsUpdate({ rotateEvery: "never", logUses: "off" })).toEqual({ rotationDays: null, logUses: false });
    expect(buildKmsUpdate({ enabled: false })).toEqual({ enabled: false });
    expect(buildKmsUpdate({ minVersion: "3", description: "" })).toEqual({ minVersion: 3, description: null });
    expect(() => buildKmsUpdate({})).toThrow(/Nothing to change/);
    expect(() => buildKmsUpdate({ logUses: "yes" })).toThrow(/"on" or "off"/);
    expect(() => parseCount("--days", "1.5")).toThrow(/--days/);
  });

  it("refuses unknown types and unconfirmed deletions before anything is sent", async () => {
    await expect(kmsCreateCommand("k", { type: "des" })).rejects.toThrow(/Unknown type "des"/);
    await expect(kmsDeleteCommand("k", { days: "30" })).rejects.toThrow(/--yes/);
  });

  it("checks token scopes, and keeps secrets out of a KMS token", async () => {
    await expect(tokensCreateCommand("t", { kms: ["orders:steal"] })).rejects.toThrow(/--kms orders:steal/);
    await expect(tokensCreateCommand("t", { kms: ["orders:*"], env: "prod" })).rejects.toThrow(/--secrets/);
  });
});

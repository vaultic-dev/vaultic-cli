import { describe, it, expect } from "vitest";
import { parsePermissions } from "../../src/commands/roles.js";

describe("custom role --perm parsing", () => {
  it("accepts comma- and space-separated, repeatable values and dedupes", () => {
    expect(parsePermissions(["secrets.read_metadata,secrets.reveal", "secrets.reveal audit.read"])).toEqual([
      "secrets.read_metadata",
      "secrets.reveal",
      "audit.read",
    ]);
  });
  it("rejects unknown permissions", () => {
    expect(() => parsePermissions(["secrets.read"])).toThrow(/Unknown permission "secrets.read"/);
  });
});

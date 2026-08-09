import { describe, it, expect } from "vitest";
import { isNewer } from "../src/lib/update-check.js";

describe("isNewer", () => {
  it("detects a newer patch/minor/major version", () => {
    expect(isNewer("0.1.7", "0.1.6")).toBe(true);
    expect(isNewer("0.2.0", "0.1.6")).toBe(true);
    expect(isNewer("1.0.0", "0.1.6")).toBe(true);
  });

  it("returns false for equal or older versions", () => {
    expect(isNewer("0.1.6", "0.1.6")).toBe(false);
    expect(isNewer("0.1.5", "0.1.6")).toBe(false);
    expect(isNewer("0.1.0", "0.2.0")).toBe(false);
  });

  it("ignores a leading 'v' prefix", () => {
    expect(isNewer("v0.1.7", "0.1.6")).toBe(true);
  });
});

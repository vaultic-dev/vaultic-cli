import { describe, it, expect } from "vitest";
import { expiresAtFrom, formatRemaining } from "../../src/commands/access.js";
import { parseDurationMinutes, formatDurationMinutes } from "../../src/shared/index.js";

describe("access request durations", () => {
  it("parses minutes, hours, days and combinations", () => {
    expect(parseDurationMinutes("90")).toBe(90);
    expect(parseDurationMinutes("4h")).toBe(240);
    expect(parseDurationMinutes("2d")).toBe(2880);
    expect(parseDurationMinutes("1h30m")).toBe(90);
    expect(parseDurationMinutes("1h 30m")).toBe(90);
  });
  it("rejects junk", () => {
    expect(() => parseDurationMinutes("soon")).toThrow(/Invalid duration/);
    expect(() => parseDurationMinutes("4x")).toThrow(/Invalid duration/);
    expect(() => parseDurationMinutes("0m")).toThrow(/Invalid duration/);
  });
  it("formats", () => {
    expect(formatDurationMinutes(90)).toBe("1h 30m");
    expect(formatDurationMinutes(2880)).toBe("2d");
  });
  it("turns --expires into an ISO time and shows what's left", () => {
    const now = new Date("2026-01-01T00:00:00.000Z");
    expect(expiresAtFrom("8h", now)).toBe("2026-01-01T08:00:00.000Z");
    expect(formatRemaining("2026-01-01T03:20:00.000Z", now)).toBe("in 3h 20m");
    expect(formatRemaining("2025-12-31T23:00:00.000Z", now)).toBe("expired");
  });
});

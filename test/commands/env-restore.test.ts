import { describe, it, expect, vi } from "vitest";
import { sinceToIso, printRestorePreview } from "../../src/commands/env.js";
import type { RestorePreview } from "../../src/shared/index.js";

describe("env history/restore helpers", () => {
  const now = new Date("2026-12-19T12:00:00.000Z");
  it("turns relative durations into a past ISO time and passes ISO through", () => {
    expect(sinceToIso("24h", now)).toBe("2026-12-18T12:00:00.000Z");
    expect(sinceToIso("7d", now)).toBe("2026-12-12T12:00:00.000Z");
    expect(sinceToIso("2026-12-01T14:02Z", now)).toBe("2026-12-01T14:02:00.000Z");
    expect(() => sinceToIso("2026-13-45T99:00Z", now)).toThrow(/Invalid time/);
  });

  it("counts the changes a restore would make", () => {
    const item = (key: string, extra: Partial<RestorePreview["changed"][number]> = {}) => ({
      environmentSlug: "dev",
      secretId: key,
      key,
      currentKey: key,
      currentVersion: 2,
      targetVersion: 1,
      valueChanged: true,
      metadataChanged: [],
      preRotation: false,
      trashed: false,
      ...extra,
    });
    const preview: RestorePreview = {
      target: { at: now.toISOString(), snapshotId: null, snapshotName: null },
      environments: ["dev"],
      added: [item("NEW")],
      removed: [item("GONE", { trashed: true })],
      changed: [item("A")],
      unchanged: [],
      renamed: [item("OLD", { currentKey: "RENAMED" })],
      unrecoverable: [],
      conflicts: [],
      warnings: [],
      approximateBefore: null,
      removeAddedKeys: false,
    };
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    expect(printRestorePreview(preview)).toBe(3);
    expect(printRestorePreview({ ...preview, removeAddedKeys: true })).toBe(4);
    log.mockRestore();
  });
});

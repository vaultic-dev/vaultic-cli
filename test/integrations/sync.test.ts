import { describe, it, expect } from "vitest";
import { planSync, planManagedSync } from "../../src/shared/index.js";

describe("planSync", () => {
  it("classifies keys as create (new) vs update (already present at the target)", () => {
    const plan = planSync(["A", "B"], ["A", "C", "D"]);
    expect(plan.toCreate.sort()).toEqual(["C", "D"]);
    expect(plan.toUpdate).toEqual(["A"]);
  });

  it("treats an empty target as all-create", () => {
    const plan = planSync([], ["A", "B"]);
    expect(plan.toCreate.sort()).toEqual(["A", "B"]);
    expect(plan.toUpdate).toEqual([]);
  });

  it("is a no-op when nothing is desired", () => {
    const plan = planSync(["A", "B"], []);
    expect(plan.toCreate).toEqual([]);
    expect(plan.toUpdate).toEqual([]);
  });
});

describe("planManagedSync", () => {
  it("classifies create/update like planSync, plus delete for managed keys no longer desired", () => {
    const plan = planManagedSync(["A", "B"], ["A", "C"]);
    expect(plan.toCreate).toEqual(["C"]);
    expect(plan.toUpdate).toEqual(["A"]);
    expect(plan.toDelete).toEqual(["B"]);
  });

  it("never marks an unmanaged existing key for deletion, since managedKeys is Vaultic-tagged-only", () => {
    // "B" isn't in managedKeys (e.g. it was created outside Vaultic), so it must never appear
    // anywhere in the plan — deleting it would destroy an entry Vaultic doesn't own.
    const plan = planManagedSync(["A"], ["A"]);
    expect(plan.toDelete).toEqual([]);
  });

  it("marks every managed key for deletion when nothing is desired", () => {
    const plan = planManagedSync(["A", "B"], []);
    expect(plan.toCreate).toEqual([]);
    expect(plan.toUpdate).toEqual([]);
    expect(plan.toDelete.sort()).toEqual(["A", "B"]);
  });
});

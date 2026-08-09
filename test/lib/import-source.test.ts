import { describe, it, expect, vi } from "vitest";
import { normalizeImportKey, pooledMap, withRetry } from "../../src/lib/import-source.js";

describe("normalizeImportKey", () => {
  it("upper-cases and collapses non-alphanumerics to underscores", () => {
    expect(normalizeImportKey("stripe.secret_key")).toBe("STRIPE_SECRET_KEY");
    expect(normalizeImportKey("db-url")).toBe("DB_URL");
    expect(normalizeImportKey("already_good")).toBe("ALREADY_GOOD");
  });

  it("prefixes a deterministic letter when the result wouldn't start with a letter", () => {
    expect(normalizeImportKey("1password-item")).toBe("K_1PASSWORD_ITEM");
    expect(normalizeImportKey("_leading")).toBe("K__LEADING");
  });

  it("is deterministic, so two calls with the same input always collide the same way", () => {
    expect(normalizeImportKey("db.url")).toBe(normalizeImportKey("db-url"));
  });
});

describe("pooledMap", () => {
  it("preserves result order regardless of completion order", async () => {
    const results = await pooledMap([30, 10, 20], 3, async (ms) => {
      await new Promise((r) => setTimeout(r, ms));
      return ms;
    });
    expect(results).toEqual([30, 10, 20]);
  });

  it("never runs more than `concurrency` callbacks at once", async () => {
    let inFlight = 0;
    let maxInFlight = 0;
    await pooledMap(Array.from({ length: 10 }, (_, i) => i), 2, async () => {
      inFlight++;
      maxInFlight = Math.max(maxInFlight, inFlight);
      await new Promise((r) => setTimeout(r, 5));
      inFlight--;
    });
    expect(maxInFlight).toBeLessThanOrEqual(2);
  });

  it("propagates a rejection from any item", async () => {
    await expect(
      pooledMap([1, 2, 3], 2, async (n) => {
        if (n === 2) throw new Error("boom");
        return n;
      })
    ).rejects.toThrow("boom");
  });
});

describe("withRetry", () => {
  it("retries a 429 and eventually succeeds", async () => {
    let attempts = 0;
    const result = await withRetry(
      async () => {
        attempts++;
        if (attempts < 3) throw Object.assign(new Error("throttled"), { status: 429 });
        return "ok";
      },
      { baseDelayMs: 1 }
    );
    expect(result).toBe("ok");
    expect(attempts).toBe(3);
  });

  it("does not retry a non-retryable error", async () => {
    const fn = vi.fn(async () => {
      throw Object.assign(new Error("bad request"), { status: 400 });
    });
    await expect(withRetry(fn, { baseDelayMs: 1 })).rejects.toThrow("bad request");
    expect(fn).toHaveBeenCalledTimes(1);
  });

  it("gives up after the configured number of retries", async () => {
    const fn = vi.fn(async () => {
      throw Object.assign(new Error("still throttled"), { status: 503 });
    });
    await expect(withRetry(fn, { retries: 2, baseDelayMs: 1 })).rejects.toThrow("still throttled");
    expect(fn).toHaveBeenCalledTimes(3);
  });
});

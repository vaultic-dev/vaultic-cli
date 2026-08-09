import type { ImportSourceKind } from "../shared/index.js";

/**
 * One node in a source's own hierarchy (e.g. a Doppler project/config pair, a Vault KV path, an
 * AWS Secrets Manager project/environment prefix). `secretCount` lets the CLI render the mapping
 * plan without pulling any values — see `fetch()` below. `ref` is an opaque, adapter-private
 * handle (e.g. the underlying resource names `fetch()` needs to re-list) that the CLI/plan layer
 * never inspects.
 */
export interface SourceNode {
  path: string[];
  secretCount: number;
  ref?: unknown;
}

/**
 * Mirrors `packages/cli/src/integrations/github.ts`'s client shape so every source reads alike
 * (spec: docs/features/migration-importers.md). `discover()` is deliberately separate from
 * `fetch()`: it lets the CLI render the full mapping and get confirmation before pulling a
 * single plaintext value across the wire. `defaultMap()` is this implementation's extension
 * beyond the doc's minimal sketch — it's what encodes each source's "native hierarchy ->
 * Vaultic mapping" table entry, kept on the adapter (not a central switch) since only the
 * adapter knows its own hierarchy shape.
 */
export interface ImportSource {
  kind: ImportSourceKind;
  /** Verify ambient credentials and return a human-readable identity for the confirm prompt. */
  authenticate(): Promise<{ identity: string }>;
  /** Enumerate the source's own hierarchy without fetching values. */
  discover(): Promise<SourceNode[]>;
  /** Fetch values for one node. */
  fetch(node: SourceNode): Promise<Record<string, string>>;
  /** Default project/environment mapping for a discovered node — always overridable via
   *  `--map`, `--project`/`--env`, or interactive re-assignment (never a hard rule). */
  defaultMap(node: SourceNode): { project: string; environment: string };
  /** Populated by adapters that skip some discovered items outright (e.g. 1Password item types
   *  other than Password/API Credential) — printed in the plan rather than silently dropped. */
  skipped?: Array<{ path: string[]; reason: string }>;
}

export class ImportSourceAuthError extends Error {}

/** Normalizes a source key into a valid Vaultic key: upper-case, every character outside
 *  `[A-Z0-9_]` collapsed to `_`, and — since `SECRET_KEY_REGEX` requires the first character to
 *  be a letter, which a plain `_`-prefix can't satisfy — a `K_` prefix added when the result
 *  would otherwise start with a digit or underscore. Deterministic and one-way, per
 *  docs/features/migration-importers.md's "Key normalisation" section; every transformation this
 *  produces is listed in the plan output, never applied silently. */
export function normalizeImportKey(rawKey: string): string {
  const upper = rawKey.toUpperCase().replace(/[^A-Z0-9_]/g, "_");
  return /^[A-Z]/.test(upper) ? upper : `K_${upper}`;
}

export interface RetryOptions {
  retries?: number;
  baseDelayMs?: number;
}

function isRetryableError(err: unknown): boolean {
  const e = err as { status?: number; $metadata?: { httpStatusCode?: number }; name?: string; message?: string };
  const status = e?.status ?? e?.$metadata?.httpStatusCode;
  if (status !== undefined && [429, 500, 502, 503, 504].includes(status)) return true;
  return /throttl|rate.?limit|too many requests|econnreset|etimedout/i.test(
    `${e?.name ?? ""} ${e?.message ?? ""}`
  );
}

/** Retries transient failures (429/5xx/throttling) with exponential backoff. Every source hits
 *  rate limits on a big import — this is shared here rather than duplicated per-adapter, per
 *  docs/features/migration-importers.md's "Rate limits" open question. */
export async function withRetry<T>(fn: () => Promise<T>, opts: RetryOptions = {}): Promise<T> {
  const retries = opts.retries ?? 4;
  const baseDelayMs = opts.baseDelayMs ?? 300;
  let lastErr: unknown;
  for (let attempt = 0; attempt <= retries; attempt++) {
    try {
      return await fn();
    } catch (err) {
      lastErr = err;
      if (attempt === retries || !isRetryableError(err)) throw err;
      const delay = baseDelayMs * 2 ** attempt + Math.random() * baseDelayMs;
      await new Promise((resolve) => setTimeout(resolve, delay));
    }
  }
  throw lastErr;
}

/** Bounded-concurrency map, order-preserving. Every source rate-limits aggressively at a few
 *  hundred requests (Doppler and AWS especially) — this is the shared harness `--concurrency`
 *  feeds into, per docs/features/migration-importers.md. */
export async function pooledMap<T, R>(
  items: T[],
  concurrency: number,
  fn: (item: T, index: number) => Promise<R>
): Promise<R[]> {
  const results: R[] = new Array(items.length);
  let next = 0;
  const workers = Array.from({ length: Math.max(1, Math.min(concurrency, items.length)) }, async () => {
    for (;;) {
      const i = next++;
      if (i >= items.length) return;
      results[i] = await fn(items[i], i);
    }
  });
  await Promise.all(workers);
  return results;
}

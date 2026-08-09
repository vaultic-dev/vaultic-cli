import { describe, it, expect, vi, afterEach } from "vitest";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { ApiClient } from "../../src/lib/api.js";
import type { ImportSource, SourceNode } from "../../src/lib/import-source.js";
import { applyMapping, buildPlan } from "../../src/commands/import-source.js";

/** A fake ImportSource whose fetch() serves pre-baked per-node values, for exercising the
 *  plan-building/normalization/collision logic without any real adapter or network call. */
function fakeSource(opts: {
  nodes: SourceNode[];
  values: Record<string, Record<string, string>>; // keyed by node.path.join("/")
  defaultMap?: (node: SourceNode) => { project: string; environment: string };
}): ImportSource {
  return {
    kind: "doppler",
    authenticate: async () => ({ identity: "test" }),
    discover: async () => opts.nodes,
    fetch: async (node) => opts.values[node.path.join("/")] ?? {},
    defaultMap: opts.defaultMap ?? ((node) => ({ project: node.path[0], environment: node.path[1] })),
  };
}

function fakeApi(existing: Record<string, Record<string, string>>): ApiClient {
  return {
    get: vi.fn(async (path: string) => {
      if (path.endsWith("/projects")) {
        // Every destination project referenced in `existing` is treated as already existing.
        return Object.keys(existing).map((key) => ({ slug: key.split("/")[0] }));
      }
      const match = path.match(/projects\/([^/]+)\/environments$/);
      if (match) {
        const project = match[1];
        const envs = Object.keys(existing)
          .filter((k) => k.startsWith(`${project}/`))
          .map((k) => k.split("/")[1]);
        return envs.map((slug) => ({ slug }));
      }
      const exportMatch = path.match(/projects\/([^/]+)\/environments\/([^/]+)\/export$/);
      if (exportMatch) {
        const [, project, env] = exportMatch;
        return existing[`${project}/${env}`] ?? {};
      }
      throw new Error(`unexpected GET ${path}`);
    }),
    post: vi.fn(async () => ({ created: [], updated: [], skipped: [] })),
  } as unknown as ApiClient;
}

describe("applyMapping", () => {
  it("uses the adapter's defaultMap when no override applies", () => {
    const nodes: SourceNode[] = [{ path: ["backend-api", "prd"], secretCount: 1 }];
    const source = fakeSource({ nodes, values: {} });
    const mapped = applyMapping(source, nodes, {});
    expect(mapped).toEqual([{ node: nodes[0], project: "backend-api", environment: "prd" }]);
  });

  it("--project and --env force every node into one destination", () => {
    const nodes: SourceNode[] = [
      { path: ["a", "prd"], secretCount: 1 },
      { path: ["b", "stg"], secretCount: 1 },
    ];
    const source = fakeSource({ nodes, values: {} });
    const mapped = applyMapping(source, nodes, { project: "forced", env: "forced-env" });
    expect(mapped.every((m) => m.project === "forced" && m.environment === "forced-env")).toBe(true);
  });

  describe("--map file overrides", () => {
    let dir: string;
    afterEach(() => {
      if (dir) rmSync(dir, { recursive: true, force: true });
    });

    it("a null entry excludes that node entirely, non-null entries override the default mapping", () => {
      dir = mkdtempSync(path.join(tmpdir(), "vaultic-import-map-"));
      const mapFile = path.join(dir, "map.json");
      writeFileSync(
        mapFile,
        JSON.stringify({
          "a/prd": { project: "renamed", environment: "prod" },
          "a/stg": null,
        })
      );
      const nodes: SourceNode[] = [
        { path: ["a", "prd"], secretCount: 1 },
        { path: ["a", "stg"], secretCount: 1 },
      ];
      const source = fakeSource({ nodes, values: {} });
      const mapped = applyMapping(source, nodes, { map: mapFile });
      expect(mapped).toEqual([{ node: nodes[0], project: "renamed", environment: "prod" }]);
    });
  });
});

describe("buildPlan", () => {
  it("classifies brand-new keys as toCreate against an environment that doesn't exist yet", async () => {
    const nodes: SourceNode[] = [{ path: ["backend-api", "prd"], secretCount: 2 }];
    const source = fakeSource({
      nodes,
      values: { "backend-api/prd": { DATABASE_URL: "postgres://x", STRIPE_KEY: "sk_live" } },
    });
    const api = fakeApi({});
    const mapped = applyMapping(source, nodes, {});
    const [plan] = await buildPlan(api, "acme", source, mapped, {});
    expect(plan.projectExists).toBe(false);
    expect(plan.environmentExists).toBe(false);
    expect(plan.toCreate).toEqual({ DATABASE_URL: "postgres://x", STRIPE_KEY: "sk_live" });
    expect(plan.toUpdate).toEqual({});
  });

  it("reports unchanged values as no-ops and never re-sends them (idempotent re-run)", async () => {
    const nodes: SourceNode[] = [{ path: ["backend-api", "prd"], secretCount: 1 }];
    const source = fakeSource({ nodes, values: { "backend-api/prd": { DATABASE_URL: "postgres://x" } } });
    const api = fakeApi({ "backend-api/prd": { DATABASE_URL: "postgres://x" } });
    const mapped = applyMapping(source, nodes, {});
    const [plan] = await buildPlan(api, "acme", source, mapped, {});
    expect(plan.unchanged).toBe(1);
    expect(plan.toCreate).toEqual({});
    expect(plan.toUpdate).toEqual({});
  });

  it("skips a differing existing key unless --overwrite is set", async () => {
    const nodes: SourceNode[] = [{ path: ["backend-api", "prd"], secretCount: 1 }];
    const source = fakeSource({ nodes, values: { "backend-api/prd": { DATABASE_URL: "postgres://new" } } });
    const api = fakeApi({ "backend-api/prd": { DATABASE_URL: "postgres://old" } });
    const mapped = applyMapping(source, nodes, {});

    const withoutOverwrite = await buildPlan(api, "acme", source, mapped, {});
    expect(withoutOverwrite[0].skippedExisting).toEqual(["DATABASE_URL"]);
    expect(withoutOverwrite[0].toUpdate).toEqual({});

    const withOverwrite = await buildPlan(api, "acme", source, mapped, { overwrite: true });
    expect(withOverwrite[0].toUpdate).toEqual({ DATABASE_URL: "postgres://new" });
    expect(withOverwrite[0].skippedExisting).toEqual([]);
  });

  it("flags a post-normalization key collision as a hard error and writes nothing for that destination", async () => {
    const nodes: SourceNode[] = [{ path: ["backend-api", "prd"], secretCount: 2 }];
    const source = fakeSource({
      nodes,
      values: { "backend-api/prd": { "db.url": "a", "db-url": "b" } },
    });
    const api = fakeApi({});
    const mapped = applyMapping(source, nodes, {});
    const [plan] = await buildPlan(api, "acme", source, mapped, {});
    expect(plan.collisions).toEqual(["DB_URL <- db.url, db-url"]);
    expect(plan.toCreate).toEqual({});
    expect(plan.toUpdate).toEqual({});
  });

  it("applies --prefix and --strip-prefix, and lists every rename", async () => {
    const nodes: SourceNode[] = [{ path: ["backend-api", "prd"], secretCount: 1 }];
    const source = fakeSource({ nodes, values: { "backend-api/prd": { "APP_DATABASE_URL": "x" } } });
    const api = fakeApi({});
    const mapped = applyMapping(source, nodes, {});
    const [plan] = await buildPlan(api, "acme", source, mapped, { stripPrefix: "APP_", prefix: "PROD_" });
    expect(plan.toCreate).toEqual({ PROD_DATABASE_URL: "x" });
    expect(plan.renames).toEqual([{ from: "APP_DATABASE_URL", to: "PROD_DATABASE_URL" }]);
  });

  it("merges multiple source nodes mapped to the same destination, still catching cross-node collisions", async () => {
    const nodes: SourceNode[] = [
      { path: ["a", "prd"], secretCount: 1 },
      { path: ["b", "prd"], secretCount: 1 },
    ];
    const source = fakeSource({
      nodes,
      values: { "a/prd": { FOO: "1" }, "b/prd": { foo: "2" } },
      defaultMap: () => ({ project: "merged", environment: "production" }),
    });
    const api = fakeApi({});
    const mapped = applyMapping(source, nodes, {});
    const [plan] = await buildPlan(api, "acme", source, mapped, {});
    expect(plan.collisions).toEqual(["FOO <- FOO, foo"]);
  });
});

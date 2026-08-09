import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { EnvFilesSource } from "../../../src/integrations/import-sources/env-files.js";

describe("EnvFilesSource", () => {
  let dir: string;

  beforeAll(() => {
    dir = mkdtempSync(path.join(tmpdir(), "vaultic-env-files-"));
    writeFileSync(path.join(dir, ".env"), "FOO=bar\n");
    writeFileSync(path.join(dir, ".env.production"), "DATABASE_URL=postgres://prod\nSTRIPE_KEY=sk_live\n");
    writeFileSync(path.join(dir, ".env.staging.local"), "DATABASE_URL=postgres://stg\n");
    writeFileSync(path.join(dir, "README.md"), "not an env file");
  });

  afterAll(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it("discovers one node per recognized .env.* file, mapping suffix -> environment", async () => {
    const source = new EnvFilesSource({ dir, project: "backend-api" });
    const nodes = await source.discover();
    const byEnv = Object.fromEntries(nodes.map((n) => [n.path[0], n.secretCount]));
    expect(byEnv).toEqual({ development: 1, production: 2, staging: 1 });
  });

  it("maps every node into the configured project, .env -> development", async () => {
    const source = new EnvFilesSource({ dir, project: "backend-api" });
    const nodes = await source.discover();
    const dev = nodes.find((n) => n.path[0] === "development")!;
    expect(source.defaultMap(dev)).toEqual({ project: "backend-api", environment: "development" });
  });

  it("fetch() reads the file's key/value pairs", async () => {
    const source = new EnvFilesSource({ dir, project: "backend-api" });
    const nodes = await source.discover();
    const prod = nodes.find((n) => n.path[0] === "production")!;
    expect(await source.fetch(prod)).toEqual({ DATABASE_URL: "postgres://prod", STRIPE_KEY: "sk_live" });
  });
});

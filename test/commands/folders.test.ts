import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { envDiffCommand } from "../../src/commands/env.js";
import { foldersDeleteCommand, parseImportSource } from "../../src/commands/folders.js";
import { secretsGetCommand, secretsListCommand, secretsRenameCommand, secretsSetCommand } from "../../src/commands/secrets.js";
import { shareCommand } from "../../src/commands/share.js";
import { tokensCreateCommand } from "../../src/commands/tokens.js";
import { ApiClient } from "../../src/lib/api.js";
import { folderSelection, parseFolder, query, secretRef } from "../../src/lib/context.js";
import { cacheId } from "../../src/lib/offline-cache.js";

const cfg = { version: 1, workspace: "w", project: "p", default_environment: "dev" } as const;
const ENV = "/workspaces/w/projects/p/environments/dev";

describe("folder paths", () => {
  it("has one spelling per folder", () => {
    expect(parseFolder("/DB")).toBe("/db");
    for (const bad of ["db", "/db/", "/a//b", "/../x", ""]) expect(() => parseFolder(bad)).toThrow(/Invalid folder/);
  });

  it("leaves root requests exactly as they were", () => {
    expect(secretRef(cfg, "dev", "HOST").url("/reveal")).toBe(`${ENV}/secrets/HOST/reveal`);
    expect(query({ ...folderSelection(cfg, {}) })).toBe("");
  });

  it("takes the folder from --path, the full name, or .vaultic.yaml", () => {
    expect(secretRef(cfg, "dev", "HOST", "/db").url()).toBe(`${ENV}/secrets/HOST?path=%2Fdb`);
    expect(secretRef(cfg, "dev", "/db/HOST")).toMatchObject({ key: "HOST", path: "/db", name: "/db/HOST" });
    const inApi = { ...cfg, path: "/api" };
    expect(secretRef(inApi, "dev", "HOST").name).toBe("/api/HOST");
    expect(secretRef(inApi, "dev", "HOST", "/").name).toBe("HOST");
    expect(secretRef(inApi, "dev", "/HOST").name).toBe("HOST");
    expect(() => secretRef(cfg, "dev", "/db/HOST", "/api")).toThrow(/not both/);
  });

  it("parses import sources", () => {
    expect(parseImportSource("staging:/db")).toEqual({ sourceEnvironmentSlug: "staging", sourcePath: "/db" });
    expect(parseImportSource("staging")).toEqual({ sourceEnvironmentSlug: "staging", sourcePath: "/" });
  });

  it("keeps offline copies of different folders apart, and the ids saved before folders", () => {
    const scope = { profile: "d", serverUrl: "s", workspace: "w", project: "p", environment: "e" };
    // sha256 of ["d","s","w","p","e","me"], computed independently of cacheId
    expect(cacheId(scope, "me")).toBe("8ca0850595a7aafb08e69daa41046b1085ea11e51bda43359b16796df1780f9a");
    expect(cacheId({ ...scope, folder: "path=%2Fdb" }, "me")).not.toBe(cacheId(scope, "me"));
  });
});

describe("folder requests", () => {
  let dir: string;
  let calls: { method: string; url: string; body: unknown }[];
  let reply: unknown;
  let printed: string[];

  beforeEach(() => {
    dir = mkdtempSync(path.join(tmpdir(), "vaultic-folders-"));
    writeFileSync(path.join(dir, ".vaultic.yaml"), "version: 1\nworkspace: w\nproject: p\ndefault_environment: dev\n");
    vi.spyOn(process, "cwd").mockReturnValue(dir);
    calls = [];
    printed = [];
    vi.spyOn(console, "log").mockImplementation((line: string) => void printed.push(line));
    vi.stubGlobal("fetch", async (url: string, init: { method: string; body?: string }) => {
      calls.push({
        method: init.method,
        url: url.slice(new ApiClient().getServerUrl().length),
        body: init.body && JSON.parse(init.body),
      });
      return new Response(JSON.stringify(reply), { status: 200 });
    });
  });
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    rmSync(dir, { recursive: true, force: true });
  });

  it("lists with full names", async () => {
    reply = [{ key: "A", maskedValue: "**" }, { key: "HOST", folderPath: "/db", maskedValue: "**" }];
    await secretsListCommand({ recursive: true });
    expect(calls[0].url).toBe(`${ENV}/secrets?recursive=true`);
    expect(printed).toEqual(["A=**", "/db/HOST=**"]);
  });

  it("reveals each listed secret in its own folder", async () => {
    writeFileSync(path.join(dir, ".vaultic.yaml"), "version: 1\nworkspace: w\nproject: p\ndefault_environment: dev\npath: /api\n");
    reply = [{ key: "A", folderPath: "/" }];
    await secretsListCommand({ path: "/", reveal: true });
    expect(calls[1].url).toBe(`${ENV}/secrets/A/reveal`);
  });

  it("gets, sets and moves", async () => {
    reply = { key: "HOST", value: "x", version: 1 };
    await secretsGetCommand("HOST", { path: "/db", reveal: true, previous: true });
    await secretsSetCommand("/db/HOST", "x", {});
    await secretsRenameCommand("HOST", undefined, { path: "/db", newPath: "/api" });
    expect(calls).toEqual([
      { method: "POST", url: `${ENV}/secrets/HOST/reveal?previous=true&path=%2Fdb`, body: {} },
      { method: "POST", url: `${ENV}/secrets?path=%2Fdb`, body: { key: "HOST", value: "x" } },
      { method: "POST", url: `${ENV}/secrets/HOST/rename?path=%2Fdb`, body: { newPath: "/api" } },
    ]);
    expect(printed.at(-1)).toBe("Renamed /db/HOST -> /api/HOST in dev");
  });

  it("tells a diff of the root folder from one of every folder", async () => {
    reply = { added: [], removed: [], changed: [], unchanged: [] };
    await envDiffCommand("a", "b", {});
    await envDiffCommand("a", "b", { path: "/" });
    expect(calls.map((c) => c.url)).toEqual([
      "/workspaces/w/projects/p/diff?from=a&to=b",
      "/workspaces/w/projects/p/diff?from=a&to=b&path=%2F",
    ]);
  });

  it("deletes a folder, shares by name, and refuses a folder scope without an environment", async () => {
    reply = { path: "/db", deletedSecrets: 1, token: "t", keys: ["/db/HOST"], expiresAt: null, maxViews: null };
    await foldersDeleteCommand("/db", { yes: true });
    expect(calls[0]).toMatchObject({ method: "DELETE", url: `${ENV}/folders?path=%2Fdb` });
    await shareCommand(["HOST"], { path: "/db" });
    expect(calls[1].body).toMatchObject({ keys: ["/db/HOST"] });
    await expect(tokensCreateCommand("t", { path: "/db" })).rejects.toThrow(/--path needs --env/);
  });
});

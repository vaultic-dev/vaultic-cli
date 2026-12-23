import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { parseDotenv } from "../../src/lib/formats.js";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const cli = [`--import`, path.join(root, "node_modules/tsx/dist/loader.mjs"), path.join(root, "src/index.ts")];
const NODE = process.execPath;

/** Prints what an ordinary process sees when it reads a file. */
const READ = (file: string) => `process.stdout.write(require("fs").readFileSync(${JSON.stringify(file)}, "utf8"))`;

const fuseAvailable = (() => {
  if (process.platform !== "linux" || !existsSync("/dev/fuse")) return false;
  return spawnSync("fusermount3", ["--version"]).status === 0 && existsSync(path.join(root, "node_modules/koffi"));
})();

describe.skipIf(process.platform === "win32")("mounts", () => {
  let server: Server;
  let url: string;
  let values: Record<string, string>;
  let requests: Array<{ client: string | undefined; status: number }>;
  let dir: string;
  let home: string;
  const children: ChildProcess[] = [];

  beforeAll(async () => {
    server = createServer((req, res) => {
      const body = JSON.stringify(values);
      const etag = `"${createHash("sha256").update(body).digest("hex")}"`;
      const status = req.headers["if-none-match"] === etag ? 304 : 200;
      requests.push({ client: req.headers["x-vaultic-client"] as string | undefined, status });
      res.writeHead(status, { etag, "content-type": "application/json" });
      res.end(status === 304 ? undefined : body);
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  afterAll(() => server.close());

  beforeEach(() => {
    values = { API_KEY: "s3cret-value", MULTI: 'line1\nline2 "quoted"' };
    requests = [];
    dir = realpathSync(mkdtempSync(path.join(tmpdir(), "vaultic-mount-")));
    home = path.join(dir, "home");
    mkdirSync(home);
    // Keeps the CLI's update check off the network.
    mkdirSync(path.join(home, ".vaultic"));
    writeFileSync(path.join(home, ".vaultic/update-check.json"), JSON.stringify({ lastCheckedAt: Date.now(), latestVersion: "0.0.0" }));
    writeFileSync(path.join(dir, ".vaultic.yaml"), "version: 1\nworkspace: w\nproject: p\n");
  });
  afterEach(async () => {
    await Promise.all(
      children.splice(0).map((child) => {
        if (child.exitCode !== null || child.signalCode !== null) return;
        child.kill("SIGKILL");
        return new Promise((resolve) => child.once("exit", resolve));
      })
    );
    if (existsSync(path.join(dir, ".vaultic"))) spawnCli(["mount", "--unmount"]);
    rmSync(dir, { recursive: true, force: true });
  });

  const env = () => ({ ...process.env, HOME: home, VAULTIC_API_URL: url, VAULTIC_WORKLOAD_PROVIDER: undefined });
  // Not spawnSync for anything that fetches: the server runs in this process.
  const spawnCli = (args: string[]) => spawnSync(NODE, [...cli, ...args], { cwd: dir, env: env(), encoding: "utf8" });

  function start(args: string[]) {
    const child = spawn(NODE, [...cli, ...args], { cwd: dir, env: env(), stdio: ["ignore", "pipe", "pipe"] });
    children.push(child);
    const out = { stdout: "", stderr: "" };
    child.stdout!.on("data", (d) => (out.stdout += d));
    child.stderr!.on("data", (d) => (out.stderr += d));
    const exit = new Promise<{ code: number | null; signal: string | null; stdout: string; stderr: string }>((resolve) =>
      child.on("close", (code, signal) => resolve({ code, signal, ...out }))
    );
    return { child, out, exit };
  }

  async function read(file: string): Promise<string> {
    const child = spawn(NODE, ["-e", READ(file)], { cwd: dir, stdio: ["ignore", "pipe", "inherit"] });
    children.push(child);
    let text = "";
    child.stdout!.on("data", (d) => (text += d));
    await new Promise((resolve) => child.on("close", resolve));
    return text;
  }

  async function until(check: () => boolean, what: string): Promise<void> {
    const deadline = Date.now() + 10_000;
    while (!check()) {
      if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
  }

  const present = (file: string) => lstatSync(path.join(dir, file), { throwIfNoEntry: false }) !== undefined;
  const leftovers = () => (existsSync(path.join(dir, ".vaultic")) ? readdirSync(path.join(dir, ".vaultic")) : []).filter((f) => !["mnt", ".gitignore"].includes(f));

  for (const backend of ["pipe", ...(fuseAvailable ? ["fuse"] : [])]) {
    describe(backend, () => {
      const viaRun = ["--mount-backend", backend];
      const viaMount = ["--backend", backend];

      it("serves the wrapped command, passes its exit code on and cleans up", async () => {
        const script = `${READ(".env")}; process.stdout.write("|" + process.env.API_KEY); process.exit(7)`;
        const res = await start(["run", "--mount", ".env", ...viaRun, "--", NODE, "-e", script]).exit;
        expect(res.stderr).not.toContain("Error");
        expect(res.code).toBe(7);
        const [file, envVar] = res.stdout.split("|");
        expect(parseDotenv(file)).toEqual(values);
        expect(envVar).toBe("s3cret-value");
        expect(present(".env")).toBe(false);
        expect(leftovers()).toEqual([]);
        expect(requests).toEqual([{ client: "mount", status: 200 }]);
      });

      it("--mount-only leaves the environment alone; formats follow the extension; --mount repeats", async () => {
        const script = `${READ("a.json")}; process.stdout.write("|" + process.env.API_KEY + "|"); ${READ(".env")}`;
        const res = await start(["run", "--mount", "a.json", "--mount", ".env", "--mount-only", ...viaRun, "--", NODE, "-e", script]).exit;
        const [json, envVar, dotenv] = res.stdout.split("|");
        expect(JSON.parse(json)).toEqual(values);
        expect(envVar).toBe("undefined");
        expect(parseDotenv(dotenv)).toEqual(values);
      });

      it("gives back-to-back readers one full copy each, beyond the pipe buffer", async () => {
        values.BIG = "x".repeat(300_000);
        const script = `const fs = require("fs"); const n = new Set(); for (let i = 0; i < 100; i++) n.add(fs.readFileSync(".env", "utf8").length); console.log([...n].join())`;
        const res = await start(["run", "--mount", ".env", "--mount-only", ...viaRun, "--", NODE, "-e", script]).exit;
        expect(res.stdout.trim()).toMatch(/^3\d{5}$/);
      });

      it("disappears after --max-reads", async () => {
        const m = start(["mount", ".env", "--max-reads", "2", ...viaMount]);
        await until(() => m.out.stdout.includes("serving"), "mount");
        expect(await read(".env")).toContain("s3cret-value");
        expect(await read(".env")).toContain("s3cret-value");
        expect((await m.exit).code).toBe(0);
        expect(present(".env")).toBe(false);
        expect(leftovers()).toEqual([]);
      });

      it("--watch updates the content; unchanged polls are conditional", async () => {
        const m = start(["mount", ".env", "--watch", "--poll-interval", "500", ...viaMount]);
        await until(() => m.out.stdout.includes("serving"), "mount");
        await read(".env");
        await until(() => requests.length >= 3, "polls");
        expect(requests.slice(1).every((r) => r.status === 304)).toBe(true);
        values = { API_KEY: "rotated" };
        await until(() => m.out.stdout.includes("secrets changed"), "update");
        expect(parseDotenv(await read(".env"))).toEqual({ API_KEY: "rotated" });
      });

      it("--status and --unmount work from another process", async () => {
        const m = start(["mount", ".env", ...viaMount]);
        await until(() => m.out.stdout.includes("serving"), "mount");
        const status = spawnCli(["mount", "--status"]);
        expect(status.stdout).toContain(`.env  development  dotenv  ${backend}  pid ${m.child.pid}`);
        expect(status.stdout + status.stderr).not.toContain("s3cret");

        const second = await start(["mount", ".env", ...viaMount]).exit;
        expect(second.code).toBe(1);
        expect(second.stderr).toContain("already mounted");
        expect((await start(["export"]).exit).stderr).toContain("is a vaultic mount");

        const un = spawnCli(["mount", "--unmount", ".env"]);
        expect(un.stderr).toBe("");
        expect(un.status).toBe(0);
        expect((await m.exit).code).toBe(0);
        expect(present(".env")).toBe(false);
      });

      it("recovers from a killed CLI", async () => {
        const m = start(["mount", ".env", ...viaMount]);
        await until(() => m.out.stdout.includes("serving"), "mount");
        m.child.kill("SIGKILL");
        await m.exit;
        expect(present(".env")).toBe(true);
        expect(spawnCli(["mount", "--status"]).stdout).toContain("stale");
        const res = await start(["run", "--mount", ".env", ...viaRun, "--", NODE, "-e", READ(".env")]).exit;
        expect(res.stdout).toContain("s3cret-value");
        expect(present(".env")).toBe(false);
        expect(leftovers()).toEqual([]);
      });

      for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const) {
        it(`cleans up on ${signal}`, async () => {
          const m = start(["mount", ".env", ...viaMount]);
          await until(() => m.out.stdout.includes("serving"), "mount");
          m.child.kill(signal);
          expect((await m.exit).code).toBe(0);
          const r = start(["run", "--mount", ".env", ...viaRun, "--", NODE, "-e", "console.log('up'); setInterval(() => {}, 1000)"]);
          await until(() => r.out.stdout.includes("up"), "child");
          r.child.kill(signal);
          expect((await r.exit).signal).toBe(signal);
          expect(present(".env")).toBe(false);
          expect(leftovers()).toEqual([]);
        });
      }

      it("--ttl unmounts", async () => {
        const m = start(["mount", ".env", "--ttl", "1s", ...viaMount]);
        const res = await m.exit;
        expect(res.code).toBe(0);
        expect(res.stdout).toContain("--ttl 1s is over");
        expect(present(".env")).toBe(false);
      });

      it("never writes the secrets to disk", async () => {
        const m = start(["mount", ".env", ...viaMount]);
        await until(() => m.out.stdout.includes("serving"), "mount");
        await read(".env");
        const grep = spawnSync("find", [dir, "-xdev", "-type", "f", "-exec", "grep", "-l", "s3cret-value", "{}", "+"], { encoding: "utf8" });
        expect(grep.stdout).toBe("");
      });
    });
  }

  it("keeps the pipe private and its mtime stable across reads", async () => {
    const m = start(["mount", ".env"]);
    await until(() => m.out.stdout.includes("serving"), "mount");
    const before = statSync(path.join(dir, ".env"));
    expect(before.isFIFO()).toBe(true);
    expect(before.mode & 0o777).toBe(0o600);
    await read(".env");
    await read(".env");
    const after = statSync(path.join(dir, ".env"));
    expect(after.mtimeMs).toBe(before.mtimeMs);
    expect(after.atimeMs).toBeGreaterThan(after.mtimeMs);
  });

  it("stops, and leaves the file alone, when something replaces the mount", async () => {
    const m = start(["mount", ".env"]);
    await until(() => m.out.stdout.includes("serving"), "mount");
    rmSync(path.join(dir, ".env"));
    writeFileSync(path.join(dir, ".env"), "MINE=1\n");
    const res = await m.exit;
    expect(res.code).toBe(1);
    expect(res.stderr).toContain("removed or replaced");
    expect(readFileSync(path.join(dir, ".env"), "utf8")).toBe("MINE=1\n");
  });

  it("refuses a plaintext file, and --replace won't drop unknown keys", async () => {
    writeFileSync(path.join(dir, ".env"), "API_KEY=old\nLOCAL_ONLY=1\n");
    const refused = await start(["run", "--mount", ".env", "--", "true"]).exit;
    expect(refused.code).toBe(1);
    expect(refused.stderr).toContain("already exists as a plaintext file");
    const kept = await start(["run", "--mount", ".env", "--replace", "--", "true"]).exit;
    expect(kept.code).toBe(1);
    expect(kept.stderr).toContain("LOCAL_ONLY");
    expect(present(".env")).toBe(true);

    writeFileSync(path.join(dir, ".env"), "API_KEY=old\n");
    const replaced = await start(["run", "--mount", ".env", "--replace", "--", NODE, "-e", READ(".env")]).exit;
    expect(replaced.code).toBe(0);
    expect(replaced.stdout).toContain("s3cret-value");
    expect(replaced.stderr).toContain("rotating");
  });

  it("restarts the command on change only with --restart-on-change", async () => {
    const script = "console.log('start ' + process.env.API_KEY); setInterval(() => {}, 1000)";
    const watch = ["run", "--mount", "--watch", "--poll-interval", "500"];
    const quiet = start([...watch, "--", NODE, "-e", script]);
    const restarting = start(["run", "--mount", "other.env", "--watch", "--poll-interval", "500", "--restart-on-change", "--", NODE, "-e", script]);
    await until(() => [quiet, restarting].every((p) => p.out.stdout.includes("start s3cret-value")), "children");
    values = { API_KEY: "rotated" };
    await until(() => restarting.out.stdout.includes("start rotated"), "restart");
    await until(() => quiet.out.stdout.includes("updated"), "update");
    expect(quiet.out.stdout).not.toContain("start rotated");
  });

  it("reads defaults from .vaultic.yaml and filters like export", async () => {
    writeFileSync(
      path.join(dir, ".vaultic.yaml"),
      "version: 1\nworkspace: w\nproject: p\nexport:\n  exclude: [MULTI]\nmount:\n  path: conf/app.env\n  format: json\n  max_reads: 1\n"
    );
    mkdirSync(path.join(dir, "conf"));
    const m = start(["mount"]);
    await until(() => m.out.stdout.includes("serving"), "mount");
    expect(JSON.parse(await read("conf/app.env"))).toEqual({ API_KEY: "s3cret-value" });
    expect((await m.exit).code).toBe(0);
  });

  it("labels run and export requests", async () => {
    await start(["run", "--", "true"]).exit;
    await start(["export", "--path", "out.env"]).exit;
    await start(["export", "--path", "out.env", "--check"]).exit;
    expect(requests.map((r) => r.client)).toEqual(["run", "export", "status"]);
  });
});

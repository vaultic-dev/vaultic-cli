import { spawn } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const cli = ["--import", path.join(root, "node_modules/tsx/dist/loader.mjs"), path.join(root, "src/index.ts")];
const NODE = process.execPath;
const PRINT = ["--", NODE, "-e", "process.stdout.write(String(process.env.API_KEY))"];

/** Stands in for libsecret's tool, keeping keys as files. Never touches the real keychain. */
const FAKE_SECRET_TOOL = `#!/bin/sh
[ -e "$FAKE_KEYRING" ] || { echo "Cannot autolaunch D-Bus" >&2; exit 1; }
op=$1
for account; do :; done
case $op in
  store) cat > "$FAKE_KEYRING/$account" ;;
  lookup) [ -e "$FAKE_KEYRING/$account" ] || exit 1; cat "$FAKE_KEYRING/$account" ;;
  clear) rm -f "$FAKE_KEYRING/$account" ;;
esac
`;

describe.skipIf(process.platform !== "linux")("offline cache", () => {
  let server: Server;
  let up: string;
  const DOWN = "down";
  let respond: { status: number; body?: string; maxAge?: number; plaintextDenied?: boolean };
  let value: string;
  let requests: number;
  let dir: string;
  let home: string;
  let keyring: string;

  beforeAll(async () => {
    server = createServer((req, res) => {
      if (!req.url!.endsWith("/export")) return void res.writeHead(404).end("{}");
      requests++;
      if (respond.status === 0) return void req.socket.destroy();
      const headers: Record<string, string> = {};
      if (respond.maxAge) headers["x-vaultic-offline-max-age"] = String(respond.maxAge);
      if (respond.plaintextDenied) headers["x-vaultic-offline-plaintext"] = "deny";
      const etag = `"${value}"`;
      const unchanged = respond.status === 200 && req.headers["if-none-match"] === etag;
      res.writeHead(unchanged ? 304 : respond.status, { ...headers, etag });
      res.end(unchanged ? undefined : (respond.body ?? JSON.stringify(respond.status === 200 ? { API_KEY: value } : { error: "nope" })));
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    up = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  afterAll(() => server.close());

  beforeEach(() => {
    respond = { status: 200, maxAge: 3600 };
    value = "s3cret-value";
    requests = 0;
    dir = mkdtempSync(path.join(tmpdir(), "vaultic-offline-"));
    home = path.join(dir, "home");
    keyring = path.join(dir, "keyring");
    mkdirSync(path.join(home, ".vaultic"), { recursive: true });
    mkdirSync(keyring);
    mkdirSync(path.join(dir, "bin"));
    writeFileSync(path.join(dir, "bin/secret-tool"), FAKE_SECRET_TOOL);
    chmodSync(path.join(dir, "bin/secret-tool"), 0o755);
    writeFileSync(path.join(dir, ".vaultic.yaml"), "version: 1\nworkspace: w\nproject: p\n");
    login("sht_one");
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  const login = (token: string) =>
    writeFileSync(
      path.join(home, ".vaultic/credentials.json"),
      JSON.stringify({ activeProfile: "default", profiles: { default: { serverUrl: up, token } } })
    );
  const goOffline = () => (respond = { ...respond, status: 0 });

  function start(args: string[], extra: Record<string, string> = {}) {
    const child = spawn(NODE, [...cli, ...args], {
      cwd: dir,
      env: {
        ...process.env,
        PATH: `${path.join(dir, "bin")}:${process.env.PATH}`,
        HOME: home,
        FAKE_KEYRING: keyring,
        VAULTIC_OFFLINE: undefined,
        VAULTIC_PROFILE: undefined,
        VAULTIC_WORKLOAD_PROVIDER: undefined,
        ...extra,
      },
      stdio: ["ignore", "pipe", "pipe"],
    });
    const out = { stdout: "", stderr: "" };
    child.stdout.on("data", (d) => (out.stdout += d));
    child.stderr.on("data", (d) => (out.stderr += d));
    const exit = new Promise<{ code: number | null; stdout: string; stderr: string }>((resolve) =>
      child.on("close", (code) => resolve({ code, ...out }))
    );
    return { child, out, exit };
  }
  const vaultic = (args: string[], extra?: Record<string, string>) => start(args, extra).exit;

  const cacheDir = () => path.join(home, ".vaultic/cache");
  const files = () => (existsSync(cacheDir()) ? readdirSync(cacheDir()) : []);
  const file = () => path.join(cacheDir(), files()[0]);
  const edit = (change: (f: Record<string, unknown>) => void) => {
    const f = JSON.parse(readFileSync(file(), "utf8"));
    change(f);
    writeFileSync(file(), JSON.stringify(f));
  };

  it("serves run, export and substitute from an encrypted, private copy during an outage", async () => {
    expect((await vaultic(["run", ...PRINT])).stdout).toBe("s3cret-value");
    expect(files()).toHaveLength(1);
    expect(readFileSync(file(), "utf8")).not.toContain("s3cret-value");
    expect(statSync(file()).mode & 0o777).toBe(0o600);
    expect(statSync(cacheDir()).mode & 0o777).toBe(0o700);

    goOffline();
    writeFileSync(path.join(dir, "t.tmpl"), "key={{.API_KEY}}");
    const [run, exported, substituted] = await Promise.all([
      vaultic(["run", ...PRINT]),
      vaultic(["export", "--format", "json"]),
      vaultic(["secrets", "substitute", "t.tmpl"]),
    ]);
    expect(run).toMatchObject({ code: 0, stdout: "s3cret-value" });
    expect(run.stderr).toMatch(/server unreachable — using cached secrets from \d+s ago \(expires in 59m\)/);
    expect(exported.stdout).toContain("s3cret-value");
    expect(substituted.stdout).toBe("key=s3cret-value");
  });

  it("falls back on 5xx, including a proxy's HTML error page, but not on 4xx", async () => {
    await vaultic(["run", ...PRINT]);
    respond = { status: 502, body: "<html>Bad gateway</html>" };
    expect((await vaultic(["run", ...PRINT])).stdout).toBe("s3cret-value");
    respond = { status: 422 };
    expect((await vaultic(["run", ...PRINT])).code).toBe(1);
    expect(files()).toHaveLength(1);
  });

  it.each([401, 403, 404])("deletes the copy and its key on %i", async (status) => {
    await vaultic(["run", ...PRINT]);
    expect(readdirSync(keyring)).toHaveLength(1);
    respond = { status };
    expect((await vaultic(["run", ...PRINT])).code).not.toBe(0);
    expect(files()).toEqual([]);
    expect(readdirSync(keyring)).toEqual([]);
  });

  it("saves nothing without the header, and deletes the copy once the workspace turns it off", async () => {
    await vaultic(["run", ...PRINT]);
    respond = { status: 200 };
    expect((await vaultic(["run", ...PRINT])).stdout).toBe("s3cret-value");
    expect(files()).toEqual([]);
  });

  it("refuses an expired copy, an extended expiry and a clock set back", async () => {
    await vaultic(["run", ...PRINT]);
    const original = readFileSync(file(), "utf8");
    goOffline();

    edit((f) => (f.maxAgeSeconds = 999_999));
    expect((await vaultic(["run", ...PRINT])).stderr).toContain("modified");

    writeFileSync(file(), original);
    edit((f) => (f.lastSeenAt = Date.now() + 3_600_000));
    expect((await vaultic(["run", ...PRINT])).stderr).toContain("clock");

    writeFileSync(file(), original);
    edit((f) => (f.createdAt = Date.now() - 3_700_000));
    const expired = await vaultic(["run", ...PRINT]);
    expect(expired).toMatchObject({ code: 1, stdout: "" });
    expect(expired.stderr).toContain("expired");
    expect(files()).toEqual([]);
  });

  it("never serves another login's copy", async () => {
    await vaultic(["run", ...PRINT]);
    login("sht_two");
    goOffline();
    expect(await vaultic(["run", ...PRINT])).toMatchObject({ code: 1, stdout: "" });
  });

  it("keeps a copy saved under forbid_plaintext_export away from export", async () => {
    respond.plaintextDenied = true;
    await vaultic(["run", ...PRINT]);
    goOffline();
    const [run, exported] = await Promise.all([vaultic(["run", ...PRINT]), vaultic(["export", "--format", "json"])]);
    expect(run.stdout).toBe("s3cret-value");
    expect(exported).toMatchObject({ code: 1, stdout: "" });
    expect(exported.stderr).toContain("policy forbids");
  });

  it("honours --offline, VAULTIC_OFFLINE and --no-cache-write", async () => {
    await vaultic(["run", "--no-cache-write", ...PRINT]);
    expect(files()).toEqual([]);
    await vaultic(["run", ...PRINT]);

    requests = 0;
    expect((await vaultic(["run", "--offline=only", ...PRINT])).stdout).toBe("s3cret-value");
    expect((await vaultic(["run", ...PRINT], { VAULTIC_OFFLINE: "only" })).stdout).toBe("s3cret-value");
    expect(requests).toBe(0);

    goOffline();
    const [never, invalid, watch] = await Promise.all([
      vaultic(["run", "--offline=never", ...PRINT]),
      vaultic(["run", "--offline=maybe", ...PRINT]),
      vaultic(["run", "--watch", "--offline=only", ...PRINT]),
    ]);
    expect(never).toMatchObject({ code: 1, stdout: "" });
    expect(invalid.stderr).toContain("Invalid --offline");
    expect(watch.stderr).toContain("--watch needs the server");
  });

  it("works uncached without a keychain, and says why in cache list", async () => {
    rmSync(keyring, { recursive: true });
    expect(await vaultic(["run", ...PRINT])).toMatchObject({ code: 0, stdout: "s3cret-value", stderr: "" });
    expect(files()).toEqual([]);
    expect((await vaultic(["cache", "list"])).stdout).toContain("keychain is not available");
  });

  it("lists copies without values, and clears them by environment, all, or on logout", async () => {
    await Promise.all([vaultic(["run", ...PRINT]), vaultic(["run", "-e", "staging", ...PRINT])]);
    const list = (await vaultic(["cache", "list"])).stdout;
    expect(list).toContain("w/p/development  1 key ");
    expect(list).toContain("w/p/staging");
    expect(list).not.toContain("s3cret-value");

    expect((await vaultic(["cache", "clear", "--env", "staging"])).stdout).toContain("Removed 1 offline copy");
    expect(files()).toHaveLength(1);
    expect((await vaultic(["cache", "clear", "--all"])).stdout).toContain("Removed 1");
    expect(files()).toEqual([]);

    await vaultic(["run", ...PRINT]);
    await vaultic(["logout"]);
    expect(files()).toEqual([]);
    expect(readdirSync(keyring)).toEqual([]);
  });

  it("--watch starts from the copy and restarts the command when the server is back with new values", async () => {
    await vaultic(["run", ...PRINT]);
    goOffline();
    const script = "console.log(process.env.API_KEY); setInterval(() => {}, 1000)";
    const { child, out, exit } = start(["run", "--watch", "--poll-interval", "500", "--", NODE, "-e", script]);
    const until = async (text: string) => {
      const deadline = Date.now() + 10_000;
      while (!out.stdout.includes(text)) {
        if (Date.now() > deadline) throw new Error(`timed out waiting for ${text}: ${JSON.stringify(out)}`);
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
    };
    try {
      await until("s3cret-value");
      value = "rotated-value";
      respond = { status: 200, maxAge: 3600 };
      await until("rotated-value");
    } finally {
      child.kill("SIGTERM");
      await exit;
    }
    goOffline();
    expect((await vaultic(["run", ...PRINT])).stdout).toBe("rotated-value");
  });
});

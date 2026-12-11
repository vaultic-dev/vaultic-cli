import { describe, it, expect, beforeAll, afterAll } from "vitest";
import net from "node:net";
import tls from "node:tls";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AgentProxyRequest, AgentProxyResponse, AgentVisibleProxiedService } from "../../src/shared/index.js";
import { EphemeralCa } from "../../src/lib/mini-ca.js";
import { createForwardProxy, selectService } from "../../src/lib/forward-proxy.js";

const run = promisify(execFile);

const services: AgentVisibleProxiedService[] = [
  { name: "github", allowedHosts: ["api.github.example"], allowedMethods: ["GET", "POST"], allowedPaths: ["/repos/**"] },
  { name: "wild", allowedHosts: ["*.corp.example"], allowedMethods: [], allowedPaths: [] },
];

describe("selectService", () => {
  it("returns null for foreign hosts and denies disallowed method/path on ours", () => {
    expect(selectService(services, "elsewhere.example", "GET", "/")).toBeNull();
    expect(selectService(services, "api.github.example", "GET", "/repos/x")).toMatchObject({ service: { name: "github" } });
    expect(selectService(services, "api.github.example", "DELETE", "/repos/x")).toHaveProperty("denied");
    expect(selectService(services, "api.github.example", "GET", "/admin")).toHaveProperty("denied");
    expect(selectService(services, "a.corp.example", "PUT", "/anything")).toMatchObject({ service: { name: "wild" } });
    expect(selectService(services, "corp.example", "GET", "/")).toBeNull(); // apex isn't matched by *.
  });
});

describe("forward proxy", () => {
  const ca = new EphemeralCa();
  const password = "pw-123";
  const seen: AgentProxyRequest[] = [];
  let server: ReturnType<typeof createForwardProxy>;
  let port: number;
  let dir: string;
  let bundle: string;
  const events: string[] = [];
  let behaviour: (r: AgentProxyRequest) => AgentProxyResponse | Error = () => ({ status: 200, headers: { "content-type": "application/json", "x-up": "1", "transfer-encoding": "chunked" }, body: '{"ok":true}', truncated: false });

  async function start(strict: boolean) {
    const s = createForwardProxy({
      upstream: {
        request: async (r) => {
          seen.push(r);
          const out = behaviour(r);
          if (out instanceof Error) throw out;
          return out;
        },
      },
      services,
      ca,
      strict,
      password,
      onEvent: (l) => events.push(l),
    });
    await new Promise<void>((r) => s.listen(0, "127.0.0.1", r));
    return s;
  }

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), "fp-"));
    bundle = join(dir, "ca.pem");
    writeFileSync(bundle, ca.certPem);
    server = await start(false);
    port = (server.address() as net.AddressInfo).port;
  });
  afterAll(() => {
    server.close();
    rmSync(dir, { recursive: true, force: true });
  });

  /** Opens CONNECT, returns the raw socket + status line. */
  function connect(target: string, auth = password): Promise<{ socket: net.Socket; status: string }> {
    return new Promise((resolve, reject) => {
      const socket = net.connect(port, "127.0.0.1", () => {
        const cred = Buffer.from(`vaultic:${auth}`).toString("base64");
        socket.write(`CONNECT ${target} HTTP/1.1\r\nHost: ${target}\r\nProxy-Authorization: Basic ${cred}\r\n\r\n`);
      });
      socket.once("data", (d) => resolve({ socket, status: d.toString().split("\r\n")[0] }));
      socket.on("error", reject);
    });
  }
  async function httpsVia(host: string, req: string): Promise<string> {
    const { socket, status } = await connect(`${host}:443`);
    expect(status).toContain("200");
    const t = tls.connect({ socket, servername: host, ca: ca.certPem });
    return new Promise((resolve, reject) => {
      let data = "";
      t.on("data", (d) => (data += d));
      t.on("end", () => resolve(data));
      t.on("error", reject);
      t.write(req);
    });
  }

  it("intercepts a matched host, relays through Vaultic, and returns the upstream response", async () => {
    seen.length = 0;
    const out = await httpsVia(
      "api.github.example",
      "POST /repos/a/b/issues?x=1 HTTP/1.1\r\nHost: api.github.example\r\nAuthorization: Bearer agent-made-up\r\nContent-Type: application/json\r\nContent-Length: 7\r\nConnection: close\r\n\r\n{\"a\":1}"
    );
    expect(out).toMatch(/^HTTP\/1\.1 200/);
    expect(out).toContain('{"ok":true}');
    expect(out.toLowerCase()).toContain("x-up: 1");
    expect(seen).toHaveLength(1);
    expect(seen[0]).toMatchObject({ service: "github", method: "POST", url: "https://api.github.example/repos/a/b/issues?x=1", body: '{"a":1}' });
    // Hop-by-hop / host headers are not forwarded; the agent's own Authorization is passed on for the server to drop.
    expect(Object.keys(seen[0].headers ?? {})).not.toContain("host");
    expect(Object.keys(seen[0].headers ?? {})).not.toContain("content-length");
  });

  it("refuses a disallowed method/path locally without calling Vaultic", async () => {
    seen.length = 0;
    const out = await httpsVia("api.github.example", "DELETE /repos/a HTTP/1.1\r\nHost: api.github.example\r\nConnection: close\r\n\r\n");
    expect(out).toMatch(/^HTTP\/1\.1 403/);
    expect(seen).toHaveLength(0);
  });

  it("surfaces a Vaultic refusal (e.g. approval required) with its status and message", async () => {
    const prev = behaviour;
    behaviour = () => Object.assign(new Error("Approval required: ask an admin"), { status: 403 });
    const out = await httpsVia("api.github.example", "GET /repos/a HTTP/1.1\r\nHost: api.github.example\r\nConnection: close\r\n\r\n");
    behaviour = prev;
    expect(out).toMatch(/^HTTP\/1\.1 403/);
    expect(out).toContain("Approval required");
  });

  it("rejects a wrong or missing proxy password, closing the connection so clients can retry with credentials", async () => {
    const { socket, status } = await connect("api.github.example:443", "wrong");
    socket.destroy();
    expect(status).toContain("407");
    // git/libcurl (anyauth) send the first CONNECT without credentials and need to see the 407 say
    // the connection is closing, otherwise they report "Proxy CONNECT aborted".
    const raw = await new Promise<string>((resolve) => {
      const s = net.connect(port, "127.0.0.1", () => s.write("CONNECT api.github.example:443 HTTP/1.1\r\nHost: x\r\n\r\n"));
      s.once("data", (d) => {
        s.destroy();
        resolve(d.toString());
      });
    });
    expect(raw).toMatch(/407/);
    expect(raw.toLowerCase()).toContain("connection: close");
  });

  it("a real client (curl) works end to end via HTTPS_PROXY + CA bundle", async () => {
    seen.length = 0;
    const { stdout } = await run("curl", ["-sS", "-x", `http://vaultic:${password}@127.0.0.1:${port}`, "--cacert", bundle, "https://x.corp.example/v1/ping"], { timeout: 20_000 });
    expect(stdout).toBe('{"ok":true}');
    expect(seen[0]).toMatchObject({ service: "wild", method: "GET", url: "https://x.corp.example/v1/ping" });
  });

  it("tunnels unmatched hosts untouched (the real server's certificate is presented, not ours)", async () => {
    const other = new EphemeralCa();
    const m = other.leafFor("localhost");
    const origin = tls.createServer({ key: m.key, cert: m.cert }, (s) => s.end("origin-reply"));
    await new Promise<void>((r) => origin.listen(0, "127.0.0.1", r));
    const oport = (origin.address() as net.AddressInfo).port;
    const { socket, status } = await connect(`localhost:${oport}`);
    expect(status).toContain("200");
    const body = await new Promise<string>((resolve, reject) => {
      const t = tls.connect({ socket, servername: "localhost", ca: other.certPem });
      let d = "";
      t.on("data", (x) => (d += x));
      t.on("end", () => resolve(d));
      t.on("error", reject);
    });
    origin.close();
    expect(body).toBe("origin-reply");
  });

  it("strict mode refuses unmatched hosts", async () => {
    const strict = await start(true);
    const p = (strict.address() as net.AddressInfo).port;
    const status = await new Promise<string>((resolve, reject) => {
      const s = net.connect(p, "127.0.0.1", () =>
        s.write(`CONNECT elsewhere.example:443 HTTP/1.1\r\nProxy-Authorization: Basic ${Buffer.from(`v:${password}`).toString("base64")}\r\n\r\n`)
      );
      s.once("data", (d) => resolve(d.toString().split("\r\n")[0]));
      s.on("error", reject);
    });
    strict.close();
    expect(status).toContain("403");
  });

  it("refuses binary request bodies it can't carry as text", async () => {
    const { socket } = await connect("api.github.example:443");
    const t = tls.connect({ socket, servername: "api.github.example", ca: ca.certPem });
    const body = Buffer.from([0xff, 0xfe, 0xfd]);
    const out = await new Promise<string>((resolve, reject) => {
      let d = "";
      t.on("data", (x) => (d += x));
      t.on("end", () => resolve(d));
      t.on("error", reject);
      t.write(Buffer.concat([Buffer.from(`POST /repos/a HTTP/1.1\r\nHost: api.github.example\r\nContent-Length: 3\r\nConnection: close\r\n\r\n`), body]));
    });
    expect(out).toMatch(/^HTTP\/1\.1 415/);
  });
});

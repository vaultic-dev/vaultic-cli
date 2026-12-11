import { describe, it, expect, vi, beforeEach } from "vitest";
import { existsSync } from "node:fs";

const calls: { method: string; path: string; token?: string; body?: unknown }[] = [];

vi.mock("../../src/lib/project-config.js", () => ({ requireProjectConfig: () => ({ workspace: "acme" }) }));
vi.mock("../../src/lib/context.js", () => ({ workspaceBase: (w: string) => `/workspaces/${w}` }));
vi.mock("../../src/lib/api.js", () => ({
  ApiClient: class {
    constructor(private opts: { token?: string } = {}) {}
    private rec(method: string, path: string, body?: unknown) {
      calls.push({ method, path, token: this.opts.token, body });
    }
    async post(path: string, body?: unknown) {
      this.rec("POST", path, body);
      if (path.endsWith("/sessions")) return { id: "sess1", token: "SESSION-TOKEN-XYZ" };
      if (path.endsWith("/agent-proxy/request"))
        return { status: 200, headers: { "content-type": "text/plain" }, body: "relayed", truncated: false };
      throw new Error(`unexpected ${path}`);
    }
    async get(path: string) {
      this.rec("GET", path);
      return [{ name: "svc", allowedHosts: ["api.example.com"], allowedMethods: [], allowedPaths: [] }];
    }
    async delete(path: string) {
      this.rec("DELETE", path);
    }
  },
}));

import { agentProxyRunCommand } from "../../src/commands/agent-proxy-run.js";

describe("agentProxyRunCommand", () => {
  beforeEach(() => {
    calls.length = 0;
  });

  it("mints a secretless session, proxies a real client's request, hides the token, and cleans up", async () => {
    process.env.VAULTIC_TOKEN = "OWNER-TOKEN";
    const { mkdtempSync, readFileSync } = await import("node:fs");
    const { tmpdir } = await import("node:os");
    const { join } = await import("node:path");
    const outFile = join(mkdtempSync(join(tmpdir(), "apr-")), "out.json");
    const script = `
      const { execFileSync } = require('node:child_process');
      const out = execFileSync('curl', ['-sS', 'https://api.example.com/v1/x'], { encoding: 'utf8' });
      const env = Object.entries(process.env)
        .filter(([k, v]) => (/^VAULTIC/i.test(k) && k !== 'VAULTIC_PROXY_CA') || /SESSION-TOKEN|OWNER-TOKEN/.test(v ?? ''))
        .map(([k]) => k);
      require('node:fs').writeFileSync(${JSON.stringify(outFile)}, JSON.stringify({ out, env, ca: process.env.NODE_EXTRA_CA_CERTS }));
    `;
    const code = await agentProxyRunCommand("bot", ["node", "-e", script], { quiet: true });
    const result = JSON.parse(readFileSync(outFile, "utf8"));
    expect(code).toBe(0);
    expect(result.out).toBe("relayed");
    expect(result.env).toEqual([]); // no Vaultic credentials in the agent's environment

    const mint = calls.find((c) => c.path.endsWith("/agents/bot/sessions"))!;
    expect(mint.token).toBeUndefined(); // owner credentials
    expect(mint.body).toMatchObject({ taskScope: { revealAllowed: false } });
    const relay = calls.find((c) => c.path.endsWith("/agent-proxy/request"))!;
    expect(relay.token).toBe("SESSION-TOKEN-XYZ"); // the proxy, not the child, holds the token
    expect(relay.body).toMatchObject({ service: "svc", method: "GET", url: "https://api.example.com/v1/x" });
    expect(calls.at(-1)).toMatchObject({ method: "DELETE", path: "/workspaces/acme/agents/bot/sessions/sess1" });
    expect(existsSync(result.ca)).toBe(false); // temp CA material removed
    delete process.env.VAULTIC_TOKEN;
  }, 30_000);

  it("propagates the child's exit code and still ends the session", async () => {
    const code = await agentProxyRunCommand("bot", ["node", "-e", "process.exit(7)"], { quiet: true });
    expect(code).toBe(7);
    expect(calls.some((c) => c.method === "DELETE")).toBe(true);
  });

  it("requires a command", async () => {
    await expect(agentProxyRunCommand("bot", [], {})).rejects.toThrow(/command to run/);
  });
});

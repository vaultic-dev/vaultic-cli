import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import tls from "node:tls";
import { parseDurationMs, type AgentProxyRequest, type AgentProxyResponse, type AgentSessionCreated, type AgentVisibleProxiedService } from "../shared/index.js";
import { ApiClient } from "../lib/api.js";
import { workspaceBase } from "../lib/context.js";
import { requireProjectConfig } from "../lib/project-config.js";
import { EphemeralCa } from "../lib/mini-ca.js";
import { createForwardProxy } from "../lib/forward-proxy.js";

/** Env vars that carry Vaultic credentials — never handed to the agent process. */
const STRIPPED_ENV = /^(VAULTIC_(TOKEN|API_URL|WORKLOAD.*)|VAULTIC_CONFIG_TOKEN)$/i;

export interface AgentProxyRunOptions {
  services?: string[];
  strict?: boolean;
  duration?: string;
  purpose?: string;
  quiet?: boolean;
}

/**
 * `vaultic agent-proxy run <agent> -- <command…>`: mints a secretless session for the agent, starts
 * a loopback forward proxy that holds the session token, and runs the command with `HTTPS_PROXY`
 * and a CA bundle pointing at it. The command makes ordinary HTTPS calls; the proxy routes the ones
 * that match a granted service through Vaultic (credential injected + scrubbed) and leaves the rest
 * alone. The command never receives the session token or any secret value.
 */
export async function agentProxyRunCommand(agentName: string, command: string[], opts: AgentProxyRunOptions): Promise<number> {
  if (command.length === 0) throw new Error("Give the command to run after `--`, e.g. vaultic agent-proxy run my-agent -- python agent.py");
  const cfg = requireProjectConfig();
  const owner = new ApiClient();
  const base = workspaceBase(cfg.workspace);

  const session = await owner.post<AgentSessionCreated>(`${base}/agents/${agentName}/sessions`, {
    purpose: opts.purpose ?? "vaultic agent-proxy run",
    durationMinutes: opts.duration ? Math.round(parseDurationMs(opts.duration) / 60_000) : undefined,
    taskScope: { proxiedServices: opts.services, revealAllowed: false },
  });
  let cleanedUp = false;
  const dir = mkdtempSync(join(tmpdir(), "vaultic-agent-proxy-"));
  let server: ReturnType<typeof createForwardProxy> | undefined;
  const cleanup = async () => {
    if (cleanedUp) return;
    cleanedUp = true;
    server?.close();
    rmSync(dir, { recursive: true, force: true });
    await owner.delete(`${base}/agents/${agentName}/sessions/${session.id}`).catch(() => {});
  };

  try {
    const agentApi = new ApiClient({ token: session.token });
    const services = await agentApi.get<AgentVisibleProxiedService[]>(`${base}/agent-proxy/services`);
    if (services.length === 0) {
      throw new Error(`Agent "${agentName}" has no proxied services granted. Grant one: vaultic agent grant ${agentName} <service>`);
    }

    const ca = new EphemeralCa();
    const caFile = join(dir, "ca.pem");
    const bundleFile = join(dir, "bundle.pem");
    writeFileSync(caFile, ca.certPem, { mode: 0o600 });
    // SSL_CERT_FILE & co. *replace* the trust store, so tunnelled (non-intercepted) hosts need the
    // normal roots in there too.
    writeFileSync(bundleFile, [...tls.rootCertificates, ca.certPem].join("\n"), { mode: 0o600 });

    const password = randomBytes(24).toString("base64url");
    server = createForwardProxy({
      upstream: {
        request: (req: AgentProxyRequest) => agentApi.post<AgentProxyResponse>(`${base}/agent-proxy/request`, req),
      },
      services,
      ca,
      strict: opts.strict,
      password,
      onEvent: opts.quiet ? undefined : (line) => process.stderr.write(`[vaultic] ${line}\n`),
    });
    await new Promise<void>((resolve, reject) => {
      server!.once("error", reject);
      server!.listen(0, "127.0.0.1", resolve);
    });
    const port = (server.address() as { port: number }).port;
    const proxyUrl = `http://vaultic:${password}@127.0.0.1:${port}`;

    if (!opts.quiet) {
      process.stderr.write(
        `[vaultic] proxying ${services.map((s) => s.name).join(", ")} (${services.flatMap((s) => s.allowedHosts).join(", ")}) for "${agentName}"` +
          `${opts.strict ? " — strict: other hosts blocked" : ""}\n`
      );
    }

    const env: NodeJS.ProcessEnv = {};
    for (const [k, v] of Object.entries(process.env)) if (!STRIPPED_ENV.test(k)) env[k] = v;
    Object.assign(env, {
      HTTPS_PROXY: proxyUrl,
      https_proxy: proxyUrl,
      NO_PROXY: "localhost,127.0.0.1,::1",
      no_proxy: "localhost,127.0.0.1,::1",
      // For tools that ignore the standard variables (e.g. `wget --ca-certificate="$VAULTIC_PROXY_CA"`).
      VAULTIC_PROXY_CA: bundleFile,
      NODE_EXTRA_CA_CERTS: caFile,
      SSL_CERT_FILE: bundleFile,
      REQUESTS_CA_BUNDLE: bundleFile,
      CURL_CA_BUNDLE: bundleFile,
      GIT_SSL_CAINFO: bundleFile,
      AWS_CA_BUNDLE: bundleFile,
      DENO_CERT: bundleFile,
    });
    // Plain-http proxying is unsupported; make sure a stray HTTP_PROXY doesn't point elsewhere.
    delete env.HTTP_PROXY;
    delete env.http_proxy;
    delete env.ALL_PROXY;
    delete env.all_proxy;

    const child = spawn(command[0], command.slice(1), { stdio: "inherit", env });
    const forward = (sig: NodeJS.Signals) => () => child.kill(sig);
    const handlers = (["SIGINT", "SIGTERM", "SIGHUP"] as const).map((s) => [s, forward(s)] as const);
    for (const [s, h] of handlers) process.on(s, h);

    return await new Promise<number>((resolve, reject) => {
      child.on("error", reject);
      child.on("exit", (code, signal) => resolve(code ?? (signal ? 128 : 1)));
    }).finally(() => {
      for (const [s, h] of handlers) process.off(s, h);
    });
  } finally {
    await cleanup();
  }
}

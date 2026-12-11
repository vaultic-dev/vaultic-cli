import http from "node:http";
import net from "node:net";
import tls from "node:tls";
import { timingSafeEqual } from "node:crypto";
import type { AgentProxyRequest, AgentProxyResponse, AgentVisibleProxiedService } from "../shared/index.js";
import { EphemeralCa } from "./mini-ca.js";

/**
 * Local forward proxy for `vaultic agent-proxy run` (docs/feature/02-secretless-agent-proxy.md,
 * mode B). Agent runtimes that make their own HTTPS calls point `HTTPS_PROXY` here. For hosts that
 * belong to one of the session's proxied services the CONNECT is terminated with a per-host leaf
 * from an ephemeral CA, each decrypted request is relayed through Vaultic's
 * `/agent-proxy/request` (which injects the credential and scrubs the response), and the reply is
 * written back. Every other host is either tunnelled untouched (no credential, no interception) or
 * refused (`strict`).
 *
 * The session token lives only in this process; the proxy is bound to loopback and requires a
 * random per-run Proxy-Authorization password so other local processes cannot borrow it.
 */

export interface ProxyUpstream {
  /** Relays one request through the Vaultic server. */
  request(req: AgentProxyRequest): Promise<AgentProxyResponse>;
}

export interface ForwardProxyOptions {
  upstream: ProxyUpstream;
  services: AgentVisibleProxiedService[];
  ca: EphemeralCa;
  /** Refuse CONNECTs to hosts that aren't proxied services instead of tunnelling them. */
  strict?: boolean;
  /** Per-run password required in Proxy-Authorization. */
  password: string;
  maxBodyBytes?: number;
  onEvent?: (line: string) => void;
}

const HOP_BY_HOP = new Set(["connection", "keep-alive", "proxy-authenticate", "proxy-authorization", "te", "trailer", "transfer-encoding", "upgrade", "content-length", "content-encoding"]);
const DEFAULT_MAX_BODY = 10 * 1024 * 1024;

export function hostMatches(pattern: string, host: string): boolean {
  const p = pattern.toLowerCase();
  const h = host.toLowerCase();
  if (p.startsWith("*.")) return h.length > p.length - 1 && h.endsWith(p.slice(1));
  return p === h;
}

export function pathMatches(pattern: string, path: string): boolean {
  const regex = pattern
    .split("**")
    .map((part) => part.split("*").map((s) => s.replace(/[.+?^${}()|[\]\\]/g, "\\$&")).join("[^/]*"))
    .join(".*");
  return new RegExp(`^${regex}$`).test(path);
}

/** Picks the service for a request. `null` host-level = not ours; a service match that disallows
 *  the method/path yields `denied`. */
export function selectService(
  services: AgentVisibleProxiedService[],
  host: string,
  method: string,
  path: string
): { service: AgentVisibleProxiedService } | { denied: string } | null {
  const forHost = services.filter((s) => s.allowedHosts.some((p) => hostMatches(p, host)));
  if (forHost.length === 0) return null;
  const decoded = (() => {
    try {
      return decodeURIComponent(path);
    } catch {
      return path;
    }
  })();
  const ok = forHost.find(
    (s) =>
      (s.allowedMethods.length === 0 || s.allowedMethods.includes(method.toUpperCase())) &&
      (s.allowedPaths.length === 0 || s.allowedPaths.some((p) => pathMatches(p, decoded)))
  );
  return ok ? { service: ok } : { denied: `No proxied service allows ${method} ${path} on ${host}` };
}

function safeEqual(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

export function createForwardProxy(opts: ForwardProxyOptions): http.Server {
  const log = opts.onEvent ?? (() => {});
  const maxBody = opts.maxBodyBytes ?? DEFAULT_MAX_BODY;
  const targets = new WeakMap<object, { host: string; port: number }>();

  const authorised = (header: string | undefined): boolean => {
    if (!header?.toLowerCase().startsWith("basic ")) return false;
    const decoded = Buffer.from(header.slice(6), "base64").toString("utf8");
    const password = decoded.slice(decoded.indexOf(":") + 1);
    return safeEqual(password, opts.password);
  };

  // Decrypted requests arrive here (one http.Server parses every intercepted connection).
  const inner = http.createServer((req, res) => {
    const target = targets.get(req.socket);
    if (!target) return void res.writeHead(500).end();
    const chunks: Buffer[] = [];
    let size = 0;
    let tooBig = false;
    req.on("data", (c: Buffer) => {
      size += c.length;
      if (size > maxBody) tooBig = true;
      else chunks.push(c);
    });
    req.on("end", () => {
      void (async () => {
        const send = (status: number, message: string) => {
          const body = JSON.stringify({ error: message });
          res.writeHead(status, { "content-type": "application/json", "content-length": Buffer.byteLength(body) }).end(body);
        };
        if (tooBig) return send(413, `Request body exceeds ${maxBody} bytes`);
        const path = req.url ?? "/";
        const method = (req.method ?? "GET").toUpperCase();
        const sel = selectService(opts.services, target.host, method, path.split("?")[0]);
        if (!sel || "denied" in sel) return send(403, sel && "denied" in sel ? sel.denied : "Host is not a proxied service");

        const raw = Buffer.concat(chunks);
        const body = raw.length ? raw.toString("utf8") : undefined;
        if (body !== undefined && !Buffer.from(body, "utf8").equals(raw)) {
          return send(415, "Binary request bodies can't be relayed through the Vaultic proxy (text/JSON only)");
        }
        const headers: Record<string, string> = {};
        for (const [k, v] of Object.entries(req.headers)) {
          if (v === undefined || HOP_BY_HOP.has(k) || k === "host" || k === "accept-encoding") continue;
          headers[k] = Array.isArray(v) ? v.join(", ") : v;
        }
        const portPart = target.port === 443 ? "" : `:${target.port}`;
        try {
          const out = await opts.upstream.request({
            service: sel.service.name,
            method: method as AgentProxyRequest["method"],
            url: `https://${target.host}${portPart}${path}`,
            headers,
            ...(body !== undefined ? { body } : {}),
          });
          const outHeaders: Record<string, string> = {};
          for (const [k, v] of Object.entries(out.headers)) if (!HOP_BY_HOP.has(k.toLowerCase())) outHeaders[k] = v;
          const payload = Buffer.from(out.body, "utf8");
          outHeaders["content-length"] = String(payload.length);
          if (out.truncated) outHeaders["x-vaultic-truncated"] = "true";
          log(`${method} ${target.host}${path.split("?")[0]} via "${sel.service.name}" → ${out.status}`);
          res.writeHead(out.status, outHeaders).end(method === "HEAD" ? undefined : payload);
        } catch (err) {
          const status = (err as { status?: number }).status;
          const message = err instanceof Error ? err.message : "Vaultic proxy request failed";
          log(`${method} ${target.host}${path.split("?")[0]} via "${sel.service.name}" refused: ${message}`);
          send(status && status >= 400 && status < 600 ? status : 502, message);
        }
      })();
    });
  });
  inner.on("clientError", (_e, s) => s.destroy());

  const server = http.createServer((req, res) => {
    // Plain-http proxying is deliberately unsupported: the Vaultic proxy is https-only.
    res.writeHead(authorised(req.headers["proxy-authorization"]) ? 403 : 407, { "proxy-authenticate": 'Basic realm="vaultic"', "content-type": "text/plain" });
    res.end("vaultic agent-proxy only handles HTTPS (CONNECT) traffic");
  });

  server.on("connect", (req, clientSocket: net.Socket, head) => {
    clientSocket.on("error", () => {});
    if (!authorised(req.headers["proxy-authorization"])) {
      clientSocket.end('HTTP/1.1 407 Proxy Authentication Required\r\nProxy-Authenticate: Basic realm="vaultic"\r\nConnection: close\r\nContent-Length: 0\r\n\r\n');
      return;
    }
    const m = /^(\[[^\]]+\]|[^:]+):(\d+)$/.exec(req.url ?? "");
    if (!m) return void clientSocket.end("HTTP/1.1 400 Bad Request\r\nContent-Length: 0\r\n\r\n");
    const host = m[1].toLowerCase();
    const port = Number(m[2]);

    const ours = opts.services.some((s) => s.allowedHosts.some((p) => hostMatches(p, host)));
    if (ours) {
      let material;
      try {
        material = opts.ca.leafFor(host);
      } catch {
        return void clientSocket.end("HTTP/1.1 502 Bad Gateway\r\nContent-Length: 0\r\n\r\n");
      }
      clientSocket.write("HTTP/1.1 200 Connection Established\r\n\r\n");
      const secureContext = tls.createSecureContext({ key: material.key, cert: material.cert });
      const tlsSocket = new tls.TLSSocket(clientSocket, { isServer: true, secureContext });
      tlsSocket.on("error", () => tlsSocket.destroy());
      targets.set(tlsSocket, { host, port });
      if (head.length) tlsSocket.unshift(head);
      inner.emit("connection", tlsSocket);
      return;
    }

    if (opts.strict) {
      log(`blocked CONNECT ${host}:${port} (strict mode; not a proxied service)`);
      return void clientSocket.end("HTTP/1.1 403 Forbidden\r\nContent-Length: 0\r\n\r\n");
    }
    // Not a Vaultic service: a plain opaque tunnel — no credential, no interception.
    const upstream = net.connect(port, host, () => {
      clientSocket.write("HTTP/1.1 200 Connection Established\r\n\r\n");
      if (head.length) upstream.write(head);
      upstream.pipe(clientSocket);
      clientSocket.pipe(upstream);
    });
    upstream.on("error", () => clientSocket.destroy());
    clientSocket.on("close", () => upstream.destroy());
  });

  return server;
}

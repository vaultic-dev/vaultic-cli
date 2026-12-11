import type { ProxiedService, ProxyInjection } from "../shared/index.js";
import { ApiClient } from "../lib/api.js";
import { requireProjectConfig } from "../lib/project-config.js";
import { workspaceBase } from "../lib/context.js";

/** Secretless agent proxy (docs/feature/02-secretless-agent-proxy.md): config commands only. The
 *  secret value is never sent or printed — a service just names an existing secret key. */

function servicesBase(workspace: string): string {
  return `${workspaceBase(workspace)}/proxied-services`;
}

/** "Authorization: Bearer {{value}}" -> { type: "header", name, template } */
export function parseHeaderSpec(spec: string): Extract<ProxyInjection, { type: "header" }> {
  const idx = spec.indexOf(":");
  if (idx <= 0) throw new Error('--header must look like "Authorization: Bearer {{value}}"');
  const name = spec.slice(0, idx).trim();
  const template = spec.slice(idx + 1).trim();
  if (!template.includes("{{value}}")) throw new Error("--header template must contain {{value}}");
  return { type: "header", name, template };
}

/** `--secret` names a dynamic secret; fields come from the lease it issues. */
export function parseDynamicInjection(headers: string[], basic: string | undefined, ttl: string | undefined): ProxyInjection {
  const parsed = headers.map((spec) => {
    const idx = spec.indexOf(":");
    if (idx <= 0) throw new Error('--dynamic-header must look like "Authorization: Bearer {{token}}"');
    const template = spec.slice(idx + 1).trim();
    if (!/\{\{\s*[\w.-]+\s*\}\}/.test(template)) throw new Error("--dynamic-header template must contain a {{field}} placeholder");
    return { name: spec.slice(0, idx).trim(), template };
  });
  let basicFields: { usernameField: string; passwordField: string } | undefined;
  if (basic) {
    const [usernameField, passwordField, ...rest] = basic.split(":");
    if (!usernameField || !passwordField || rest.length) throw new Error('--dynamic-basic must look like "usernameField:passwordField"');
    basicFields = { usernameField, passwordField };
  }
  const ttlSeconds = ttl ? Number(ttl) : undefined;
  if (ttlSeconds !== undefined && !Number.isInteger(ttlSeconds)) throw new Error("--dynamic-ttl is a number of seconds");
  return { type: "dynamic", headers: parsed, ...(basicFields ? { basic: basicFields } : {}), ...(ttlSeconds ? { ttlSeconds } : {}) };
}

function splitList(v: string | undefined): string[] {
  return v ? v.split(",").map((s) => s.trim()).filter(Boolean) : [];
}

export async function proxyServiceCreateCommand(
  name: string,
  opts: {
    secret: string;
    host: string[];
    header?: string;
    basic?: boolean;
    usernameKey?: string;
    queryParam?: string;
    oauthTokenUrl?: string;
    oauthClientIdKey?: string;
    oauthScope?: string;
    dynamicHeader?: string[];
    dynamicBasic?: string;
    dynamicTtl?: string;
    method?: string;
    path?: string[];
    project?: string;
    env: string;
    scrub?: boolean;
    viaGateway?: boolean;
    maxResponse?: string;
  }
) {
  const isDynamic = Boolean(opts.dynamicHeader?.length || opts.dynamicBasic);
  const modes = [opts.header, opts.basic, opts.queryParam, opts.oauthTokenUrl, isDynamic].filter(Boolean).length;
  if (modes !== 1) throw new Error("Specify exactly one of --header, --basic, --query-param, --oauth-token-url or --dynamic-header/--dynamic-basic");
  if (opts.oauthTokenUrl && !opts.oauthClientIdKey) throw new Error("--oauth-token-url requires --oauth-client-id-key");
  if ((opts.oauthClientIdKey || opts.oauthScope) && !opts.oauthTokenUrl) throw new Error("--oauth-client-id-key/--oauth-scope require --oauth-token-url");
  if (opts.usernameKey && !opts.basic) throw new Error("--username-key requires --basic");
  const injection: ProxyInjection = opts.header
    ? parseHeaderSpec(opts.header)
    : opts.basic
      ? { type: "basic", ...(opts.usernameKey ? { usernameKey: opts.usernameKey } : {}) }
      : opts.oauthTokenUrl
        ? { type: "oauth2", tokenUrl: opts.oauthTokenUrl, clientIdKey: opts.oauthClientIdKey!, ...(opts.oauthScope ? { scope: opts.oauthScope } : {}) }
        : isDynamic
          ? parseDynamicInjection(opts.dynamicHeader ?? [], opts.dynamicBasic, opts.dynamicTtl)
          : { type: "query", param: opts.queryParam! };

  const cfg = requireProjectConfig();
  const api = new ApiClient();
  const svc = await api.post<ProxiedService>(servicesBase(cfg.workspace), {
    name,
    projectSlug: opts.project ?? cfg.project,
    environmentSlug: opts.env,
    secretKey: opts.secret,
    allowedHosts: opts.host,
    allowedMethods: splitList(opts.method).map((m) => m.toUpperCase()),
    allowedPaths: opts.path ?? [],
    injection,
    ...(opts.scrub === false ? { scrubResponse: false } : {}),
    ...(opts.viaGateway ? { viaGateway: true } : {}),
    ...(opts.maxResponse ? { maxResponseBytes: Number(opts.maxResponse) } : {}),
  });
  console.log(`Created proxied service "${svc.name}" (secret: ${svc.secretKey}, hosts: ${svc.allowedHosts.join(", ")})`);
}

export async function proxyServiceListCommand() {
  const cfg = requireProjectConfig();
  const api = new ApiClient();
  const services = await api.get<ProxiedService[]>(servicesBase(cfg.workspace));
  for (const s of services) {
    console.log(
      `${s.name}  secret:${s.secretKey}  hosts:${s.allowedHosts.join(",")}  ` +
        `methods:${s.allowedMethods.join(",") || "*"}  paths:${s.allowedPaths.join(",") || "*"}  ` +
        `inject:${s.injection.type}${s.viaGateway ? "  via-gateway" : ""}  ${s.disabledAt ? "disabled" : "active"}`
    );
  }
}

export async function proxyServiceSetDisabledCommand(name: string, disabled: boolean) {
  const cfg = requireProjectConfig();
  const api = new ApiClient();
  await api.patch<ProxiedService>(`${servicesBase(cfg.workspace)}/${name}`, { disabled });
  console.log(`${disabled ? "Disabled" : "Enabled"} proxied service "${name}"`);
}

export async function proxyServiceDeleteCommand(name: string) {
  const cfg = requireProjectConfig();
  const api = new ApiClient();
  await api.delete(`${servicesBase(cfg.workspace)}/${name}`);
  console.log(`Deleted proxied service "${name}" (its agent grants were removed with it)`);
}

export async function agentGrantCommand(agent: string, service: string) {
  const cfg = requireProjectConfig();
  const api = new ApiClient();
  await api.post(`${workspaceBase(cfg.workspace)}/agents/${agent}/proxy-grants`, { service });
  console.log(`Granted agent "${agent}" use of proxied service "${service}"`);
}

export async function agentRevokeCommand(agent: string, service: string) {
  const cfg = requireProjectConfig();
  const api = new ApiClient();
  await api.delete(`${workspaceBase(cfg.workspace)}/agents/${agent}/proxy-grants/${service}`);
  console.log(`Revoked agent "${agent}"'s access to proxied service "${service}"`);
}

export async function agentGrantsListCommand(agent: string) {
  const cfg = requireProjectConfig();
  const api = new ApiClient();
  const grants = await api.get<{ service: string; createdAt: string }[]>(
    `${workspaceBase(cfg.workspace)}/agents/${agent}/proxy-grants`
  );
  for (const g of grants) console.log(`${g.service}  granted:${g.createdAt}`);
}

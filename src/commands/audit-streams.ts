import { readFileSync } from 'node:fs';
import readline from 'node:readline';
import {
  AUDIT_STREAM_KIND_LABELS,
  AUDIT_STREAM_KINDS,
  type AuditStream,
  type AuditStreamDelivery,
  type AuditStreamKind,
  type AuditStreamTestResult,
} from '../shared/index.js';
import { ApiClient } from '../lib/api.js';
import { requireProjectConfig } from '../lib/project-config.js';
import { workspaceBase } from '../lib/context.js';

/** Audit log streaming to a SIEM (docs/feature/09-audit-log-streaming.md). */

export interface AddStreamOptions {
  kind: string;
  name?: string;
  url?: string;
  index?: string;
  sourcetype?: string;
  site?: string;
  service?: string;
  tags?: string;
  bucket?: string;
  region?: string;
  prefix?: string;
  endpoint?: string;
  roleArn?: string;
  host?: string;
  port?: string;
  format?: string;
  caFile?: string;
  tenantId?: string;
  clientId?: string;
  dcrId?: string;
  streamName?: string;
  category?: string;
  tokenStdin?: boolean;
  credentialsFile?: string;
  actions?: string;
  sources?: string;
  ip?: string;
  actorEmail?: boolean;
  workloadClaims?: boolean;
  start?: string;
}

/** Which credential field `--token-stdin` fills, per kind. */
const STDIN_SECRET: Partial<Record<AuditStreamKind, string>> = {
  https: 'bearerToken',
  'splunk-hec': 'token',
  datadog: 'apiKey',
  'azure-sentinel': 'clientSecret',
  'sumo-logic': 'url',
};

function readStdin(): Promise<string> {
  return new Promise(resolve => {
    const rl = readline.createInterface({ input: process.stdin });
    const lines: string[] = [];
    rl.on('line', l => lines.push(l));
    rl.on('close', () => resolve(lines.join('\n').trim()));
  });
}

/** CLI spelling ("splunk-hec", "sentinel", "sumo") → API kind. Exported for tests. */
export function parseKind(raw: string): AuditStreamKind {
  const k = raw.toLowerCase();
  const alias: Record<string, AuditStreamKind> = { splunk: 'splunk-hec', sentinel: 'azure-sentinel', sumo: 'sumo-logic', http: 'https' };
  const kind = (alias[k] ?? k) as AuditStreamKind;
  if (!(AUDIT_STREAM_KINDS as readonly string[]).includes(kind)) {
    throw new Error(`Unknown kind "${raw}". One of: ${AUDIT_STREAM_KINDS.join(', ')}`);
  }
  return kind;
}

/** Builds the kind-specific settings from flags; unset flags are omitted so server defaults
 *  apply. Exported for tests. */
export function buildConfig(kind: AuditStreamKind, o: AddStreamOptions): Record<string, unknown> {
  const pick = (entries: Array<[string, unknown]>) =>
    Object.fromEntries(entries.filter(([, v]) => v !== undefined && v !== ''));
  switch (kind) {
    case 'https':
      return pick([['url', o.url]]);
    case 'splunk-hec':
      return pick([['url', o.url], ['index', o.index], ['sourcetype', o.sourcetype]]);
    case 'datadog':
      return pick([['site', o.site], ['service', o.service], ['tags', o.tags]]);
    case 's3':
      return pick([
        ['bucket', o.bucket],
        ['region', o.region],
        ['prefix', o.prefix],
        ['endpoint', o.endpoint],
        ['auth', o.roleArn ? 'role' : 'keys'],
        ['roleArn', o.roleArn],
      ]);
    case 'syslog':
      return pick([
        ['host', o.host],
        ['port', o.port ? Number(o.port) : undefined],
        ['format', o.format],
        ['caCert', o.caFile ? readFileSync(o.caFile, 'utf8') : undefined],
      ]);
    case 'azure-sentinel':
      return pick([
        ['tenantId', o.tenantId],
        ['clientId', o.clientId],
        ['endpoint', o.endpoint ?? o.url],
        ['dcrImmutableId', o.dcrId],
        ['streamName', o.streamName],
      ]);
    case 'sumo-logic':
      return pick([['category', o.category]]);
  }
}

function list(v?: string): string[] | undefined {
  const items = v?.split(',').map(s => s.trim()).filter(Boolean);
  return items?.length ? items : undefined;
}

async function findStream(api: ApiClient, workspace: string, nameOrId: string): Promise<AuditStream> {
  const streams = await api.get<AuditStream[]>(`${workspaceBase(workspace)}/audit-streams`);
  const s = streams.find(x => x.id === nameOrId) ?? streams.find(x => x.name.toLowerCase() === nameOrId.toLowerCase());
  if (!s) throw new Error(`No audit stream "${nameOrId}". See: vaultic audit-streams list`);
  return s;
}

function lag(s: AuditStream): string {
  if (s.status === 'paused') return 'paused';
  if (s.lagSeconds == null) return '-';
  if (s.lagSeconds < 60) return 'up to date';
  if (s.lagSeconds < 3600) return `${Math.round(s.lagSeconds / 60)}m behind`;
  return `${Math.round(s.lagSeconds / 3600)}h behind`;
}

export async function auditStreamsListCommand() {
  const cfg = requireProjectConfig();
  const api = new ApiClient();
  const streams = await api.get<AuditStream[]>(`${workspaceBase(cfg.workspace)}/audit-streams`);
  if (streams.length === 0) {
    console.log('No audit streams. Add one with: vaultic audit-streams add --kind <kind> ...');
    return;
  }
  for (const s of streams) {
    const status = s.status === 'active' && s.consecutiveFailures > 0 ? 'retrying' : s.status;
    console.log(`${s.id}  ${s.name}  ${AUDIT_STREAM_KIND_LABELS[s.kind]}  ${status}  ${lag(s)}`);
    if (s.externalId) console.log(`    external ID: ${s.externalId}`);
    if (s.lastError) console.log(`    last error: ${s.lastError}`);
  }
}

export async function auditStreamsAddCommand(o: AddStreamOptions) {
  const cfg = requireProjectConfig();
  const api = new ApiClient();
  const kind = parseKind(o.kind);

  let credentials: Record<string, string> = {};
  if (o.credentialsFile) credentials = JSON.parse(readFileSync(o.credentialsFile, 'utf8')) as Record<string, string>;
  if (o.tokenStdin) {
    const field = STDIN_SECRET[kind];
    if (!field) throw new Error(`--token-stdin is not available for ${kind}; use --credentials-file`);
    const value = await readStdin();
    if (!value) throw new Error('Nothing on stdin');
    credentials[field] = value;
  }

  const filter = list(o.actions) || list(o.sources) ? { actions: list(o.actions), sources: list(o.sources) } : undefined;
  const res = await api.post<AuditStream & { signingSecret?: string }>(`${workspaceBase(cfg.workspace)}/audit-streams`, {
    name: o.name ?? AUDIT_STREAM_KIND_LABELS[kind],
    kind,
    config: buildConfig(kind, o),
    credentials,
    ...(filter ? { filter } : {}),
    privacy: {
      ip: o.ip ?? 'include',
      actorEmail: o.actorEmail !== false,
      workloadClaims: o.workloadClaims !== false,
    },
    startFrom: o.start ?? 'now',
  });
  console.log(`Created audit stream "${res.name}" (${res.id})`);
  if (res.signingSecret) {
    console.log(`Signing secret (shown once; verify x-vaultic-signature with it):\n${res.signingSecret}`);
  }
  if (res.externalId) console.log(`External ID for the role's trust policy (sts:ExternalId): ${res.externalId}`);
}

export async function auditStreamsTestCommand(nameOrId: string) {
  const cfg = requireProjectConfig();
  const api = new ApiClient();
  const s = await findStream(api, cfg.workspace, nameOrId);
  const r = await api.post<AuditStreamTestResult>(`${workspaceBase(cfg.workspace)}/audit-streams/${s.id}/test`, {});
  if (r.success) {
    console.log(`Test event delivered to "${s.name}"${r.statusCode ? ` (HTTP ${r.statusCode})` : ''} in ${r.durationMs} ms`);
  } else {
    console.error(`Test failed: ${r.error ?? 'unknown error'}`);
    process.exit(1);
  }
}

export async function auditStreamsReplayCommand(nameOrId: string, opts: { from: string }) {
  const cfg = requireProjectConfig();
  const api = new ApiClient();
  const s = await findStream(api, cfg.workspace, nameOrId);
  const from = opts.from === 'earliest' ? 'earliest' : new Date(opts.from).toISOString();
  if (from !== 'earliest' && Number.isNaN(Date.parse(opts.from))) throw new Error(`Not a date: ${opts.from}`);
  const r = await api.post<AuditStream & { oldestAvailable: string | null }>(
    `${workspaceBase(cfg.workspace)}/audit-streams/${s.id}/replay`,
    { from }
  );
  console.log(`"${r.name}" will resend events from ${from}${r.oldestAvailable ? ` (oldest retained: ${r.oldestAvailable})` : ''}`);
}

export async function auditStreamsPauseCommand(nameOrId: string, paused: boolean) {
  const cfg = requireProjectConfig();
  const api = new ApiClient();
  const s = await findStream(api, cfg.workspace, nameOrId);
  await api.patch(`${workspaceBase(cfg.workspace)}/audit-streams/${s.id}`, { paused });
  console.log(paused ? `Paused "${s.name}"` : `Resumed "${s.name}"`);
}

export async function auditStreamsDeliveriesCommand(nameOrId: string) {
  const cfg = requireProjectConfig();
  const api = new ApiClient();
  const s = await findStream(api, cfg.workspace, nameOrId);
  const rows = await api.get<AuditStreamDelivery[]>(`${workspaceBase(cfg.workspace)}/audit-streams/${s.id}/deliveries`);
  if (rows.length === 0) {
    console.log('No deliveries yet.');
    return;
  }
  for (const d of rows) {
    const result = d.success ? 'ok' : 'FAILED';
    console.log(
      `${d.createdAt}  ${result}  ${d.eventCount} event(s)${d.sequence != null ? `  batch ${d.sequence}` : ''}` +
        `${d.statusCode != null ? `  HTTP ${d.statusCode}` : ''}${d.error ? `  ${d.error}` : ''}`
    );
  }
}

export async function auditStreamsRemoveCommand(nameOrId: string) {
  const cfg = requireProjectConfig();
  const api = new ApiClient();
  const s = await findStream(api, cfg.workspace, nameOrId);
  await api.delete(`${workspaceBase(cfg.workspace)}/audit-streams/${s.id}`);
  console.log(`Removed audit stream "${s.name}"`);
}

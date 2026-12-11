import { readFileSync } from 'node:fs';
import readline from 'node:readline';
import type {
  CreateLeaseResponse,
  DynamicSecretConfig,
  DynamicSecretLease,
} from '../shared/index.js';
import { DYNAMIC_SECRET_PROVIDERS } from '../shared/index.js';
import { ApiClient } from '../lib/api.js';
import { requireProjectConfig, resolveEnvironment } from '../lib/project-config.js';
import { envBase } from '../lib/context.js';
import { renderBody } from '../lib/formats.js';

/**
 * `vaultic dynamic ...` — dynamic secrets (docs/feature/01-dynamic-secrets.md in the main repo):
 * a fresh, short-lived credential per lease, created and destroyed by the server (or its Gateway).
 */

function readStdin(): Promise<string> {
  return new Promise(resolve => {
    const rl = readline.createInterface({ input: process.stdin });
    const lines: string[] = [];
    rl.on('line', l => lines.push(l));
    rl.on('close', () => resolve(lines.join('\n')));
  });
}

function parseJson(text: string, label: string): Record<string, unknown> {
  try {
    const parsed = JSON.parse(text);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed as Record<string, unknown>;
  } catch {
    // fall through
  }
  throw new Error(`${label} must be a JSON object.`);
}

function formatTtl(seconds: number): string {
  if (seconds % 86_400 === 0) return `${seconds / 86_400}d`;
  if (seconds % 3600 === 0) return `${seconds / 3600}h`;
  if (seconds % 60 === 0) return `${seconds / 60}m`;
  return `${seconds}s`;
}

/** connectionString -> CONNECTION_STRING, accessKeyId -> ACCESS_KEY_ID */
function envName(prefix: string, field: string): string {
  return `${prefix}_${field.replace(/([a-z0-9])([A-Z])/g, '$1_$2').toUpperCase()}`;
}

export async function dynamicCreateCommand(
  key: string,
  opts: {
    env?: string;
    provider: string;
    settingsFile: string;
    rootFromStdin?: boolean;
    defaultTtl?: string;
    maxTtl?: string;
    maxLeases?: string;
  }
) {
  if (!(DYNAMIC_SECRET_PROVIDERS as readonly string[]).includes(opts.provider)) {
    throw new Error(`--provider must be one of: ${DYNAMIC_SECRET_PROVIDERS.join(', ')}`);
  }
  if (!opts.rootFromStdin) {
    throw new Error(
      'Pass the root credential as JSON on stdin with --root-from-stdin, e.g. ' +
        `echo '{"username":"vaultic_admin","password":"..."}' | vaultic dynamic create ...`
    );
  }
  const cfg = requireProjectConfig();
  const env = resolveEnvironment(opts.env);
  const settings = parseJson(readFileSync(opts.settingsFile, 'utf8'), `--settings-file ${opts.settingsFile}`);
  const rootCredential = parseJson(await readStdin(), 'Root credential on stdin');
  const maxActiveLeases = opts.maxLeases ? Number(opts.maxLeases) : undefined;
  if (maxActiveLeases !== undefined && (!Number.isInteger(maxActiveLeases) || maxActiveLeases < 1)) {
    throw new Error('--max-leases must be a positive integer.');
  }

  const api = new ApiClient();
  const created = await api.post<DynamicSecretConfig & { test: { summary: string } }>(`${envBase(cfg, env)}/dynamic-secrets`, {
    key,
    provider: opts.provider,
    settings,
    rootCredential,
    defaultTtl: opts.defaultTtl,
    maxTtl: opts.maxTtl,
    maxActiveLeases,
  });
  console.log(
    `Created dynamic secret ${created.key} (${created.provider}) in ${env}: ` +
      `default TTL ${formatTtl(created.defaultTtlSeconds)}, max ${formatTtl(created.maxTtlSeconds)}` +
      (created.gatewayName ? `, via gateway ${created.gatewayName}` : '')
  );
  console.log(`Connection test: ${created.test.summary}`);
}

export async function dynamicListCommand(opts: { env?: string; json?: boolean }) {
  const cfg = requireProjectConfig();
  const env = resolveEnvironment(opts.env);
  const configs = await new ApiClient().get<DynamicSecretConfig[]>(`${envBase(cfg, env)}/dynamic-secrets`);
  if (opts.json) {
    console.log(JSON.stringify(configs, null, 2));
    return;
  }
  if (configs.length === 0) {
    console.log(`No dynamic secrets in ${env}.`);
    return;
  }
  for (const c of configs) {
    const flags = [
      `ttl ${formatTtl(c.defaultTtlSeconds)}/${formatTtl(c.maxTtlSeconds)}`,
      `${c.activeLeases} active`,
      c.disabledAt ? 'disabled' : null,
      c.gatewayName ? `gateway ${c.gatewayName}` : null,
      c.lastError ? `last error: ${c.lastError}` : null,
    ].filter(Boolean);
    console.log(`${c.key}  ${c.provider}  ${flags.join('  ')}`);
  }
}

export async function dynamicLeaseCommand(
  key: string,
  opts: { env?: string; ttl?: string; consumer?: string; format?: string }
) {
  const format = opts.format ?? 'env';
  if (format !== 'env' && format !== 'json') throw new Error('--format must be "env" or "json".');
  const cfg = requireProjectConfig();
  const env = resolveEnvironment(opts.env);
  const lease = await new ApiClient().post<CreateLeaseResponse>(
    `${envBase(cfg, env)}/dynamic-secrets/${encodeURIComponent(key)}/leases`,
    { ttl: opts.ttl, consumer: opts.consumer }
  );
  if (format === 'json') {
    console.log(JSON.stringify(lease, null, 2));
    return;
  }
  const prefix = key.toUpperCase();
  const values = Object.fromEntries(Object.entries(lease.value).map(([k, v]) => [envName(prefix, k), v]));
  // Lease metadata on stderr so stdout stays a clean dotenv body for redirection/eval.
  console.error(`# lease ${lease.leaseId} (${lease.externalId}) expires ${lease.expiresAt}, renewable until ${lease.maxExpiresAt}`);
  process.stdout.write(renderBody(values, 'dotenv'));
}

export async function dynamicLeasesCommand(key: string, opts: { env?: string; all?: boolean; json?: boolean }) {
  const cfg = requireProjectConfig();
  const env = resolveEnvironment(opts.env);
  const leases = await new ApiClient().get<DynamicSecretLease[]>(
    `${envBase(cfg, env)}/dynamic-secrets/${encodeURIComponent(key)}/leases${opts.all ? '?status=all' : ''}`
  );
  if (opts.json) {
    console.log(JSON.stringify(leases, null, 2));
    return;
  }
  if (leases.length === 0) {
    console.log(opts.all ? 'No leases.' : 'No active leases (use --all to include revoked/expired).');
    return;
  }
  for (const l of leases) {
    const consumer = l.consumerIdentifier ? `  consumer=${l.consumerIdentifier}` : '';
    const error = l.lastError ? `  error=${l.lastError}` : '';
    console.log(`${l.id}  ${l.status}  ${l.externalId}  expires ${l.expiresAt}  by ${l.actorLabel}${consumer}${error}`);
  }
}

export async function dynamicRenewCommand(leaseId: string, opts: { env?: string; increment?: string }) {
  const cfg = requireProjectConfig();
  const env = resolveEnvironment(opts.env);
  const lease = await new ApiClient().post<DynamicSecretLease>(`${envBase(cfg, env)}/leases/${encodeURIComponent(leaseId)}/renew`, {
    increment: opts.increment,
  });
  const capped = lease.expiresAt === lease.maxExpiresAt ? ' (capped at the maximum TTL)' : '';
  console.log(`Renewed lease ${lease.id}: now expires ${lease.expiresAt}${capped}`);
}

export async function dynamicRevokeCommand(leaseId: string, opts: { env?: string }) {
  const cfg = requireProjectConfig();
  const env = resolveEnvironment(opts.env);
  const lease = await new ApiClient().delete<DynamicSecretLease>(`${envBase(cfg, env)}/leases/${encodeURIComponent(leaseId)}`);
  console.log(`Revoked lease ${lease.id} (${lease.externalId}): ${lease.status}`);
}

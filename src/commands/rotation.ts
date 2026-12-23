import { readFileSync } from 'node:fs';
import readline from 'node:readline';
import {
  formatRotationInterval,
  parseRotationInterval,
  parseDurationMs,
  type RotationConfig,
  type RotationProviderDescriptor,
  type RunRotationResponse,
} from '../shared/index.js';
import { ApiClient, ApiError } from '../lib/api.js';
import { requireProjectConfig, resolveEnvironment } from '../lib/project-config.js';
import { secretRef, type SecretRef } from '../lib/context.js';
import { fetchRotationProviders } from '../rotation/index.js';

/** Stored rotation configs and the provider catalog (docs/feature/10-more-rotation-providers.md). */

function readStdin(): Promise<string> {
  return new Promise(resolve => {
    const rl = readline.createInterface({ input: process.stdin });
    const lines: string[] = [];
    rl.on('line', l => lines.push(l));
    rl.on('close', () => resolve(lines.join('\n')));
  });
}

/**
 * `--option name=@stdin` reads the value from stdin (at most one option), and
 * `--option name=@file:<path>` from a file, so credentials stay out of argv and shell history.
 */
export async function resolveOptionValues(
  options: Record<string, string | undefined>,
  io: { readStdin: () => Promise<string>; readFile: (path: string) => string } = {
    readStdin,
    readFile: p => readFileSync(p, 'utf8'),
  }
): Promise<Record<string, string | undefined>> {
  const out: Record<string, string | undefined> = { ...options };
  const fromStdin = Object.entries(out).filter(([, v]) => v === '@stdin').map(([k]) => k);
  if (fromStdin.length > 1) {
    throw new Error(`Only one option can read from stdin (got ${fromStdin.join(', ')}).`);
  }
  for (const [k, v] of Object.entries(out)) {
    if (v === '@stdin') out[k] = (await io.readStdin()).replace(/\n$/, '');
    else if (v?.startsWith('@file:')) out[k] = io.readFile(v.slice('@file:'.length)).replace(/\n$/, '');
  }
  return out;
}

export function describeProvider(p: RotationProviderDescriptor): string {
  const caps = [
    p.supportsExecute ? null : 'retire only',
    p.previousCredential === 'retained'
      ? 'zero-downtime (old credential kept until retired)'
      : p.previousCredential === 'cutover'
        ? 'cutover (old credential dies immediately)'
        : p.previousCredential === 'depends'
          ? 'retained or cutover, decided per run'
          : null,
  ].filter(Boolean);
  const lines = [`${p.name} — ${p.displayName}${caps.length ? ` [${caps.join('; ')}]` : ''}`, `  ${p.description}`];
  lines.push(`  Value: ${p.valueFormat.kind}, e.g. ${p.valueFormat.example}`);
  for (const o of p.options) {
    const flags = [o.required ? 'required' : null, o.secret ? 'credential' : null, o.retireOnly ? 'retire only' : null]
      .filter(Boolean)
      .join(', ');
    lines.push(`  --option ${o.name}=…${flags ? ` (${flags})` : ''}  ${o.description}`);
  }
  if (p.maxIntervalMinutes) {
    lines.push(`  Schedule between every ${p.minIntervalMinutes}m and every ${p.maxIntervalMinutes}m.`);
  }
  return lines.join('\n');
}

export async function rotationProvidersCommand(opts: { json?: boolean }) {
  const api = new ApiClient();
  let providers: RotationProviderDescriptor[];
  try {
    providers = await fetchRotationProviders(api);
  } catch (e) {
    if (e instanceof ApiError && e.status === 404) {
      throw new Error('This server is too old to publish its rotation provider catalog. Upgrade the server.');
    }
    throw e;
  }
  if (opts.json) {
    console.log(JSON.stringify(providers, null, 2));
    return;
  }
  console.log(providers.map(describeProvider).join('\n\n'));
}

function refOf(key: string, env: string, folder: string | undefined): SecretRef {
  return secretRef(requireProjectConfig(), env, key, folder);
}

export function printRotationConfig(c: RotationConfig): void {
  const lines = [
    `${c.key}: ${c.provider}`,
    `  Schedule:     ${c.intervalMinutes ? `every ${formatRotationInterval(c.intervalMinutes)}` : 'manual only'}`,
    `  Auto-retire:  ${c.autoRetire ? `yes, ${formatRotationInterval(c.graceMinutes)} after each rotation` : 'no'}`,
  ];
  const opts = Object.entries(c.options);
  if (opts.length) lines.push(`  Options:      ${opts.map(([k, v]) => `${k}=${v}`).join(', ')}`);
  if (c.secretOptionsSet.length) lines.push(`  Credentials:  ${c.secretOptionsSet.join(', ')} (stored, write-only)`);
  if (c.cutoverAcknowledgedAt) lines.push(`  Cutover acknowledged at ${c.cutoverAcknowledgedAt}`);
  if (c.nextRunAt) lines.push(`  Next run:     ${c.nextRunAt}`);
  if (c.retireAt) lines.push(`  Retire due:   ${c.retireAt}`);
  if (c.lastRunAt) lines.push(`  Last run:     ${c.lastRunAt} (${c.lastStatus ?? 'unknown'})`);
  if (c.lastError) lines.push(`  Last error:   ${c.lastError}`);
  if (c.lastRetiredAt) lines.push(`  Last retired: ${c.lastRetiredAt}`);
  console.log(lines.join('\n'));
}

export interface RotationSetOptions {
  env?: string;
  path?: string;
  provider: string;
  option?: Record<string, string>;
  every?: string;
  grace?: string;
  autoRetire?: boolean;
  acknowledgeCutover?: boolean;
  json?: boolean;
}

/** Builds the PUT body from CLI flags. Exported for tests. */
export function buildRotationConfigBody(opts: RotationSetOptions, options: Record<string, string | undefined>) {
  const body: Record<string, unknown> = {
    provider: opts.provider,
    options: Object.fromEntries(Object.entries(options).filter(([, v]) => v !== undefined)),
    intervalMinutes: opts.every ? parseRotationInterval(opts.every) : null,
    autoRetire: Boolean(opts.autoRetire),
  };
  if (opts.grace) body.graceMinutes = Math.max(1, Math.round(parseDurationMs(opts.grace) / 60_000));
  if (opts.acknowledgeCutover) body.acknowledgeCutover = true;
  return body;
}

export async function secretsRotationSetCommand(key: string, opts: RotationSetOptions) {
  const env = resolveEnvironment(opts.env);
  const api = new ApiClient();
  const options = await resolveOptionValues(opts.option ?? {});
  let config: RotationConfig;
  try {
    config = await api.put<RotationConfig>(refOf(key, env, opts.path).url('/rotation-config'), buildRotationConfigBody(opts, options));
  } catch (e) {
    if (e instanceof ApiError && e.details?.code === 'cutover_acknowledgement_required') {
      throw new Error(`${e.message}\n(CLI: add --acknowledge-cutover)`);
    }
    throw e;
  }
  if (opts.json) {
    console.log(JSON.stringify(config, null, 2));
    return;
  }
  printRotationConfig(config);
}

export async function secretsRotationShowCommand(key: string, opts: { env?: string; path?: string; json?: boolean }) {
  const env = resolveEnvironment(opts.env);
  const config = await new ApiClient().get<RotationConfig>(refOf(key, env, opts.path).url('/rotation-config'));
  if (opts.json) {
    console.log(JSON.stringify(config, null, 2));
    return;
  }
  printRotationConfig(config);
}

export async function secretsRotationUnsetCommand(key: string, opts: { env?: string; path?: string }) {
  const env = resolveEnvironment(opts.env);
  const ref = refOf(key, env, opts.path);
  await new ApiClient().delete(ref.url('/rotation-config'));
  console.log(`Removed the rotation config of ${ref.name} in ${env} (stored credentials deleted).`);
}

export async function secretsRotationRunCommand(key: string, opts: { env?: string; path?: string; json?: boolean }) {
  const env = resolveEnvironment(opts.env);
  const ref = refOf(key, env, opts.path);
  const result = await new ApiClient().post<RunRotationResponse>(ref.url('/rotation-config/run'));
  if (opts.json) {
    console.log(JSON.stringify(result, null, 2));
    return;
  }
  console.log(result.summary);
  console.log(`Stored as v${result.version} of ${ref.name} in ${env}.`);
  if (result.previousCredential === 'cutover') {
    console.log('Warning: the previous credential stopped working when this ran.');
  } else if (result.retireAt) {
    console.log(`The previous credential will be retired automatically at ${result.retireAt} (once every known consumer has the new value).`);
  } else if (result.supportsRetire) {
    console.log(`The previous credential is still valid. Retire it once consumers have the new value:\n  vaultic secrets retire ${ref.name} --provider ${result.provider} -e ${env}`);
  }
}

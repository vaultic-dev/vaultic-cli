import readline from 'node:readline';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import prompts from 'prompts';
import type {
  SecretSummary,
  SecretRevealed,
  SecretVisibility,
  SecretType,
  UpdateSecretMetadataRequest,
  SearchSecretsByValueResponse,
  SecretValidationReport,
  NormalizeSecretRequest,
  SecretConsumersResponse,
  SecretDependentsResponse,
  UnusedSecretsResponse,
  BulkDeleteUnusedSecretsResponse,
  BlastRadius,
} from '../shared/index.js';
import {
  parseDurationMs,
  RESTRICTED_PLACEHOLDER,
  SECRET_TYPES,
  DEFAULT_UNUSED_SECRET_DAYS,
} from '../shared/index.js';
import { ApiClient } from '../lib/api.js';
import {
  requireProjectConfig,
  resolveEnvironment,
} from '../lib/project-config.js';
import {
  envBase,
  folderSelection,
  nameOf,
  parseFolder,
  query,
  resolveFolder,
  secretRef,
  workspaceBase,
  type SecretRef,
} from '../lib/context.js';
import { EnvironmentSource, type OfflineOptions } from '../lib/environment-source.js';
import { secretLifecycleStatus } from '../lib/secret-lifecycle.js';
import { getRotationPlugin } from '../rotation/index.js';
import { resolveOptionValues } from './rotation.js';
import { assertNoGeneratorFlags, buildGeneratorSpec, rotationGenerate, type GeneratorFlags } from './generate.js';
import { renderTemplate } from '../lib/template.js';

function readStdin(): Promise<string> {
  return new Promise(resolve => {
    const rl = readline.createInterface({ input: process.stdin });
    const lines: string[] = [];
    rl.on('line', l => lines.push(l));
    rl.on('close', () => resolve(lines.join('\n')));
  });
}

/** Interactive prompt used when `secrets set <key>` is run in a TTY with no value: reads
 *  lines until one containing only ".", so the secret never appears in shell history/argv. */
function readInteractiveValue(): Promise<string> {
  console.log('Enter your secret value');
  console.log('When finished, type a newline followed by a period');
  console.log("Run 'vaultic secrets set --help' for more information");
  console.log('———————————————————— START INPUT ————————————————————');
  return new Promise(resolve => {
    const rl = readline.createInterface({
      input: process.stdin,
      output: process.stdout,
      terminal: true,
    });
    const lines: string[] = [];
    rl.on('line', l => {
      if (l === '.') {
        rl.close();
        return;
      }
      lines.push(l);
    });
    rl.on('close', () => {
      console.log('————————————————————— END INPUT —————————————————————');
      resolve(lines.join('\n'));
    });
  });
}

function annotate(s: {
  inheritedFrom?: string | null;
  hasPersonalOverride?: boolean;
  isReference?: boolean;
  importedFrom?: { environmentSlug: string; path: string } | null;
  expiresAt?: string | null;
  rotationReminderIntervalDays?: number | null;
  lastRotatedAt?: string | null;
}): string {
  const tags: string[] = [];
  if (s.inheritedFrom) tags.push(`inherited from ${s.inheritedFrom}`);
  if (s.importedFrom) tags.push(`imported from ${s.importedFrom.environmentSlug}:${s.importedFrom.path}`);
  if (s.hasPersonalOverride) tags.push('personal override active');
  if (s.isReference) tags.push('reference');
  const { expiry, rotationDue } = secretLifecycleStatus(s);
  if (expiry === 'expired') tags.push(`EXPIRED ${s.expiresAt}`);
  else if (expiry === 'expiring') tags.push(`expiring ${s.expiresAt}`);
  if (rotationDue) {
    tags.push(`rotation overdue (every ${s.rotationReminderIntervalDays}d)`);
  }
  return tags.length ? `  (${tags.join(', ')})` : '';
}

/** `--type database-url` -> `"DATABASE_URL"` — the CLI accepts the friendlier kebab-case spelling
 *  used in docs/features/secret-value-validators.md; the wire/shared enum is upper-snake. */
function parseSecretTypeArg(raw: string): SecretType {
  const upper = raw.toUpperCase().replace(/-/g, '_') as SecretType;
  if (!SECRET_TYPES.includes(upper)) {
    throw new Error(
      `Invalid --type "${raw}" — expected one of: ${SECRET_TYPES.map((t) => t.toLowerCase().replace(/_/g, '-')).join(', ')}`
    );
  }
  return upper;
}

function parseVisibility(raw: string): SecretVisibility {
  const v = raw.toLowerCase();
  if (v !== 'masked' && v !== 'unmasked' && v !== 'restricted') {
    throw new Error(
      `Invalid --visibility "${raw}" — expected masked, unmasked, or restricted.`
    );
  }
  return v;
}

/** Builds the expiresAt/rotationReminderIntervalDays/visibility patch (if any) from `secrets
 *  set`'s --expires-in/--expires-at/--remind-every/--clear-expiry/--clear-remind/--visibility
 *  flags. Returns undefined when none of those flags were passed, so callers can tell "no
 *  metadata change" apart from "clear everything". */
export function buildExpiryMetadata(opts: {
  expiresIn?: string;
  expiresAt?: string;
  remindEvery?: string;
  clearExpiry?: boolean;
  clearRemind?: boolean;
  visibility?: string;
  type?: string;
  enforce?: boolean;
  clearType?: boolean;
}): UpdateSecretMetadataRequest | undefined {
  const meta: UpdateSecretMetadataRequest = {};
  let any = false;

  if (opts.visibility !== undefined) {
    meta.visibility = parseVisibility(opts.visibility);
    any = true;
  }

  if (opts.clearType) {
    meta.type = 'STRING';
    any = true;
  } else if (opts.type !== undefined) {
    meta.type = parseSecretTypeArg(opts.type);
    any = true;
  }
  if (opts.enforce !== undefined) {
    meta.enforceValidation = opts.enforce;
    any = true;
  }

  if (opts.clearExpiry) {
    meta.expiresAt = null;
    any = true;
  } else if (opts.expiresAt) {
    const parsed = new Date(opts.expiresAt);
    if (Number.isNaN(parsed.getTime())) {
      throw new Error(`Invalid --expires-at date: "${opts.expiresAt}"`);
    }
    meta.expiresAt = parsed.toISOString();
    any = true;
  } else if (opts.expiresIn) {
    meta.expiresAt = new Date(
      Date.now() + parseDurationMs(opts.expiresIn)
    ).toISOString();
    any = true;
  }

  if (opts.clearRemind) {
    meta.rotationReminderIntervalDays = null;
    any = true;
  } else if (opts.remindEvery) {
    meta.rotationReminderIntervalDays = Math.max(
      1,
      Math.round(parseDurationMs(opts.remindEvery) / 86_400_000)
    );
    any = true;
  }

  return any ? meta : undefined;
}

function describeMetadata(
  secret: Pick<
    SecretSummary,
    'expiresAt' | 'rotationReminderIntervalDays' | 'visibility'
  >
): string {
  const parts: string[] = [];
  if (secret.visibility && secret.visibility !== 'masked')
    parts.push(secret.visibility);
  if (secret.expiresAt) parts.push(`expires ${secret.expiresAt}`);
  if (secret.rotationReminderIntervalDays)
    parts.push(`remind every ${secret.rotationReminderIntervalDays}d`);
  return parts.length ? ` (${parts.join(', ')})` : '';
}

/** For --json output: turns "field omitted" (a restricted secret withholding its value — see
 *  helpers.ts's visibilityFields on the server) into an explicit `null` rather than a missing
 *  key, so scripts can reliably check `=== null` instead of `"value" in obj`. */
function jsonSafe<T extends { maskedValue?: string; value?: string }>(
  s: T
): Record<string, unknown> {
  return { ...s, maskedValue: s.maskedValue ?? null, value: s.value ?? null };
}

/** Table-mode display string for a secret row: the real value when unmasked, the masked
 *  placeholder otherwise, or RESTRICTED_PLACEHOLDER when the server withheld it entirely. */
function displayValue(
  s: Pick<SecretSummary, 'maskedValue' | 'value' | 'restricted'>
): string {
  if (s.restricted) return RESTRICTED_PLACEHOLDER;
  return s.value ?? s.maskedValue ?? RESTRICTED_PLACEHOLDER;
}

export async function secretsListCommand(opts: {
  env?: string;
  path?: string;
  recursive?: boolean;
  reveal?: boolean;
  json?: boolean;
}) {
  const cfg = requireProjectConfig();
  const env = resolveEnvironment(opts.env);
  const api = new ApiClient();
  const secrets = await api.get<SecretSummary[]>(
    `${envBase(cfg, env)}/secrets${query({ path: resolveFolder(cfg, opts.path), recursive: opts.recursive })}`
  );

  if (opts.reveal) {
    // Restricted secrets 403 on /reveal for a logged-in session — skip the call for those
    // rather than letting one row's rejection abort the whole listing.
    const revealed = await Promise.all(
      secrets.map(
        async (s): Promise<SecretSummary | SecretRevealed> =>
          s.restricted
            ? s
            : api.post<SecretRevealed>(
                secretRef(cfg, env, s.key, s.folderPath ?? '/').url('/reveal')
              )
      )
    );
    if (opts.json) {
      console.log(JSON.stringify(revealed.map(jsonSafe), null, 2));
      return;
    }
    for (const s of revealed)
      console.log(`${nameOf(s)}=${displayValue(s)}${annotate(s)}`);
    return;
  }

  if (opts.json) {
    console.log(JSON.stringify(secrets.map(jsonSafe), null, 2));
    return;
  }
  for (const s of secrets)
    console.log(`${nameOf(s)}=${displayValue(s)}${annotate(s)}`);
}

export async function secretsGetCommand(
  key: string,
  opts: { env?: string; path?: string; reveal?: boolean; json?: boolean; previous?: boolean }
) {
  const cfg = requireProjectConfig();
  const env = resolveEnvironment(opts.env);
  const api = new ApiClient();
  const ref = secretRef(cfg, env, key, opts.path);
  const params = { previous: opts.previous };
  // Restricted secrets 403 on /reveal for a logged-in session — that's the server's own clear
  // "only service tokens can reveal this" message, so let it propagate as-is rather than
  // wrapping it (see wrap()'s error handling in index.ts).
  const secret = opts.reveal
    ? await api.post<SecretRevealed>(
        ref.url('/reveal', params)
      )
    : await api.get<SecretSummary>(
        ref.url('', params)
      );

  if (opts.json) {
    console.log(JSON.stringify(jsonSafe(secret), null, 2));
    return;
  }
  console.log(displayValue(secret));
}

/** "12 minutes ago" / "3 days ago" — used by the blast-radius prompt and `secrets consumers`. */
function relativeTime(iso: string): string {
  const sec = Math.round((Date.now() - new Date(iso).getTime()) / 1000);
  if (sec < 60) return 'just now';
  const min = Math.round(sec / 60);
  if (min < 60) return `${min} minute${min === 1 ? '' : 's'} ago`;
  const hr = Math.round(min / 60);
  if (hr < 24) return `${hr} hour${hr === 1 ? '' : 's'} ago`;
  const day = Math.round(hr / 24);
  return `${day} day${day === 1 ? '' : 's'} ago`;
}

/**
 * docs/features/secret-usage-attribution.md's confirmation step, wired into both `secrets
 * rotate` and `secrets delete`: fetches the target's blast radius and prints it, then prompts
 * unless `--yes` was passed (for CI). Skipped entirely — no fetch failure, no prompt — when the
 * blast radius is completely empty, so a secret nobody uses and nothing references stays a
 * one-step operation. Best-effort: a failed blast-radius lookup never blocks the action itself,
 * it just means the caller proceeds without a warning it would have otherwise gotten.
 *
 * Returns whether the caller should proceed.
 */
async function confirmBlastRadius(
  api: ApiClient,
  ref: SecretRef,
  env: string,
  opts: { yes?: boolean }
): Promise<boolean> {
  let blastRadius: BlastRadius;
  try {
    blastRadius = await api.get<BlastRadius>(ref.url('/blast-radius'));
  } catch {
    return true;
  }

  const hasDependents = blastRadius.dependents.length > 0;
  const hasConsumers = blastRadius.consumerCount > 0;
  const hasCloudSync = blastRadius.cloudSyncTargets.length > 0;
  if (!hasDependents && !hasConsumers && !hasCloudSync) return true;

  console.log(`\n  Blast radius for ${ref.name} (${env}):`);
  if (hasDependents) {
    console.log(
      `    ${blastRadius.dependents.length} secret${blastRadius.dependents.length === 1 ? '' : 's'} interpolate it:  ` +
        blastRadius.dependents.map(nameOf).join(', ')
    );
  }
  if (hasConsumers) {
    console.log(
      `    ${blastRadius.consumerCount} consumer${blastRadius.consumerCount === 1 ? '' : 's'} in the last 7 days:`
    );
    for (const c of blastRadius.recentConsumers) {
      console.log(`      ${c.actorType.padEnd(8)} ${c.actorLabel.padEnd(20)} last read ${relativeTime(c.lastSeenAt)}`);
    }
  }
  if (hasCloudSync) {
    console.log(
      `    ${blastRadius.cloudSyncTargets.length} cloud sync target${blastRadius.cloudSyncTargets.length === 1 ? '' : 's'}: ` +
        `${blastRadius.cloudSyncTargets.join(', ')} (${env})`
    );
  }
  console.log('');

  if (opts.yes) return true;
  const { proceed } = await prompts({
    type: 'confirm',
    name: 'proceed',
    message: 'Continue?',
    initial: false,
  });
  return !!proceed;
}

export interface SecretsRotateOptions extends GeneratorFlags {
  /** `--generate [kind]`: true without a kind */
  generate?: string | true;
  env?: string;
  path?: string;
  fromFile?: string;
  grace?: string;
  provider?: string;
  role?: string;
  adminConnString?: string;
  newPassword?: string;
  /** provider-specific options beyond the common role/adminConnString/newPassword trio, e.g.
   *  `--option host=% --option endpoint=https://...` — collected by repeated `--option k=v`. */
  option?: Record<string, string>;
  /** suppress the blast-radius confirmation prompt (docs/features/secret-usage-attribution.md)
   *  — for CI. */
  yes?: boolean;
}

/**
 * Assembles the provider-specific option bag from the common named flags plus any `--option
 * k=v` pairs. `--option` covers whatever a provider needs beyond the common trio (e.g.
 * `--option host=%` for mysql, `--option endpoint=...` for generic-webhook); the named flags
 * win on key collision since they're the explicitly-documented, common-case path.
 *
 * Shared by rotate and retire so a rotation and its retirement can't disagree about which
 * account they're targeting — passing `--role` to one and not the other would otherwise leave
 * the wrong credential live.
 */
async function providerOptions(opts: {
  role?: string;
  adminConnString?: string;
  newPassword?: string;
  option?: Record<string, string>;
}): Promise<Record<string, string | undefined>> {
  const options: Record<string, string | undefined> = { ...opts.option };
  if (opts.role !== undefined) options.role = opts.role;
  if (opts.adminConnString !== undefined) options.adminConnString = opts.adminConnString;
  if (opts.newPassword !== undefined) options.newPassword = opts.newPassword;
  // `--option adminKey=@stdin` / `=@file:<path>` keep credentials out of argv.
  return resolveOptionValues(options);
}

export async function secretsRotateCommand(
  key: string,
  value: string | undefined,
  opts: SecretsRotateOptions
) {
  const cfg = requireProjectConfig();
  const env = resolveEnvironment(opts.env);
  const api = new ApiClient();
  const ref = secretRef(cfg, env, key, opts.path);
  if (!opts.generate) assertNoGeneratorFlags(opts);
  else if (value !== undefined || opts.fromFile || opts.provider) {
    throw new Error("Don't combine --generate with a value, --from-file or --provider.");
  }
  const generate = opts.generate && rotationGenerate(opts.generate, opts);

  // Before anything else — including a `--provider` plugin, which can itself mutate the target
  // system's credentials — so a declined confirmation never lets a side effect through first.
  if (!(await confirmBlastRadius(api, ref, env, opts))) {
    console.log('Aborted.');
    return;
  }

  let resolvedValue = value;
  let previousCredential: 'retained' | 'cutover' | undefined;

  if (opts.provider) {
    if (value !== undefined) {
      throw new Error(
        `Don't pass both a value and --provider — the plugin computes the new value itself.`
      );
    }
    const plugin = getRotationPlugin(opts.provider);
    const result = await plugin.rotate({
      key: ref.key,
      options: await providerOptions(opts),
      api,
      envBase: envBase(cfg, env),
      query: query({ path: ref.path }),
    });
    console.log(result.summary);
    previousCredential = result.previousCredential;
    resolvedValue = result.newValue;
  } else if (opts.fromFile) {
    const { readFileSync } = await import('node:fs');
    resolvedValue = readFileSync(opts.fromFile, 'utf8').replace(/\n$/, '');
  } else if (value === '-') {
    resolvedValue = await readStdin();
  }

  if (resolvedValue === undefined && !generate) {
    throw new Error(
      "Provide a new value, use --generate, --from-file <path>, --provider <name>, or pass '-' to read from stdin."
    );
  }

  const secret = await api.post<SecretSummary & Partial<{ warnings: string[] }>>(
    ref.url('/rotate'),
    {
      ...(generate ? { generate } : { value: resolvedValue }),
      graceWindow: opts.grace,
    }
  );
  printPolicyWarnings(secret.warnings);
  console.log(
    `Rotated ${ref.name} in ${env} (now v${secret.version}). ` +
      (opts.grace
        ? `Previous value fetchable via 'vaultic secrets get ${ref.name} --previous' until ${secret.rotationGraceUntil}.`
        : `Previous value fetchable indefinitely via 'vaultic secrets get ${ref.name} --previous' (no --grace given).`)
  );

  // The grace window governs what Vaultic serves, not whether the old credential still works —
  // so say which of those two just happened. Silent when the server didn't report it (older
  // server): unknown is not the same as cutover, and guessing would be the wrong warning.
  if (previousCredential === 'cutover') {
    console.log(
      `\nWarning: the ${opts.provider} provider rotates by cutover — the previous credential ` +
        `stopped working the moment this ran. Consumers that haven't re-read ${ref.name} yet are ` +
        `already failing; the grace window only keeps serving a credential the target rejects.`
    );
  } else if (previousCredential === 'retained') {
    console.log(
      `\nThe previous credential is still valid. Once every consumer has picked up the new ` +
        `value, invalidate it:\n  vaultic secrets retire ${ref.name} --provider ${opts.provider} -e ${env}`
    );
  }
}

export interface SecretsRetireOptions {
  env?: string;
  path?: string;
  provider: string;
  role?: string;
  adminConnString?: string;
  option?: Record<string, string>;
  /** retire even though a known consumer hasn't confirmed the new value */
  force?: boolean;
}

/**
 * `vaultic secrets retire KEY --provider mysql` — phase two of provider-assisted rotation.
 *
 * Deliberately a separate command rather than a `rotate --retire` flag: it takes no value, no
 * `--grace`, and no blast-radius prompt (it removes an *outgoing* credential rather than
 * changing what consumers resolve), so folding it into `rotate` would mean a flag that
 * invalidates most of that command's surface.
 *
 * There is no timer for this. Vaultic can't see how long consumers cache a secret — the
 * Kubernetes operator's `refreshIntervalSeconds` alone defaults to 60 and varies per resource —
 * so only the operator knows when the window has actually closed.
 */
export async function secretsRetireCommand(
  key: string,
  opts: SecretsRetireOptions
) {
  const cfg = requireProjectConfig();
  const env = resolveEnvironment(opts.env);
  const api = new ApiClient();

  const ref = secretRef(cfg, env, key, opts.path);
  const plugin = getRotationPlugin(opts.provider);
  if (!plugin.retire) {
    throw new Error(
      `The ${opts.provider} plugin doesn't support retirement.`
    );
  }

  const result = await plugin.retire({
    key: ref.key,
    options: await providerOptions(opts),
    api,
    envBase: envBase(cfg, env),
    query: query({ path: ref.path }),
    force: opts.force,
  });
  console.log(result.summary);
  console.log(
    `Retired the previous credential for ${ref.name} in ${env}. ` +
      `'vaultic secrets get ${ref.name} --previous' now returns 410 Gone.`
  );
}

export interface SecretsSetOptions extends GeneratorFlags {
  /** `--generate [kind]`: true without a kind */
  generate?: string | true;
  env?: string;
  path?: string;
  fromFile?: string;
  expiresIn?: string;
  expiresAt?: string;
  remindEvery?: string;
  clearExpiry?: boolean;
  clearRemind?: boolean;
  visibility?: string;
  /** docs/features/secret-value-validators.md — kebab-case, e.g. "database-url". */
  type?: string;
  enforce?: boolean;
  clearType?: boolean;
}

export async function secretsSetCommand(
  key: string,
  value: string | undefined,
  opts: SecretsSetOptions
) {
  const cfg = requireProjectConfig();
  const env = resolveEnvironment(opts.env);
  const api = new ApiClient();
  const ref = secretRef(cfg, env, key, opts.path);
  if (!opts.generate) assertNoGeneratorFlags(opts);
  else if (value !== undefined || opts.fromFile) {
    throw new Error("Don't combine --generate with a value or --from-file.");
  }
  const generate = opts.generate && buildGeneratorSpec(opts.generate, opts);

  let resolvedValue = value;
  if (opts.fromFile) {
    const { readFileSync } = await import('node:fs');
    resolvedValue = readFileSync(opts.fromFile, 'utf8').replace(/\n$/, '');
  } else if (value === '-') {
    resolvedValue = await readStdin();
  }

  const metadata = buildExpiryMetadata(opts);

  if (resolvedValue === undefined && !metadata && !generate) {
    if (process.stdin.isTTY) {
      resolvedValue = await readInteractiveValue();
    } else {
      resolvedValue = await readStdin();
      // Guards against silently setting an empty secret when a script forgets the value and
      // stdin isn't actually piped from anything (e.g. inherited from /dev/null in CI).
      if (resolvedValue === '') {
        throw new Error(
          'No value provided and no input received on stdin. Pipe a value in, use --from-file <path>, or set ' +
            '--expires-in/--expires-at/--remind-every/--clear-expiry/--clear-remind to update metadata only.'
        );
      }
    }
  }

  if (resolvedValue === undefined && !generate) {
    if (!metadata) {
      throw new Error(
        "Provide a value, use --from-file <path>, pass '-' to read from stdin, or set " +
          '--expires-in/--expires-at/--remind-every/--clear-expiry/--clear-remind to update metadata only.'
      );
    }
    const secret = await api.patch<SecretSummary & Partial<{ warnings: string[] }>>(
      ref.url('/metadata'),
      metadata
    );
    console.log(`Updated ${ref.name} in ${env}${describeMetadata(secret)}`);
    printPolicyWarnings(secret.warnings);
    return;
  }

  const secret = await api.post<
    SecretSummary & Partial<{ proposalId: string; status: 'pending'; warnings: string[] }>
  >(`${envBase(cfg, env)}/secrets${query({ path: ref.path })}`, {
    key: ref.key,
    ...(generate ? { generate } : { value: resolvedValue }),
    ...metadata,
  });
  // The server folds keys to UPPER_SNAKE_CASE (SecretKeySchema) before storing them, so echo the
  // normalized form when it differs from what was typed rather than silently using it underneath.
  const normalizedNote =
    secret.key && secret.key !== ref.key ? ` (normalized from "${ref.key}")` : '';
  const name = nameOf({ key: secret.key, folderPath: ref.path });
  if (secret.status === 'pending') {
    console.log(
      `"${env}" is locked — proposed change for ${name}${normalizedNote} (proposal ${secret.proposalId}), awaiting approval.`
    );
    printPolicyWarnings(secret.warnings);
    return;
  }
  console.log(
    `${generate ? 'Generated' : 'Set'} ${name}${normalizedNote} in ${env} (v${secret.version})${describeMetadata(secret)}`
  );
  printPolicyWarnings(secret.warnings);
}

/** `WARN`-mode policy violations (docs/features/Implemented/policy-as-code.md) print to stderr
 *  and never change the exit code — a `BLOCK` violation instead surfaces as the request's own
 *  422 ApiError, handled by the CLI's normal error path (message printed, non-zero exit), so
 *  there's nothing extra to do for that case here. */
function printPolicyWarnings(warnings: string[] | undefined) {
  for (const w of warnings ?? []) console.error(`warning: ${w}`);
}

/**
 * `vaultic secrets validate -e production` — the adoption entry point for
 * docs/features/secret-value-validators.md: reports every current secret's content-validation
 * issues against its own declared type, without changing anything. Warnings print to stderr and
 * exit 0; when at least one `error`-severity issue was found, exits non-zero (via the thrown
 * generic error path) with the issue list — that's the "found problems" signal `vaultic secrets
 * validate` is meant to give scripts/CI, distinct from a `PolicyBlocked`/`ValidationBlocked` 422
 * (nothing here was actually written, so there's no HTTP error to surface).
 */
export async function secretsValidateCommand(opts: { env?: string; json?: boolean }) {
  const cfg = requireProjectConfig();
  const env = resolveEnvironment(opts.env);
  const api = new ApiClient();
  const report = await api.post<SecretValidationReport>(`${envBase(cfg, env)}/secrets/validate`);

  if (opts.json) {
    console.log(JSON.stringify(report, null, 2));
  } else {
    let issueCount = 0;
    for (const entry of report.results) {
      for (const issue of entry.issues) {
        issueCount++;
        console.log(`${nameOf(entry)}  [${issue.severity}] ${issue.code}: ${issue.message}`);
      }
    }
    console.log(
      issueCount === 0
        ? `No validation issues found across ${report.results.length} secret(s) in "${env}".`
        : `${issueCount} issue(s) across ${report.results.length} secret(s) in "${env}".`
    );
  }

  const hasErrors = report.results.some((e) => e.issues.some((i) => i.severity === 'error'));
  if (hasErrors) process.exitCode = 1;
}

/** `vaultic secrets normalize KEY -e production --fix trim` — applies one safe auto-fix and
 *  writes a new version. Explicit, never automatic (see the design doc's "Auto-fix" section). */
export async function secretsNormalizeCommand(key: string, opts: { env?: string; path?: string; fix: string }) {
  const cfg = requireProjectConfig();
  const env = resolveEnvironment(opts.env);
  const api = new ApiClient();

  const ref = secretRef(cfg, env, key, opts.path);
  const fix = opts.fix as NormalizeSecretRequest['fix'];
  if (!['trim', 'normalize_newlines', 'strip_bom'].includes(fix)) {
    throw new Error(`Invalid --fix "${opts.fix}" — expected trim, normalize_newlines, or strip_bom.`);
  }

  const result = await api.post<{ changed: boolean; version: number }>(
    ref.url('/normalize'),
    { fix }
  );
  console.log(
    result.changed
      ? `Normalized ${ref.name} in ${env} (now v${result.version}).`
      : `${ref.name} in ${env} already satisfies "${fix}" — nothing to change.`
  );
}

export async function secretsDeleteCommand(
  key: string,
  opts: { env?: string; path?: string; yes?: boolean }
) {
  const cfg = requireProjectConfig();
  const env = resolveEnvironment(opts.env);
  const api = new ApiClient();
  const ref = secretRef(cfg, env, key, opts.path);
  if (!(await confirmBlastRadius(api, ref, env, opts))) {
    console.log('Aborted.');
    return;
  }
  const result = await api.delete<
    { proposalId?: string; status?: 'pending' } | undefined
  >(ref.url());
  if (result?.status === 'pending') {
    console.log(
      `"${env}" is locked — proposed deletion of ${ref.name} (proposal ${result.proposalId}), awaiting approval.`
    );
    return;
  }
  console.log(`Deleted ${ref.name} from ${env}`);
}

export async function secretsHistoryCommand(
  key: string,
  opts: { env?: string; path?: string; reveal?: boolean }
) {
  const cfg = requireProjectConfig();
  const env = resolveEnvironment(opts.env);
  const api = new ApiClient();
  const versions = await api.get<
    Array<{
      version: number;
      changeType: string;
      createdAt: string;
      value?: string;
    }>
  >(
    secretRef(cfg, env, key, opts.path).url('/history', { reveal: opts.reveal })
  );
  for (const v of versions) {
    console.log(
      `v${v.version}  ${v.changeType}  ${v.createdAt}${v.value !== undefined ? `  ${v.value}` : ''}`
    );
  }
}

export async function secretsRollbackCommand(
  key: string,
  opts: { env?: string; path?: string; version: string }
) {
  const cfg = requireProjectConfig();
  const env = resolveEnvironment(opts.env);
  const api = new ApiClient();
  const ref = secretRef(cfg, env, key, opts.path);
  const secret = await api.post<SecretSummary>(
    ref.url('/rollback'),
    {
      version: Number(opts.version),
    }
  );
  console.log(
    `Rolled back ${ref.name} to v${opts.version} (now v${secret.version})`
  );
}

/** `rename OLD NEW`, `rename KEY --new-path /db` (a move), or both at once. */
export async function secretsRenameCommand(
  oldKey: string,
  newKey: string | undefined,
  opts: { env?: string; path?: string; newPath?: string }
) {
  if (newKey === undefined && opts.newPath === undefined)
    throw new Error('Give a new key, --new-path <folder>, or both.');
  const cfg = requireProjectConfig();
  const env = resolveEnvironment(opts.env);
  const api = new ApiClient();
  const ref = secretRef(cfg, env, oldKey, opts.path);
  const newPath = opts.newPath === undefined ? undefined : parseFolder(opts.newPath);
  const result = await api.post<{ key?: string } | undefined>(ref.url('/rename'), { newKey, newPath });
  const to = nameOf({ key: result?.key ?? newKey ?? ref.key, folderPath: newPath ?? ref.path });
  console.log(`Renamed ${ref.name} -> ${to} in ${env}`);
}

export async function secretsOverrideSetCommand(
  key: string,
  value: string | undefined,
  opts: { env?: string; path?: string; fromFile?: string }
) {
  const cfg = requireProjectConfig();
  const env = resolveEnvironment(opts.env);
  const api = new ApiClient();

  let resolvedValue = value;
  if (opts.fromFile) {
    const { readFileSync } = await import('node:fs');
    resolvedValue = readFileSync(opts.fromFile, 'utf8').replace(/\n$/, '');
  } else if (value === '-') {
    resolvedValue = await readStdin();
  }
  if (resolvedValue === undefined) {
    throw new Error(
      "Provide a value, use --from-file <path>, or pass '-' to read from stdin."
    );
  }

  const ref = secretRef(cfg, env, key, opts.path);
  await api.put(ref.url('/override'), {
    value: resolvedValue,
  });
  console.log(
    `Set personal override for ${ref.name} in ${env} (visible only to you)`
  );
}

export async function secretsOverrideClearCommand(
  key: string,
  opts: { env?: string; path?: string }
) {
  const cfg = requireProjectConfig();
  const env = resolveEnvironment(opts.env);
  const api = new ApiClient();
  const ref = secretRef(cfg, env, key, opts.path);
  await api.delete(ref.url('/override'));
  console.log(`Cleared personal override for ${ref.name} in ${env}`);
}

export interface SecretsSubstituteOptions extends OfflineOptions {
  env?: string;
  path?: string;
  recursive?: boolean;
  flatten?: boolean;
  output?: string;
}

/**
 * `vaultic secrets substitute [template]`: render a template file (or stdin) against this
 * environment's secrets — see docs/features/secret-injection-templates.md and lib/template.ts.
 */
export async function secretsSubstituteCommand(
  templatePath: string | undefined,
  opts: SecretsSubstituteOptions
) {
  if (templatePath && !existsSync(templatePath)) {
    throw new Error(`Template file not found: ${templatePath}`);
  }
  const cfg = requireProjectConfig();
  const env = resolveEnvironment(opts.env);
  const api = new ApiClient();

  const source = templatePath
    ? readFileSync(templatePath, 'utf8')
    : await readStdin();
  const { values: secrets } = await new EnvironmentSource(api, cfg, env, "substitute", opts, folderSelection(cfg, opts)).load();
  const rendered = renderTemplate(source, secrets);

  if (opts.output) {
    writeFileSync(opts.output, rendered);
    console.error(
      `Rendered ${templatePath ?? 'stdin'} -> ${opts.output} for environment "${env}"`
    );
    return;
  }
  process.stdout.write(rendered);
}

export interface SecretsSearchByValueOptions {
  fromFile?: string;
  json?: boolean;
}

/**
 * `vaultic secrets search-by-value [value]`: workspace-wide (not env-scoped, unlike every other
 * `secrets` subcommand — a value can live in any project/environment), finds secrets whose
 * *current* value exactly matches. The server never decrypts anything to answer this — it
 * hashes the supplied value with a keyed HMAC and compares against an indexed column (see
 * `docs/features/search-secrets-by-value.md`) — but the value still has to reach the server as
 * plaintext to be hashed, so it's always sent as a POST body, never a CLI flag that'd land in
 * shell history; use '-' or --from-file the same way `secrets set` does.
 */
export async function secretsSearchByValueCommand(
  value: string | undefined,
  opts: SecretsSearchByValueOptions
) {
  const cfg = requireProjectConfig();
  const api = new ApiClient();

  let resolvedValue = value;
  if (opts.fromFile) {
    const { readFileSync } = await import('node:fs');
    resolvedValue = readFileSync(opts.fromFile, 'utf8').replace(/\n$/, '');
  } else if (value === '-') {
    resolvedValue = await readStdin();
  }
  if (resolvedValue === undefined) {
    throw new Error(
      "Provide a value to search for, use --from-file <path>, or pass '-' to read from stdin."
    );
  }

  const result = await api.post<SearchSecretsByValueResponse>(
    `${workspaceBase(cfg.workspace)}/secrets-health/search-by-value`,
    {
      value: resolvedValue,
    }
  );

  if (opts.json) {
    console.log(JSON.stringify(result, null, 2));
    return;
  }

  if (result.matches.length === 0) {
    console.log('No secrets in this workspace currently have that value.');
  } else {
    for (const m of result.matches) {
      console.log(`${m.projectSlug}/${m.environmentSlug}  ${nameOf(m)}`);
    }
  }
  if (result.incomplete) {
    console.log(
      "\nNote: some secrets haven't been indexed for value search yet and were excluded from these results."
    );
  }
}

// ---------- Secret usage attribution (docs/features/secret-usage-attribution.md) ----------

/** `vaultic secrets consumers KEY -e production` — "who actually uses this?": every distinct
 *  actor (user, service token, federated workload) that has read or revealed it. */
export async function secretsConsumersCommand(
  key: string,
  opts: { env?: string; path?: string; json?: boolean }
) {
  const cfg = requireProjectConfig();
  const env = resolveEnvironment(opts.env);
  const api = new ApiClient();
  const ref = secretRef(cfg, env, key, opts.path);
  const result = await api.get<SecretConsumersResponse>(
    ref.url('/consumers')
  );

  if (opts.json) {
    console.log(JSON.stringify(result, null, 2));
    return;
  }
  if (result.consumers.length === 0) {
    console.log(`Nobody has read ${ref.name} through Vaultic yet.`);
    return;
  }
  for (const c of result.consumers) {
    console.log(
      `${c.actorType.padEnd(8)} ${c.actorLabel.padEnd(30)} last read ${relativeTime(c.lastSeenAt)}  ` +
        `(${c.readCount} read${c.readCount === 1 ? '' : 's'}, ${c.revealCount} reveal${c.revealCount === 1 ? '' : 's'})`
    );
  }
}

/** `vaultic secrets dependents KEY -e production` — "what breaks if I rotate this?" (reference
 *  half; see `secrets consumers` for the actor half): every secret elsewhere in the workspace
 *  whose value transitively resolves back to this one. Indentation reflects depth. */
export async function secretsDependentsCommand(
  key: string,
  opts: { env?: string; path?: string; json?: boolean }
) {
  const cfg = requireProjectConfig();
  const env = resolveEnvironment(opts.env);
  const api = new ApiClient();
  const ref = secretRef(cfg, env, key, opts.path);
  const result = await api.get<SecretDependentsResponse>(
    ref.url('/dependents')
  );

  if (opts.json) {
    console.log(JSON.stringify(result, null, 2));
    return;
  }
  if (result.dependents.length === 0) {
    console.log(`No secret currently depends on ${ref.name}, directly or transitively.`);
    return;
  }
  for (const d of result.dependents) {
    console.log(
      `${'  '.repeat(d.depth - 1)}${d.projectSlug}/${d.environmentSlug}  ${nameOf(d)}  (${d.referenceText})`
    );
  }
  if (result.incomplete) {
    console.log('\nNote: some restricted secrets were skipped — results may be incomplete.');
  }
}

export interface SecretsUnusedOptions {
  days?: string;
  json?: boolean;
  /** bulk-move every listed secret to trash (restorable for 30 days — same trash every other
   *  delete path uses, never a hard delete). */
  delete?: boolean;
  yes?: boolean;
}

/** `vaultic secrets unused --days 90 [--delete]` — workspace-wide (not env-scoped, like
 *  `search-by-value`): secrets nobody has *read* in `--days`, the inverse of (and more useful
 *  than) staleness. Requires the one-off per-workspace usage backfill to have finished — see
 *  `UnusedSecretsResponse.collectingSince`'s doc comment — otherwise prints a "still collecting"
 *  notice instead of a (misleadingly empty-looking) result. */
export async function secretsUnusedCommand(opts: SecretsUnusedOptions) {
  const cfg = requireProjectConfig();
  const api = new ApiClient();
  const days = opts.days ? Number(opts.days) : DEFAULT_UNUSED_SECRET_DAYS;
  const result = await api.get<UnusedSecretsResponse>(
    `${workspaceBase(cfg.workspace)}/secrets-health/unused?days=${days}`
  );

  if (opts.json && !opts.delete) {
    console.log(JSON.stringify(result, null, 2));
    return;
  }

  if (!result.collectingSince) {
    console.log(
      'Vaultic is still seeding usage history for this workspace from existing audit records — try again shortly.'
    );
    return;
  }

  if (result.secrets.length === 0) {
    console.log(`Every secret has been read within the last ${days} days.`);
    return;
  }

  for (const s of result.secrets) {
    console.log(
      `${s.projectSlug}/${s.environmentSlug}  ${nameOf(s)}  ` +
        `${s.lastReadAt ? `last read ${s.lastReadAt}` : 'never read'}${s.bulkOnly ? '  (bulk only)' : ''}`
    );
  }

  if (!opts.delete) return;

  console.log(`\n${result.secrets.length} secret(s) will be moved to trash (restorable for 30 days).`);
  if (!opts.yes) {
    const { proceed } = await prompts({
      type: 'confirm',
      name: 'proceed',
      message: `Move ${result.secrets.length} secret(s) to trash?`,
      initial: false,
    });
    if (!proceed) {
      console.log('Aborted.');
      return;
    }
  }

  const deleteResult = await api.post<BulkDeleteUnusedSecretsResponse>(
    `${workspaceBase(cfg.workspace)}/secrets-health/unused/delete`,
    {
      items: result.secrets.map((s) => ({
        projectSlug: s.projectSlug,
        environmentSlug: s.environmentSlug,
        key: s.key,
        folderPath: s.folderPath,
      })),
    }
  );
  console.log(
    `Moved ${deleteResult.deleted.length} to trash` +
      (deleteResult.skipped.length > 0 ? `, skipped ${deleteResult.skipped.length}` : '') +
      '.'
  );
}

import {
  GeneratorSpecSchema,
  KEYPAIR_ALGORITHMS,
  KEYPAIR_FORMATS,
  generateValue,
  type GeneratorSpec,
  type GeneratorSpecInput,
  type SecretSummary,
} from '../shared/index.js';
import { ApiClient } from '../lib/api.js';
import { envBase, query, secretRef } from '../lib/context.js';
import { requireProjectConfig, resolveEnvironment } from '../lib/project-config.js';
import { buildExpiryMetadata } from './secrets.js';

/** Generated values (docs/feature/18-value-generator.md). With `secrets set|rotate --generate` the
 *  server makes the value and it never reaches this machine; `vaultic generate` makes one here. */

export interface GeneratorFlags {
  length?: string;
  bytes?: string;
  exclude?: string;
  /** false with --no-symbols */
  symbols?: boolean;
}

export const GENERATOR_KINDS = ['password', 'alnum', 'hex', 'base64', 'base64url', 'uuid', 'aes-128', 'aes-256'] as const;

const FLAGS_BY_KIND: Record<string, (keyof GeneratorFlags)[]> = {
  password: ['length', 'exclude', 'symbols'],
  alnum: ['length'],
  hex: ['bytes'],
  base64: ['bytes'],
  base64url: ['bytes'],
};

const given = (flags: GeneratorFlags) =>
  (['length', 'bytes', 'exclude', 'symbols'] as const).filter((f) => (f === 'symbols' ? flags.symbols === false : flags[f] !== undefined));
const flagName = (f: keyof GeneratorFlags) => (f === 'symbols' ? '--no-symbols' : `--${f}`);

/** Turns `--generate <kind>` and its flags into rules. Without a kind it's a password. */
export function buildGeneratorSpec(kind: string | true, flags: GeneratorFlags): GeneratorSpec {
  const name = kind === true ? 'password' : kind;
  if (!(GENERATOR_KINDS as readonly string[]).includes(name)) {
    throw new Error(`Can't generate "${name}". Use one of: ${GENERATOR_KINDS.join(', ')}.`);
  }
  for (const flag of given(flags)) {
    if (!FLAGS_BY_KIND[name]?.includes(flag)) throw new Error(`${flagName(flag)} doesn't apply to ${name}.`);
  }
  const length = flags.length === undefined ? undefined : Number(flags.length);
  const bytes = flags.bytes === undefined ? undefined : Number(flags.bytes);
  const inputs: Record<string, GeneratorSpecInput> = {
    password: { kind: 'password', length, exclude: flags.exclude, symbols: flags.symbols },
    alnum: { kind: 'alphanumeric', length },
    hex: { kind: 'hex', bytes },
    base64: { kind: 'base64', bytes },
    base64url: { kind: 'base64', bytes, urlSafe: true, padding: false },
    uuid: { kind: 'uuid' },
    'aes-128': { kind: 'symmetric_key', algorithm: 'aes-128' },
    'aes-256': { kind: 'symmetric_key', algorithm: 'aes-256' },
  };
  const parsed = GeneratorSpecSchema.safeParse(inputs[name]);
  if (!parsed.success) {
    const issue = parsed.error.issues[0]!;
    throw new Error(issue.path.length ? `--${issue.path.join('.')}: ${issue.message}` : issue.message);
  }
  return parsed.data;
}

/** For rotate: a bare `--generate` reuses the rules stored on the secret. */
export function rotationGenerate(kind: string | true, flags: GeneratorFlags): GeneratorSpec | true {
  return kind === true && given(flags).length === 0 ? true : buildGeneratorSpec(kind, flags);
}

export function assertNoGeneratorFlags(flags: GeneratorFlags): void {
  const [flag] = given(flags);
  if (flag) throw new Error(`${flagName(flag)} only works with --generate.`);
}

export function generateCommand(kind: string, flags: GeneratorFlags): void {
  process.stdout.write(generateValue(buildGeneratorSpec(kind, flags)));
  // No newline when piped, so the value arrives exactly as generated.
  if (process.stdout.isTTY) process.stdout.write('\n');
}

export interface KeypairOptions {
  env?: string;
  path?: string;
  algorithm: string;
  format: string;
  rotate?: boolean;
  grace?: string;
  visibility?: string;
  expiresIn?: string;
  expiresAt?: string;
  remindEvery?: string;
  tag?: string[];
}

export async function secretsKeypairCommand(privateKey: string, publicKey: string, opts: KeypairOptions): Promise<void> {
  for (const [flag, value, allowed] of [
    ['--algorithm', opts.algorithm, KEYPAIR_ALGORITHMS],
    ['--format', opts.format, KEYPAIR_FORMATS],
  ] as const) {
    if (!(allowed as readonly string[]).includes(value)) throw new Error(`${flag} must be one of: ${allowed.join(', ')}.`);
  }
  if (opts.grace && !opts.rotate) throw new Error('--grace only works with --rotate.');
  const cfg = requireProjectConfig();
  const env = resolveEnvironment(opts.env);
  const priv = secretRef(cfg, env, privateKey, opts.path);
  const pub = secretRef(cfg, env, publicKey, opts.path);
  if (priv.path !== pub.path) throw new Error('Both keys must be in the same folder.');

  const res = await new ApiClient().post<{
    privateKey: SecretSummary;
    publicKey: SecretSummary;
    publicKeyValue: string;
    warnings?: string[];
  }>(`${envBase(cfg, env)}/secrets/generate-keypair${query({ path: priv.path })}`, {
    privateKey: priv.key,
    publicKey: pub.key,
    algorithm: opts.algorithm,
    format: opts.format,
    rotate: opts.rotate,
    graceWindow: opts.grace,
    tags: opts.tag?.length ? opts.tag : undefined,
    ...buildExpiryMetadata(opts),
  });
  for (const w of res.warnings ?? []) console.error(`warning: ${w}`);
  // On stderr, so stdout is just the public key and can be piped.
  console.error(
    `${opts.rotate ? 'Rotated' : 'Created'} ${res.privateKey.key} (v${res.privateKey.version}) and ` +
      `${res.publicKey.key} (v${res.publicKey.version}) in ${env}. Public key:`
  );
  console.log(res.publicKeyValue);
}

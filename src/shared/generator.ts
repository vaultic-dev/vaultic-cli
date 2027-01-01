import { z } from 'zod';
import type { SecretType } from './validators.js';

/**
 * Secret value generator: see docs/feature/18-value-generator.md. Isomorphic like validators.ts,
 * so the server, the web form and `vaultic generate` all produce values from the same rules.
 * Randomness only ever comes from `crypto.getRandomValues`. Key pairs are server-only
 * (packages/server/src/lib/keypair.ts); just their wire schema lives here.
 */

const LOWER = 'abcdefghijklmnopqrstuvwxyz';
const UPPER = LOWER.toUpperCase();
const DIGITS = '0123456789';
/** No quotes, backslash, backtick, `$`, `#`, `&`, brackets or spaces: those get re-interpreted by
 *  shells, .env files and YAML, or could spell a `${...}` secret reference. */
export const DEFAULT_SYMBOLS = '!@%^*-_=+.,:?~';

const SymbolSetSchema = z
  .string()
  .max(64)
  .regex(/^[!-/:-@[-`{-~]+$/, 'must only contain ASCII punctuation');

export const GeneratorSpecSchema = z
  .discriminatedUnion('kind', [
    z.object({
      kind: z.literal('password'),
      length: z.number().int().min(8).max(4096).default(32),
      lower: z.boolean().default(true),
      upper: z.boolean().default(true),
      digits: z.boolean().default(true),
      symbols: z.boolean().default(true),
      /** replaces DEFAULT_SYMBOLS */
      symbolSet: SymbolSetSchema.optional(),
      /** characters never used, e.g. "O0Il1" */
      exclude: z
        .string()
        .max(94)
        .regex(/^[!-~]*$/, 'must only contain printable ASCII characters')
        .optional(),
      /** at least one character of every enabled class */
      requireEachClass: z.boolean().default(true),
    }),
    z.object({ kind: z.literal('alphanumeric'), length: z.number().int().min(8).max(4096).default(32) }),
    z.object({ kind: z.literal('hex'), bytes: z.number().int().min(16).max(512).default(32) }),
    z.object({
      kind: z.literal('base64'),
      bytes: z.number().int().min(16).max(512).default(32),
      urlSafe: z.boolean().default(false),
      padding: z.boolean().default(true),
    }),
    z.object({ kind: z.literal('uuid') }),
    z.object({
      kind: z.literal('symmetric_key'),
      algorithm: z.enum(['aes-128', 'aes-256']).default('aes-256'),
      encoding: z.enum(['base64', 'hex']).default('base64'),
    }),
  ])
  .superRefine((spec, ctx) => {
    if (spec.kind !== 'password') return;
    const classes = passwordClasses(spec);
    if (classes.length === 0) ctx.addIssue({ code: 'custom', message: 'Enable at least one kind of character' });
    else if (classes.some((c) => c.length === 0)) {
      ctx.addIssue({ code: 'custom', path: ['exclude'], message: 'This leaves no character in one of the enabled kinds' });
    } else if (new Set(classes.join('')).size < 2) {
      ctx.addIssue({ code: 'custom', message: 'At least 2 different characters must be possible' });
    }
  });
export type GeneratorSpec = z.output<typeof GeneratorSpecSchema>;
export type GeneratorSpecInput = z.input<typeof GeneratorSpecSchema>;
export type GeneratorKind = GeneratorSpec['kind'];

type PasswordSpec = Extract<GeneratorSpec, { kind: 'password' }>;

function passwordClasses(spec: PasswordSpec): string[] {
  const excluded = new Set(spec.exclude ?? '');
  return [
    spec.lower ? LOWER : null,
    spec.upper ? UPPER : null,
    spec.digits ? DIGITS : null,
    spec.symbols ? (spec.symbolSet ?? DEFAULT_SYMBOLS) : null,
  ]
    .filter((set): set is string => set !== null)
    .map((set) => [...new Set(set)].filter((ch) => !excluded.has(ch)).join(''));
}

/** Uniform picks from `charset` (at most 256 characters). Bytes past the largest multiple of its
 *  size are thrown away, because a plain modulo would favour the first characters. */
function randomChars(charset: string, length: number): string {
  const limit = 256 - (256 % charset.length);
  const buffer = new Uint8Array(1024);
  let out = '';
  while (out.length < length) {
    crypto.getRandomValues(buffer);
    for (const byte of buffer) {
      if (byte < limit) out += charset[byte % charset.length];
      if (out.length === length) break;
    }
  }
  return out;
}

const randomBytes = (length: number) => crypto.getRandomValues(new Uint8Array(length));
const toHex = (bytes: Uint8Array) => Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
const toBase64 = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes));

/** Generates a fresh value. `spec` must already be parsed by GeneratorSpecSchema. */
export function generateValue(spec: GeneratorSpec): string {
  switch (spec.kind) {
    case 'password': {
      const classes = passwordClasses(spec);
      const charset = [...new Set(classes.join(''))].join('');
      // Redrawing the whole value, rather than patching in a missing character, keeps every
      // acceptable value equally likely.
      for (;;) {
        const value = randomChars(charset, spec.length);
        if (spec.requireEachClass && !classes.every((set) => [...set].some((ch) => value.includes(ch)))) continue;
        // A custom symbol set can contain `$`, `{` and `}`: never emit a secret reference.
        if (value.includes('${')) continue;
        return value;
      }
    }
    case 'alphanumeric':
      return randomChars(LOWER + UPPER + DIGITS, spec.length);
    case 'hex':
      return toHex(randomBytes(spec.bytes));
    case 'base64': {
      let value = toBase64(randomBytes(spec.bytes));
      if (spec.urlSafe) value = value.replace(/\+/g, '-').replace(/\//g, '_');
      return spec.padding ? value : value.replace(/=+$/, '');
    }
    case 'uuid': {
      const bytes = randomBytes(16);
      bytes[6] = (bytes[6]! & 0x0f) | 0x40;
      bytes[8] = (bytes[8]! & 0x3f) | 0x80;
      return toHex(bytes).replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/, '$1-$2-$3-$4-$5');
    }
    case 'symmetric_key': {
      const bytes = randomBytes(spec.algorithm === 'aes-128' ? 16 : 32);
      return spec.encoding === 'hex' ? toHex(bytes) : toBase64(bytes);
    }
  }
}

/** How hard the value is to guess, in bits: from the rules, not from looking at one value. */
export function generatorEntropyBits(spec: GeneratorSpec): number {
  switch (spec.kind) {
    case 'password':
      return Math.floor(spec.length * Math.log2(new Set(passwordClasses(spec).join('')).size));
    case 'alphanumeric':
      return Math.floor(spec.length * Math.log2(62));
    case 'hex':
    case 'base64':
      return spec.bytes * 8;
    case 'uuid':
      return 122;
    case 'symmetric_key':
      return spec.algorithm === 'aes-128' ? 128 : 256;
  }
}

/** From here on a generated value is exempt from the `min_value_entropy` policy rule, which
 *  judges a value by its own characters and so rejects, say, every hex key at 4.5 bits/char.
 *  Short or narrow rules (an 8-digit PIN) stay below it and are judged like a typed value. */
export const STRONG_ENTROPY_BITS = 64;

/** The SecretType a new secret gets when its value is generated and no type was asked for. */
export function generatedSecretType(spec: GeneratorSpec): SecretType {
  switch (spec.kind) {
    case 'hex':
      return 'HEX';
    case 'base64':
      return spec.urlSafe || !spec.padding ? 'STRING' : 'BASE64';
    case 'uuid':
      return 'UUID';
    case 'symmetric_key':
      return spec.encoding === 'hex' ? 'HEX' : 'BASE64';
    default:
      return 'STRING';
  }
}

// ---------- Key pairs ----------

export const KEYPAIR_ALGORITHMS = ['ed25519', 'ecdsa-p256', 'rsa-2048', 'rsa-4096'] as const;
export type KeypairAlgorithm = (typeof KEYPAIR_ALGORITHMS)[number];
export const KEYPAIR_FORMATS = ['pem', 'openssh'] as const;
export type KeypairFormat = (typeof KEYPAIR_FORMATS)[number];

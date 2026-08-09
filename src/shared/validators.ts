import { z } from 'zod';

/**
 * Typed Secrets & Value Validators — see docs/features/secret-value-validators.md. Pure,
 * isomorphic (no Node/browser-only APIs) so the server, web bundle, and CLI all run the exact
 * same check — a value that passes here client-side and then fails server-side is a bug users
 * will not forgive. Deliberately format-only: never checks whether a credential *works* (see the
 * design doc's Non-goals).
 *
 * This is additive to the existing `typeHint` field (`SecretTypeHintSchema` above) — `typeHint`
 * drives *input rendering* (single-line vs. textarea) and predates this feature; `SecretType`
 * here drives *content validation*. They're kept separate rather than merged: `typeHint` values
 * like "multiline"/"number" have no content-validation meaning, and collapsing the two would
 * either lose that rendering signal or force validation-irrelevant values into the validator's
 * enum.
 */

export const SecretTypeSchema = z.enum([
  'STRING',
  'URL',
  'DATABASE_URL',
  'JSON',
  'BASE64',
  'JWT',
  'PEM_CERTIFICATE',
  'PEM_PRIVATE_KEY',
  'SSH_PRIVATE_KEY',
  'EMAIL',
  'INTEGER',
  'BOOLEAN',
  'UUID',
  'HEX',
]);
export type SecretType = z.infer<typeof SecretTypeSchema>;
export const SECRET_TYPES = SecretTypeSchema.options;

/** Human-readable label + one-line description per type, for the web UI's type dropdown and
 *  generated docs — kept here so both stay in sync with the enum above. */
export const SECRET_TYPE_INFO: Record<SecretType, { label: string; description: string }> = {
  STRING: { label: 'String', description: 'No content validation — universal hygiene checks only.' },
  URL: { label: 'URL', description: 'A well-formed URL with a scheme and host.' },
  DATABASE_URL: { label: 'Database URL', description: 'A connection string — scheme, host, and properly encoded credentials.' },
  JSON: { label: 'JSON', description: 'Parseable JSON (e.g. a service-account key file).' },
  BASE64: { label: 'Base64', description: 'Valid base64-encoded data.' },
  JWT: { label: 'JWT', description: 'A three-segment JSON Web Token with valid header/payload JSON.' },
  PEM_CERTIFICATE: { label: 'PEM Certificate', description: 'A PEM-encoded X.509 certificate.' },
  PEM_PRIVATE_KEY: { label: 'PEM Private Key', description: 'A PEM-encoded private key (RSA/EC/PKCS8).' },
  SSH_PRIVATE_KEY: { label: 'SSH Private Key', description: 'An OpenSSH-format private key.' },
  EMAIL: { label: 'Email', description: 'A well-formed email address.' },
  INTEGER: { label: 'Integer', description: 'A whole number.' },
  BOOLEAN: { label: 'Boolean', description: '"true" or "false" (also accepts yes/no/1/0).' },
  UUID: { label: 'UUID', description: 'A standard UUID (v1-v5).' },
  HEX: { label: 'Hex', description: 'Hexadecimal-encoded data.' },
};

export interface ValidationFix {
  kind: 'trim' | 'normalize_newlines' | 'strip_bom';
  description: string;
}

export interface ValidationIssue {
  severity: 'error' | 'warning';
  /** Stable machine-readable code, e.g. "trailing_whitespace", "invalid_pem",
   *  "test_key_in_production" — never localized, safe to test against and to key UI copy off of. */
  code: string;
  message: string;
  /** A safe, non-leaking suggestion — e.g. "trim trailing whitespace" — never the value itself. */
  fix?: ValidationFix;
}

export const ValidationIssueSchema = z.object({
  severity: z.enum(['error', 'warning']),
  code: z.string(),
  message: z.string(),
  fix: z
    .object({
      kind: z.enum(['trim', 'normalize_newlines', 'strip_bom']),
      description: z.string(),
    })
    .optional(),
});

export interface ValidateSecretContext {
  environmentName: string;
  key: string;
}

// ---------- Universal hygiene checks (run for every type, including STRING) ----------

const BOM = '﻿';
/** Zero-width and other invisible/confusable characters that render as nothing (or as a plain
 *  space) but change the byte content — the classic "value looks right, string comparison
 *  fails" bug. Smart quotes are included because a value pasted from a chat client / word
 *  processor auto-replaces straight quotes with these, which then fails to parse as JSON/shell. */
const CONFUSABLE_CHARS: Record<string, string> = {
  '​': 'zero-width space',
  '‌': 'zero-width non-joiner',
  '‍': 'zero-width joiner',
  '⁠': 'word joiner',
  ' ': 'non-breaking space',
  '‘': 'curly single quote (‘)',
  '’': 'curly single quote (’)',
  '“': 'curly double quote (“)',
  '”': 'curly double quote (”)',
  '–': 'en dash',
  '—': 'em dash',
  '…': 'ellipsis character (…)',
};

function checkHygiene(value: string): ValidationIssue[] {
  const issues: ValidationIssue[] = [];

  if (value.startsWith(BOM)) {
    issues.push({
      severity: 'warning',
      code: 'bom',
      message: 'Value starts with a UTF-8 byte-order-mark character.',
      fix: { kind: 'strip_bom', description: 'strip the leading BOM character' },
    });
  }

  const withoutBom = value.startsWith(BOM) ? value.slice(1) : value;
  const leadingWs = withoutBom.length - withoutBom.trimStart().length;
  const trailingWs = withoutBom.length - withoutBom.trimEnd().length;
  if (leadingWs > 0) {
    issues.push({
      severity: 'warning',
      code: 'leading_whitespace',
      message: `Value has ${leadingWs} leading whitespace character(s).`,
      fix: { kind: 'trim', description: 'trim leading whitespace' },
    });
  }
  if (trailingWs > 0) {
    issues.push({
      severity: 'warning',
      code: 'trailing_whitespace',
      message: `Value has ${trailingWs} trailing whitespace character(s).`,
      fix: { kind: 'trim', description: 'trim trailing whitespace' },
    });
  }

  if (value.includes('\r')) {
    issues.push({
      severity: 'warning',
      code: 'crlf_line_endings',
      message: 'Value contains Windows-style (CRLF) line endings.',
      fix: { kind: 'normalize_newlines', description: 'normalize to LF line endings' },
    });
  }

  const foundConfusables = new Set<string>();
  for (const ch of value) {
    const label = CONFUSABLE_CHARS[ch];
    if (label) foundConfusables.add(label);
  }
  if (foundConfusables.size > 0) {
    issues.push({
      severity: 'warning',
      code: 'unicode_confusable',
      message: `Value contains character(s) that look like plain ASCII but aren't: ${Array.from(foundConfusables).join(', ')}.`,
    });
  }

  return issues;
}

/** Trims whitespace/BOM for the leading/trailing-whitespace and BOM checks above, so `normalize`
 *  operates on the same "content" the type-specific validators below see — a value with trailing
 *  whitespace shouldn't also fail e.g. `invalid_json` just because of the whitespace. */
function stripHygieneNoise(value: string): string {
  const withoutBom = value.startsWith(BOM) ? value.slice(1) : value;
  return withoutBom.trim();
}

// ---------- Auto-fix ----------

/** Applies one safe, named fix — used by `POST .../secrets/:key/normalize`. Never applied
 *  automatically; the caller must ask for it explicitly by `kind`. */
export function normalizeSecretValue(value: string, kind: ValidationFix['kind']): string {
  switch (kind) {
    case 'strip_bom':
      return value.startsWith(BOM) ? value.slice(1) : value;
    case 'trim':
      return value.trim();
    case 'normalize_newlines':
      return value.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  }
}

// ---------- Type-specific validators ----------

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const HEX_REGEX = /^[0-9a-f]+$/i;
const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const BASE64_REGEX = /^[A-Za-z0-9+/]*={0,2}$/;
const BASE64URL_SEGMENT_REGEX = /^[A-Za-z0-9_-]+$/;
const INTEGER_REGEX = /^-?\d+$/;
const BOOLEAN_VALUES = new Set(['true', 'false', 'yes', 'no', '1', '0']);

function looksLikeValidBase64(value: string): boolean {
  return value.length > 0 && value.length % 4 === 0 && BASE64_REGEX.test(value);
}

/** Decodes a base64url segment (JWT header/payload) into a UTF-8 string, tolerating missing
 *  padding — throws on malformed input, which callers treat as "not a valid JWT segment". Never
 *  used to surface the decoded content in an error message (see the module doc comment). */
function decodeBase64UrlToUtf8(segment: string): string {
  const base64 = segment.replace(/-/g, '+').replace(/_/g, '/').padEnd(Math.ceil(segment.length / 4) * 4, '=');
  if (typeof atob === 'function') {
    const binary = atob(base64);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  }
  // Node without a global atob (older runtimes) — Buffer is always available there.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return (globalThis as any).Buffer.from(base64, 'base64').toString('utf8');
}

const PEM_HEADER_REGEX = /^-----BEGIN ([A-Z0-9 ]+)-----\r?\n([\s\S]*?)\r?\n-----END ([A-Z0-9 ]+)-----\r?\n?$/;

/** Header/footer match + base64 body only — deliberately never parses the DER structure or
 *  extracts any field, so this file stays free of a DER/ASN.1 dependency and (per the design
 *  doc) never has the opportunity to log or echo any part of a key. `expectedLabels` narrows
 *  which BEGIN/END label(s) count as valid for this type (e.g. a certificate must say
 *  "CERTIFICATE", not "PRIVATE KEY"). */
function validatePem(value: string, expectedLabels: string[], typeName: string): ValidationIssue[] {
  const trimmed = stripHygieneNoise(value);
  const match = PEM_HEADER_REGEX.exec(trimmed);
  if (!match) {
    return [{ severity: 'error', code: 'invalid_pem', message: `Value is not a well-formed PEM block (expected a ${typeName}).` }];
  }
  const [, beginLabel, body, endLabel] = match;
  if (beginLabel !== endLabel) {
    return [{ severity: 'error', code: 'invalid_pem', message: 'PEM BEGIN and END labels do not match.' }];
  }
  if (!expectedLabels.some((l) => beginLabel === l)) {
    return [
      {
        severity: 'error',
        code: 'invalid_pem',
        message: `Value is a PEM block labeled "${beginLabel}", not a ${typeName}.`,
      },
    ];
  }
  const bodyCompact = body.replace(/\s+/g, '');
  if (!looksLikeValidBase64(bodyCompact)) {
    return [{ severity: 'error', code: 'invalid_pem', message: 'PEM body does not decode as base64.' }];
  }
  return [];
}

function validateDatabaseUrl(value: string): ValidationIssue[] {
  const trimmed = stripHygieneNoise(value);
  const schemeMatch = /^([a-zA-Z][a-zA-Z0-9+.-]*):\/\//.exec(trimmed);
  if (!schemeMatch) {
    return [{ severity: 'error', code: 'missing_scheme', message: 'Database URL is missing a scheme (e.g. "postgres://").' }];
  }

  const rest = trimmed.slice(schemeMatch[0].length);
  const authority = rest.split(/[/?#]/)[0];
  if (!authority) {
    return [{ severity: 'error', code: 'missing_host', message: 'Database URL is missing a host.' }];
  }

  const atCount = (authority.match(/@/g) ?? []).length;
  if (atCount > 1) {
    return [
      {
        severity: 'error',
        code: 'unencoded_credential_char',
        message: 'Database URL credentials contain an unencoded "@" — percent-encode it (%40) or the host will be parsed incorrectly.',
      },
    ];
  }

  const hostPart = atCount === 1 ? authority.slice(authority.lastIndexOf('@') + 1) : authority;
  if (!hostPart) {
    return [{ severity: 'error', code: 'missing_host', message: 'Database URL is missing a host.' }];
  }
  if (atCount === 1) {
    const credentials = authority.slice(0, authority.lastIndexOf('@'));
    const colonCount = (credentials.match(/:/g) ?? []).length;
    if (colonCount > 1) {
      return [
        {
          severity: 'error',
          code: 'unencoded_credential_char',
          message: 'Database URL password contains an unencoded ":" — percent-encode it (%3A) or the password will be parsed incorrectly.',
        },
      ];
    }
  }

  return [];
}

function validateJwt(value: string): ValidationIssue[] {
  const trimmed = stripHygieneNoise(value);
  const parts = trimmed.split('.');
  if (parts.length !== 3 || parts.some((p) => p.length === 0)) {
    return [{ severity: 'error', code: 'invalid_jwt', message: 'JWT must have three non-empty, dot-separated segments.' }];
  }
  if (!parts.every((p) => BASE64URL_SEGMENT_REGEX.test(p))) {
    return [{ severity: 'error', code: 'invalid_jwt', message: 'JWT segments must be base64url-encoded.' }];
  }
  for (const [i, label] of [
    [0, 'header'],
    [1, 'payload'],
  ] as const) {
    try {
      const decoded = decodeBase64UrlToUtf8(parts[i]);
      JSON.parse(decoded);
    } catch {
      return [{ severity: 'error', code: 'invalid_jwt', message: `JWT ${label} does not decode to valid JSON.` }];
    }
  }
  return [];
}

function validateByType(type: SecretType, value: string): ValidationIssue[] {
  const trimmed = stripHygieneNoise(value);
  switch (type) {
    case 'STRING':
      return [];
    case 'URL': {
      try {
        // eslint-disable-next-line no-new
        new URL(trimmed);
        return [];
      } catch {
        return [{ severity: 'error', code: 'invalid_url', message: 'Value is not a well-formed URL.' }];
      }
    }
    case 'DATABASE_URL':
      return validateDatabaseUrl(trimmed);
    case 'JSON': {
      try {
        JSON.parse(trimmed);
        return [];
      } catch {
        return [{ severity: 'error', code: 'invalid_json', message: 'Value is not valid JSON.' }];
      }
    }
    case 'BASE64':
      return looksLikeValidBase64(trimmed)
        ? []
        : [{ severity: 'error', code: 'invalid_base64', message: 'Value is not valid base64 (unexpected character or wrong padding length).' }];
    case 'JWT':
      return validateJwt(trimmed);
    case 'PEM_CERTIFICATE':
      return validatePem(trimmed, ['CERTIFICATE', 'X509 CERTIFICATE', 'TRUSTED CERTIFICATE'], 'PEM certificate');
    case 'PEM_PRIVATE_KEY':
      return validatePem(trimmed, ['PRIVATE KEY', 'RSA PRIVATE KEY', 'EC PRIVATE KEY', 'ENCRYPTED PRIVATE KEY', 'DSA PRIVATE KEY'], 'PEM private key');
    case 'SSH_PRIVATE_KEY':
      return validatePem(trimmed, ['OPENSSH PRIVATE KEY', 'RSA PRIVATE KEY', 'EC PRIVATE KEY', 'DSA PRIVATE KEY'], 'SSH private key');
    case 'EMAIL':
      return EMAIL_REGEX.test(trimmed) ? [] : [{ severity: 'error', code: 'invalid_email', message: 'Value is not a well-formed email address.' }];
    case 'INTEGER':
      return INTEGER_REGEX.test(trimmed) ? [] : [{ severity: 'error', code: 'invalid_integer', message: 'Value is not a whole number.' }];
    case 'BOOLEAN':
      return BOOLEAN_VALUES.has(trimmed.toLowerCase())
        ? []
        : [{ severity: 'error', code: 'invalid_boolean', message: 'Value is not a recognized boolean (true/false/yes/no/1/0).' }];
    case 'UUID':
      return UUID_REGEX.test(trimmed) ? [] : [{ severity: 'error', code: 'invalid_uuid', message: 'Value is not a well-formed UUID.' }];
    case 'HEX':
      return HEX_REGEX.test(trimmed) ? [] : [{ severity: 'error', code: 'invalid_hex', message: 'Value contains non-hexadecimal character(s).' }];
  }
}

// ---------- Provider format checks ----------

/**
 * A plain data table, not code — see the design doc's "Open questions": prefixes change (Stripe
 * has changed key formats twice), so a stale entry here must only ever produce a *warning*, never
 * block a write. Last verified 2026-08-09 against each provider's public key-format docs.
 */
export interface ProviderFormat {
  id: string;
  name: string;
  pattern: RegExp;
  /** When present, a match against this on top of `pattern` means "this looks like a
   *  test/sandbox credential" — paired with `test_key_in_production` below. */
  testPattern?: RegExp;
}

export const PROVIDER_FORMATS: ProviderFormat[] = [
  { id: 'stripe', name: 'Stripe', pattern: /^(sk|pk|rk)_(test|live)_[A-Za-z0-9]{16,}$/, testPattern: /^(sk|pk|rk)_test_/ },
  { id: 'aws', name: 'AWS Access Key', pattern: /^(AKIA|ASIA)[A-Z0-9]{16}$/ },
  { id: 'github', name: 'GitHub Token', pattern: /^(ghp|gho|ghu|ghs|ghr|github_pat)_[A-Za-z0-9_]{20,}$/ },
  { id: 'slack', name: 'Slack Token', pattern: /^xox[baprs]-[A-Za-z0-9-]{10,}$/ },
  { id: 'sendgrid', name: 'SendGrid API Key', pattern: /^SG\.[A-Za-z0-9_-]{20,}\.[A-Za-z0-9_-]{20,}$/ },
  { id: 'twilio', name: 'Twilio Key', pattern: /^(AC|SK)[a-f0-9]{32}$/i },
  { id: 'openai', name: 'OpenAI API Key', pattern: /^sk-[A-Za-z0-9_-]{20,}$/ },
  { id: 'anthropic', name: 'Anthropic API Key', pattern: /^sk-ant-[A-Za-z0-9_-]{20,}$/ },
];

/** "production" and its common spellings — a substring match, not an exact one, so
 *  "prod"/"production"/"prod-us"/"customer-production" all count. */
const PRODUCTION_ENV_NAME_REGEX = /prod/i;

function checkProviderFormats(value: string, context: ValidateSecretContext): ValidationIssue[] {
  const trimmed = stripHygieneNoise(value);
  const issues: ValidationIssue[] = [];
  for (const provider of PROVIDER_FORMATS) {
    if (!provider.pattern.test(trimmed)) continue;
    if (provider.testPattern?.test(trimmed) && PRODUCTION_ENV_NAME_REGEX.test(context.environmentName)) {
      issues.push({
        severity: 'warning',
        code: 'test_key_in_production',
        message: `Value looks like a ${provider.name} test/sandbox credential, but is being set in an environment named "${context.environmentName}".`,
      });
    }
    // Only the first matching provider is reported — the patterns above are prefix-disjoint by
    // construction, so more than one matching is not expected in practice.
    break;
  }
  return issues;
}

// ---------- Entry point ----------

/** Runs every check for `type` against `value`: universal hygiene (all types), the type's own
 *  format check, and provider-format/environment checks. Order is hygiene, then type, then
 *  provider — callers that only want to know "is this blocked" can `.some(i => i.severity ===
 *  'error')` without caring about order, but a stable order keeps CLI/web output deterministic. */
export function validateSecretValue(type: SecretType, value: string, context: ValidateSecretContext): ValidationIssue[] {
  return [...checkHygiene(value), ...validateByType(type, value), ...checkProviderFormats(value, context)];
}

// ---------- Type detection (suggestion only — see the design doc's Non-goals) ----------

export interface SecretTypeSuggestion {
  type: SecretType;
  confidence: number;
}

/** Best-effort guess at a candidate value's type, for `POST .../secrets/detect-type` — powers
 *  the web UI's "this looks like a PEM certificate — set the type?" prompt. Suggestion only,
 *  never applied automatically (see the design doc's Non-goals): the caller always confirms. */
export function detectSecretType(value: string): SecretTypeSuggestion | null {
  const trimmed = stripHygieneNoise(value);
  if (trimmed.length === 0) return null;

  if (/^-----BEGIN CERTIFICATE-----/.test(trimmed)) return { type: 'PEM_CERTIFICATE', confidence: 0.95 };
  if (/^-----BEGIN OPENSSH PRIVATE KEY-----/.test(trimmed)) return { type: 'SSH_PRIVATE_KEY', confidence: 0.95 };
  if (/^-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/.test(trimmed)) return { type: 'PEM_PRIVATE_KEY', confidence: 0.9 };

  if (trimmed.split('.').length === 3 && validateJwt(trimmed).length === 0) return { type: 'JWT', confidence: 0.85 };

  if ((trimmed.startsWith('{') || trimmed.startsWith('[')) && validateByType('JSON', trimmed).length === 0) {
    return { type: 'JSON', confidence: 0.8 };
  }

  if (UUID_REGEX.test(trimmed)) return { type: 'UUID', confidence: 0.85 };
  if (EMAIL_REGEX.test(trimmed)) return { type: 'EMAIL', confidence: 0.7 };

  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(trimmed)) {
    try {
      const url = new URL(trimmed);
      const dbSchemes = ['postgres', 'postgresql', 'mysql', 'mongodb', 'mongodb+srv', 'redis', 'rediss', 'mssql', 'sqlserver'];
      return dbSchemes.includes(url.protocol.replace(':', '')) ? { type: 'DATABASE_URL', confidence: 0.75 } : { type: 'URL', confidence: 0.7 };
    } catch {
      // falls through
    }
  }

  if (BOOLEAN_VALUES.has(trimmed.toLowerCase()) && ['true', 'false'].includes(trimmed.toLowerCase())) {
    return { type: 'BOOLEAN', confidence: 0.6 };
  }
  if (INTEGER_REGEX.test(trimmed)) return { type: 'INTEGER', confidence: 0.6 };
  if (HEX_REGEX.test(trimmed) && trimmed.length >= 8 && trimmed.length % 2 === 0) return { type: 'HEX', confidence: 0.4 };
  if (looksLikeValidBase64(trimmed) && trimmed.length >= 16) return { type: 'BASE64', confidence: 0.3 };

  return { type: 'STRING', confidence: 0.2 };
}

// ---------- Type-aware decoding (for UI rendering; call only on an already-revealed value) ----------

export interface DecodedJwt {
  header: Record<string, unknown>;
  payload: Record<string, unknown>;
}

/** Decodes a JWT's header and payload for UI display (the "JWT shows its claims, expiry
 *  highlighted" part of the design doc). Never verifies the signature — Vaultic stores the
 *  token, it doesn't mint or verify one. Callers must only invoke this on a value already
 *  revealed to the caller (the decoded payload is the secret's own content); it is not the
 *  write-time hygiene check (`validateJwt`/`validateSecretValue`), which never decodes the
 *  payload into an object. Returns null for anything that doesn't decode cleanly rather than
 *  throwing, since UI display code has no error path to report through. */
export function decodeJwt(value: string): DecodedJwt | null {
  const parts = value.trim().split('.');
  if (parts.length !== 3) return null;
  try {
    const header = JSON.parse(decodeBase64UrlToUtf8(parts[0]));
    const payload = JSON.parse(decodeBase64UrlToUtf8(parts[1]));
    if (typeof header !== 'object' || header === null || typeof payload !== 'object' || payload === null) return null;
    return { header, payload };
  } catch {
    return null;
  }
}

/** Extracts *only* the JWT payload's `exp` claim (a Unix timestamp) — never the rest of the
 *  payload, which can carry arbitrary and potentially sensitive claims. This is the one piece of
 *  a JWT the design doc calls safe to precompute and store unencrypted at write time (see
 *  "Should type-aware rendering count as a reveal?" in the doc's Open Questions), so a secret's
 *  expiry can show without requiring a reveal. */
export function jwtExpiryClaim(value: string): number | null {
  const exp = decodeJwt(value)?.payload?.exp;
  return typeof exp === 'number' ? exp : null;
}

export interface ParsedDatabaseUrl {
  scheme: string;
  user: string | null;
  /** Returned separately from `user`/the rest so the caller can mask it independently — see the
   *  design doc: "DATABASE_URL → parsed components with the password masked separately from the
   *  rest." Never masked here; this function only parses, callers decide how to render it. */
  password: string | null;
  host: string;
  port: string | null;
  database: string | null;
  params: Record<string, string>;
}

/** Parses a DATABASE_URL's components for UI display, after reveal. Returns null for anything
 *  that doesn't parse as a URL at all (the write-time check is `validateDatabaseUrl`, which
 *  catches more than bare URL-parseability — this function is display-only and deliberately more
 *  lenient, since a value that fails validation can still be worth showing decomposed). */
export function parseDatabaseUrl(value: string): ParsedDatabaseUrl | null {
  try {
    const url = new URL(value.trim());
    const params: Record<string, string> = {};
    url.searchParams.forEach((v, k) => {
      params[k] = v;
    });
    return {
      scheme: url.protocol.replace(/:$/, ''),
      user: url.username ? decodeURIComponent(url.username) : null,
      password: url.password ? decodeURIComponent(url.password) : null,
      host: url.hostname,
      port: url.port || null,
      database: url.pathname.replace(/^\//, '') || null,
      params,
    };
  } catch {
    return null;
  }
}

/**
 * Non-sensitive metadata extracted server-side at write time (see the design doc's "Should
 * type-aware rendering count as a reveal?" open question) so a certificate's subject/expiry or a
 * JWT's expiry can render without requiring a reveal. Deliberately a small, fixed shape — never
 * the full certificate DER or the JWT's other claims, which can carry sensitive content.
 * Extraction itself is server-only (PEM parsing needs `node:crypto`'s `X509Certificate`, not
 * available in a browser bundle); this schema is the wire shape both the server and web app
 * share for it.
 */
export const SecretTypeMetadataSchema = z
  .object({
    certSubject: z.string().optional(),
    certIssuer: z.string().optional(),
    certNotBefore: z.string().optional(),
    certNotAfter: z.string().optional(),
    certSans: z.array(z.string()).optional(),
    jwtExp: z.number().optional(),
  })
  .nullable();
export type SecretTypeMetadata = z.infer<typeof SecretTypeMetadataSchema>;

// ---------- Wire shapes ----------

export const DetectSecretTypeRequestSchema = z.object({ value: z.string() });
export type DetectSecretTypeRequest = z.infer<typeof DetectSecretTypeRequestSchema>;

export const DetectSecretTypeResponseSchema = z.object({
  suggestion: z.object({ type: SecretTypeSchema, confidence: z.number() }).nullable(),
});
export type DetectSecretTypeResponse = z.infer<typeof DetectSecretTypeResponseSchema>;

/** `POST .../secrets/:key/normalize` — applies one suggested fix and writes a new version.
 *  Explicit, never automatic (see the design doc's "Auto-fix" section). */
export const NormalizeSecretRequestSchema = z.object({
  fix: z.enum(['trim', 'normalize_newlines', 'strip_bom']),
});
export type NormalizeSecretRequest = z.infer<typeof NormalizeSecretRequestSchema>;

/** `POST .../secrets/validate` response — the `vaultic secrets validate` adoption entry point:
 *  every current secret in the environment, decrypted once, checked against its own declared
 *  type. Never persists a `PolicyViolation` row (that only happens on an actual write) — this is
 *  a read-only report. */
export const SecretValidationReportEntrySchema = z.object({
  key: z.string(),
  type: SecretTypeSchema,
  issues: z.array(ValidationIssueSchema),
});
export type SecretValidationReportEntry = z.infer<typeof SecretValidationReportEntrySchema>;

export const SecretValidationReportSchema = z.object({
  results: z.array(SecretValidationReportEntrySchema),
});
export type SecretValidationReport = z.infer<typeof SecretValidationReportSchema>;

/** One persisted, unresolved validation warning — the validator-feature analog of
 *  `PolicyViolation`, and in fact backed by the same table with `source: "VALIDATOR"` (see
 *  schema.prisma's `PolicyViolation` doc comment) rather than a parallel one, so Secrets Health
 *  has a single "unresolved issue" concept to query. `policyId`/`policyName` are absent here —
 *  unlike a policy violation, a validation issue isn't attributable to a configured `Policy` row. */
export const SecretValidationIssueSchema = z.object({
  id: z.string(),
  workspaceId: z.string(),
  secretId: z.string().nullable(),
  projectSlug: z.string().nullable(),
  environmentSlug: z.string().nullable(),
  secretKey: z.string().nullable(),
  code: z.string(),
  message: z.string(),
  detectedAt: z.string(),
  resolvedAt: z.string().nullable(),
});
export type SecretValidationIssue = z.infer<typeof SecretValidationIssueSchema>;

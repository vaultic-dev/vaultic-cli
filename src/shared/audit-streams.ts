import { z } from 'zod';

// ---------- Audit log streaming to a SIEM (docs/feature/09-audit-log-streaming.md) ----------
//
// A stream continuously pushes a workspace's audit log to a customer-owned destination. The
// server keeps a per-stream cursor over the audit table and delivers in batches, at least once.
// Credentials are write-only: they are sent on create/update and never returned.

export const AUDIT_STREAM_KINDS = [
  'https',
  'splunk-hec',
  'datadog',
  's3',
  'syslog',
  'azure-sentinel',
  'sumo-logic',
] as const;
export const AuditStreamKindSchema = z.enum(AUDIT_STREAM_KINDS);
export type AuditStreamKind = z.infer<typeof AuditStreamKindSchema>;

export const AUDIT_STREAM_KIND_LABELS: Record<AuditStreamKind, string> = {
  https: 'HTTPS endpoint',
  'splunk-hec': 'Splunk HEC',
  datadog: 'Datadog Logs',
  s3: 'Amazon S3',
  syslog: 'Syslog over TLS',
  'azure-sentinel': 'Microsoft Sentinel',
  'sumo-logic': 'Sumo Logic',
};

export const AUDIT_STREAM_STATUSES = ['active', 'failing', 'paused'] as const;
export type AuditStreamStatus = (typeof AUDIT_STREAM_STATUSES)[number];

/** Datadog sites (the intake host is `http-intake.logs.<site>`). */
export const DATADOG_SITES = [
  'datadoghq.com',
  'us3.datadoghq.com',
  'us5.datadoghq.com',
  'datadoghq.eu',
  'ap1.datadoghq.com',
  'ap2.datadoghq.com',
  'ddog-gov.com',
] as const;

const httpsUrl = z
  .string()
  .trim()
  .url()
  .refine(u => u.startsWith('https://'), 'must be an https:// URL');

const shortText = (max: number) => z.string().trim().min(1).max(max);

// ---------- Non-secret settings, per kind ----------

export const HttpsStreamConfigSchema = z.object({ url: httpsUrl });

export const SplunkHecStreamConfigSchema = z.object({
  /** HEC base URL, e.g. https://splunk.example.com:8088 (the server appends /services/collector/event). */
  url: httpsUrl,
  index: shortText(80).optional(),
  sourcetype: shortText(80).default('vaultic:audit'),
  source: shortText(80).default('vaultic'),
});

export const DatadogStreamConfigSchema = z.object({
  site: z.enum(DATADOG_SITES).default('datadoghq.com'),
  service: shortText(100).default('vaultic'),
  /** comma-separated `key:value` tags, sent as `ddtags` */
  tags: z.string().trim().max(500).optional(),
});

export const S3StreamConfigSchema = z
  .object({
    bucket: z
      .string()
      .trim()
      .regex(/^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/, 'not a valid S3 bucket name'),
    region: z
      .string()
      .trim()
      .regex(/^[a-z]{2}(-[a-z]+)+-\d$/, 'not a valid AWS region'),
    prefix: z
      .string()
      .trim()
      .max(200)
      .regex(/^[A-Za-z0-9!_.*'()/-]*$/, 'prefix may only use letters, digits and !_.*\'()/-')
      .optional(),
    /** Custom S3-compatible endpoint (e.g. MinIO). Must be public HTTPS; path-style addressing is used. */
    endpoint: httpsUrl.optional(),
    /** `keys`: static access keys (credentials). `role`: the server assumes `roleArn` with an
     *  external ID it generates (returned as `externalId`). */
    auth: z.enum(['keys', 'role']).default('keys'),
    roleArn: z
      .string()
      .trim()
      .regex(/^arn:aws[a-z-]*:iam::\d{12}:role\/[\w+=,.@/-]+$/, 'not a valid IAM role ARN')
      .optional(),
  })
  .refine(c => c.auth !== 'role' || !!c.roleArn, { message: 'roleArn is required when auth is "role"', path: ['roleArn'] })
  .refine(c => c.auth !== 'role' || !c.endpoint, { message: 'role auth is only for AWS S3, not a custom endpoint', path: ['endpoint'] });

export const SyslogStreamConfigSchema = z.object({
  host: z
    .string()
    .trim()
    .min(1)
    .max(253)
    .regex(/^[A-Za-z0-9.-]+$/, 'host must be a DNS name or IPv4 address'),
  port: z.number().int().min(1).max(65535).default(6514),
  /** `rfc5424`: JSON message in an RFC 5424 frame. `cef`: ArcSight CEF in an RFC 5424 frame. */
  format: z.enum(['rfc5424', 'cef']).default('rfc5424'),
  appName: z
    .string()
    .trim()
    .regex(/^[!-~]{1,48}$/, 'appName must be 1-48 printable ASCII characters')
    .default('vaultic'),
  /** PEM CA bundle for a collector with a private CA; public CAs are trusted by default. */
  caCert: z.string().trim().max(20_000).optional(),
});

export const AzureSentinelStreamConfigSchema = z.object({
  tenantId: z.string().trim().uuid(),
  clientId: z.string().trim().uuid(),
  /** Data collection endpoint (or DCR ingestion endpoint), e.g. https://my-dce.westeurope-1.ingest.monitor.azure.com */
  endpoint: httpsUrl,
  dcrImmutableId: z
    .string()
    .trim()
    .regex(/^dcr-[0-9a-f]{32}$/, 'expected a DCR immutable id like dcr-0123…'),
  streamName: z
    .string()
    .trim()
    .regex(/^Custom-[A-Za-z0-9_]{1,100}$/, 'expected a custom stream name like Custom-VaulticAudit_CL'),
});

export const SumoLogicStreamConfigSchema = z.object({
  /** sent as X-Sumo-Category */
  category: z.string().trim().max(200).optional(),
});

export const AUDIT_STREAM_CONFIG_SCHEMAS = {
  https: HttpsStreamConfigSchema,
  'splunk-hec': SplunkHecStreamConfigSchema,
  datadog: DatadogStreamConfigSchema,
  s3: S3StreamConfigSchema,
  syslog: SyslogStreamConfigSchema,
  'azure-sentinel': AzureSentinelStreamConfigSchema,
  'sumo-logic': SumoLogicStreamConfigSchema,
} as const;

export type HttpsStreamConfig = z.infer<typeof HttpsStreamConfigSchema>;
export type SplunkHecStreamConfig = z.infer<typeof SplunkHecStreamConfigSchema>;
export type DatadogStreamConfig = z.infer<typeof DatadogStreamConfigSchema>;
export type S3StreamConfig = z.infer<typeof S3StreamConfigSchema>;
export type SyslogStreamConfig = z.infer<typeof SyslogStreamConfigSchema>;
export type AzureSentinelStreamConfig = z.infer<typeof AzureSentinelStreamConfigSchema>;
export type SumoLogicStreamConfig = z.infer<typeof SumoLogicStreamConfigSchema>;

// ---------- Credentials (write-only), per kind ----------

const secretText = (max: number) => z.string().min(1).max(max);

export const HttpsStreamCredentialsSchema = z.object({
  /** HMAC-SHA256 key for `x-vaultic-signature`. Generated (and returned once) when omitted. */
  hmacSecret: z.string().min(16).max(256).optional(),
  bearerToken: secretText(4096).optional(),
});
export const SplunkHecStreamCredentialsSchema = z.object({ token: secretText(256) });
export const DatadogStreamCredentialsSchema = z.object({ apiKey: secretText(256) });
export const S3StreamCredentialsSchema = z.object({
  accessKeyId: z.string().trim().regex(/^[A-Z0-9]{16,128}$/, 'not a valid access key id').optional(),
  secretAccessKey: secretText(256).optional(),
  sessionToken: secretText(4096).optional(),
});
export const SyslogStreamCredentialsSchema = z.object({
  /** optional client certificate + key (PEM) for mutual TLS */
  clientCert: secretText(20_000).optional(),
  clientKey: secretText(20_000).optional(),
});
export const AzureSentinelStreamCredentialsSchema = z.object({ clientSecret: secretText(1024) });
export const SumoLogicStreamCredentialsSchema = z.object({
  /** the HTTP Source URL (it embeds the collector token, so it is a credential) */
  url: httpsUrl,
});

export const AUDIT_STREAM_CREDENTIAL_SCHEMAS = {
  https: HttpsStreamCredentialsSchema,
  'splunk-hec': SplunkHecStreamCredentialsSchema,
  datadog: DatadogStreamCredentialsSchema,
  s3: S3StreamCredentialsSchema,
  syslog: SyslogStreamCredentialsSchema,
  'azure-sentinel': AzureSentinelStreamCredentialsSchema,
  'sumo-logic': SumoLogicStreamCredentialsSchema,
} as const;

export type AuditStreamCredentials = Record<string, string | undefined>;

// ---------- Filter and payload options ----------

export const AuditStreamFilterSchema = z
  .object({
    /** action names or prefixes: `secret.revealed` matches exactly, `secret.` matches every secret action */
    actions: z.array(z.string().trim().min(1).max(100)).max(100).optional(),
    projectIds: z.array(z.string().min(1).max(64)).max(200).optional(),
    sources: z.array(z.enum(['ui', 'cli', 'api', 'token', 'mcp'])).max(5).optional(),
  })
  .strict();
export type AuditStreamFilter = z.infer<typeof AuditStreamFilterSchema>;

/** What personal data each event carries. Defaults include everything. */
export const AuditStreamPrivacySchema = z
  .object({
    /** `hash`: HMAC-SHA256 with a per-stream key, so one address always maps to one value */
    ip: z.enum(['include', 'hash', 'drop']).default('include'),
    /** false: user actors' emails are removed from `actorLabel` (actorId stays) */
    actorEmail: z.boolean().default(true),
    workloadClaims: z.boolean().default(true),
  })
  .strict();
export type AuditStreamPrivacy = z.infer<typeof AuditStreamPrivacySchema>;

/** `now`: only events from creation on. `earliest`: every retained event. Or an ISO timestamp. */
export const AuditStreamStartSchema = z.union([z.literal('now'), z.literal('earliest'), z.string().datetime()]);

const StreamNameSchema = z.string().trim().min(1, 'name is required').max(80);

export const CreateAuditStreamRequestSchema = z.object({
  name: StreamNameSchema,
  kind: AuditStreamKindSchema,
  /** kind-specific settings — validated against AUDIT_STREAM_CONFIG_SCHEMAS[kind] */
  config: z.record(z.unknown()).default({}),
  /** kind-specific credentials — validated against AUDIT_STREAM_CREDENTIAL_SCHEMAS[kind] */
  credentials: z.record(z.unknown()).default({}),
  filter: AuditStreamFilterSchema.nullable().optional(),
  privacy: AuditStreamPrivacySchema.optional(),
  startFrom: AuditStreamStartSchema.default('now'),
});
export type CreateAuditStreamRequest = z.infer<typeof CreateAuditStreamRequestSchema>;

/** Kind is fixed. `credentials` replaces the stored set (send every field the kind needs);
 *  `paused: false` also clears a failing stream's backoff so it retries at once. */
export const UpdateAuditStreamRequestSchema = z.object({
  name: StreamNameSchema.optional(),
  config: z.record(z.unknown()).optional(),
  credentials: z.record(z.unknown()).optional(),
  filter: AuditStreamFilterSchema.nullable().optional(),
  privacy: AuditStreamPrivacySchema.optional(),
  paused: z.boolean().optional(),
});
export type UpdateAuditStreamRequest = z.infer<typeof UpdateAuditStreamRequestSchema>;

export const ReplayAuditStreamRequestSchema = z.object({
  from: z.union([z.literal('earliest'), z.string().datetime()]),
});
export type ReplayAuditStreamRequest = z.infer<typeof ReplayAuditStreamRequestSchema>;

export const AuditStreamSchema = z.object({
  id: z.string(),
  workspaceId: z.string(),
  name: z.string(),
  kind: AuditStreamKindSchema,
  config: z.record(z.unknown()),
  filter: AuditStreamFilterSchema.nullable(),
  privacy: AuditStreamPrivacySchema,
  /** names of the credential fields that are set — never their values */
  credentialFields: z.array(z.string()),
  /** S3 role auth: the external ID to put in the role's trust policy */
  externalId: z.string().nullable(),
  status: z.enum(AUDIT_STREAM_STATUSES),
  consecutiveFailures: z.number().int(),
  failingSince: z.string().nullable(),
  nextAttemptAt: z.string().nullable(),
  lastSuccessAt: z.string().nullable(),
  lastError: z.string().nullable(),
  /** delivered up to and including this (createdAt, id) */
  cursorCreatedAt: z.string().nullable(),
  cursorId: z.string().nullable(),
  /** age of the oldest undelivered event, in seconds; 0 when caught up. List/get only. */
  lagSeconds: z.number().nullable().optional(),
  /** batches delivered so far, and the last batch's chain hash (tamper evidence) */
  sequence: z.number().int(),
  lastBatchHash: z.string().nullable(),
  createdById: z.string().nullable(),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type AuditStream = z.infer<typeof AuditStreamSchema>;

export const AuditStreamDeliverySchema = z.object({
  id: z.string(),
  eventCount: z.number().int(),
  firstEntryId: z.string(),
  lastEntryId: z.string(),
  sequence: z.number().int().nullable(),
  statusCode: z.number().int().nullable(),
  success: z.boolean(),
  error: z.string().nullable(),
  durationMs: z.number().int().nullable(),
  createdAt: z.string(),
});
export type AuditStreamDelivery = z.infer<typeof AuditStreamDeliverySchema>;

export const AuditStreamTestResultSchema = z.object({
  success: z.boolean(),
  statusCode: z.number().int().nullable(),
  error: z.string().nullable(),
  durationMs: z.number().int(),
});
export type AuditStreamTestResult = z.infer<typeof AuditStreamTestResultSchema>;

/** Event envelope version, bumped on breaking changes to the event shape. */
export const AUDIT_STREAM_SCHEMA_VERSION = 1;

/**
 * Tamper evidence: every delivered event carries `_batch`. Within a stream, batch N's
 * `hash` = SHA-256 hex of `prevHash + JSON.stringify(events)`, where `events` is the batch's
 * events in `index` order with `_batch` removed, and `prevHash` is batch N-1's `hash` (empty
 * string for the first batch). A gap or an edited event breaks the chain.
 */
export interface AuditStreamBatchMeta {
  id: string;
  sequence: number;
  prevHash: string;
  hash: string;
  index: number;
  count: number;
}

/** docs/feature/09-audit-log-streaming.md decision 2 — streams hold back the audit retention
 *  purge until they have delivered, but never more than this many days past the plan's
 *  retention window, so a broken stream cannot pin rows forever. */
export const AUDIT_STREAM_RETENTION_HOLD_DAYS = 7;

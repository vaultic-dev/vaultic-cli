import { z } from 'zod';

/**
 * Dynamic secrets (docs/feature/01-dynamic-secrets.md): request/response shapes shared by the
 * server routes, the CLI (`vaultic dynamic ...`) and the web "Dynamic" tab.
 *
 * Durations are the same "30m" / "1h" / "2d" strings as grace windows (parseDurationMs).
 */

export const DYNAMIC_SECRET_PROVIDERS = ['postgres', 'aws-sts-assume-role', 'mysql', 'redis', 'sqlserver', 'webhook', 'mongodb-atlas', 'gcp-service-account-impersonation', 'cloudflare-api-token', 'gitlab-access-token', 'sendgrid-api-key', 'elasticsearch-api-key', 'azure-app-secret', 'http-template'] as const;
export type DynamicSecretProviderId = (typeof DYNAMIC_SECRET_PROVIDERS)[number];

export const LEASE_STATUSES = ['ACTIVE', 'REVOKING', 'REVOKED', 'EXPIRED', 'REVOKE_FAILED'] as const;
export type LeaseStatus = (typeof LEASE_STATUSES)[number];

const DurationString = z.string().regex(/^\d+(s|m|h|d)$/, 'expected a duration such as "30m", "1h" or "2d"');

export const CreateDynamicSecretRequestSchema = z.object({
  key: z.string().min(1),
  provider: z.enum(DYNAMIC_SECRET_PROVIDERS),
  /** provider settings — validated by the provider itself (see rotation-executors' dynamic/) */
  settings: z.record(z.unknown()),
  /** write-only: postgres/mysql/sqlserver { username, password }; redis { password, username? }; webhook { secret }; mongodb-atlas { publicKey, privateKey }; gcp-service-account-impersonation { serviceAccountKey }; cloudflare-api-token { apiToken }; gitlab-access-token { token }; sendgrid-api-key { apiKey }; elasticsearch-api-key { apiKey | username, password }; azure-app-secret { clientId, clientSecret }; http-template { any string fields, referenced as {{root.<field>}} }; aws-sts-assume-role { accessKeyId, secretAccessKey } */
  rootCredential: z.record(z.string()),
  defaultTtl: DurationString.optional(),
  maxTtl: DurationString.optional(),
  maxActiveLeases: z.number().int().positive().nullable().optional(),
});
export type CreateDynamicSecretRequest = z.infer<typeof CreateDynamicSecretRequestSchema>;

export const UpdateDynamicSecretRequestSchema = z.object({
  settings: z.record(z.unknown()).optional(),
  rootCredential: z.record(z.string()).optional(),
  defaultTtl: DurationString.optional(),
  maxTtl: DurationString.optional(),
  maxActiveLeases: z.number().int().positive().nullable().optional(),
  /** true disables issuing new leases; existing leases keep working until revoked/expired */
  disabled: z.boolean().optional(),
});
export type UpdateDynamicSecretRequest = z.infer<typeof UpdateDynamicSecretRequestSchema>;

export const DynamicSecretConfigSchema = z.object({
  id: z.string(),
  environmentId: z.string(),
  key: z.string(),
  provider: z.string(),
  settings: z.record(z.unknown()),
  defaultTtlSeconds: z.number(),
  maxTtlSeconds: z.number(),
  maxActiveLeases: z.number().nullable(),
  supportsRenew: z.boolean(),
  activeLeases: z.number(),
  disabledAt: z.string().nullable(),
  lastError: z.string().nullable(),
  /** name of the Gateway that create/renew/revoke are relayed through, if any */
  gatewayName: z.string().nullable(),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type DynamicSecretConfig = z.infer<typeof DynamicSecretConfigSchema>;

export const CreateLeaseRequestSchema = z.object({
  ttl: DurationString.optional(),
  /** self-reported consumer label (e.g. hostname, job name) — display only */
  consumer: z.string().max(200).optional(),
});
export type CreateLeaseRequest = z.infer<typeof CreateLeaseRequestSchema>;

export const RenewLeaseRequestSchema = z.object({
  /** how far past now to extend; defaults to the config's default TTL. Capped at maxExpiresAt. */
  increment: DurationString.optional(),
});
export type RenewLeaseRequest = z.infer<typeof RenewLeaseRequestSchema>;

export const DynamicSecretLeaseSchema = z.object({
  id: z.string(),
  configId: z.string(),
  key: z.string(),
  status: z.enum(LEASE_STATUSES),
  externalId: z.string(),
  issuedAt: z.string(),
  expiresAt: z.string(),
  maxExpiresAt: z.string(),
  revokedAt: z.string().nullable(),
  revokeAttempts: z.number(),
  lastError: z.string().nullable(),
  actorType: z.enum(['USER', 'TOKEN', 'AGENT']),
  actorLabel: z.string(),
  consumerIdentifier: z.string().nullable(),
});
export type DynamicSecretLease = z.infer<typeof DynamicSecretLeaseSchema>;

export const CreateLeaseResponseSchema = z.object({
  leaseId: z.string(),
  externalId: z.string(),
  expiresAt: z.string(),
  maxExpiresAt: z.string(),
  /** the credential — returned exactly once, never stored */
  value: z.record(z.string()),
});
export type CreateLeaseResponse = z.infer<typeof CreateLeaseResponseSchema>;

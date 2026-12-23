import { z } from 'zod';
import { ROOT_FOLDER, splitSecretName } from './secret-folders.js';

/**
 * Shared building blocks for Cloud Secret Store Sync — the CLI's manual `vaultic push <target>`
 * (Phase 1) and the server's automatic per-environment CloudSyncConfig (Phase 2) both push into
 * AWS Secrets Manager/SSM, GCP Secret Manager, and Azure Key Vault, and both need the exact same
 * diffing/tagging rules so a CLI push and a server-side auto-sync never fight over the same
 * managed entries.
 */

export const CLOUD_SYNC_TARGETS = ['aws-secrets-manager', 'aws-ssm', 'gcp', 'azure-keyvault'] as const;
export type CloudSyncTarget = (typeof CLOUD_SYNC_TARGETS)[number];

// ---------- Sync planning (create/update/delete diffing) ----------

export interface SyncPlan {
  toCreate: string[];
  toUpdate: string[];
}

/** Pure diffing: which desired keys are new vs. already present at the target. */
export function planSync(existingKeys: string[], desiredKeys: string[]): SyncPlan {
  const existing = new Set(existingKeys);
  const toCreate: string[] = [];
  const toUpdate: string[] = [];
  for (const key of desiredKeys) {
    (existing.has(key) ? toUpdate : toCreate).push(key);
  }
  return { toCreate, toUpdate };
}

export interface ManagedSyncPlan extends SyncPlan {
  toDelete: string[];
}

/**
 * Diffing for targets Vaultic fully manages a tagged subset of (cloud secret stores): entries
 * Vaultic previously created but that are no longer desired are marked for deletion. Untagged
 * entries at the target are never touched, so `managedKeys` must only ever be entries the
 * target's client identified as Vaultic-managed (e.g. via a `vaultic:managed` tag), not every
 * entry that exists at the target.
 */
export function planManagedSync(managedKeys: string[], desiredKeys: string[]): ManagedSyncPlan {
  const { toCreate, toUpdate } = planSync(managedKeys, desiredKeys);
  const desired = new Set(desiredKeys);
  const toDelete = managedKeys.filter((key) => !desired.has(key));
  return { toCreate, toUpdate, toDelete };
}

// ---------- Tagging conventions ----------

/**
 * Every entry Vaultic writes to a cloud secret store is tagged as managed so a prune pass only
 * ever touches entries Vaultic itself created — never a pre-existing, unrelated entry that
 * happens to share a name.
 */
export const MANAGED_TAG_KEY = 'vaultic:managed';
export const MANAGED_TAG_VALUE = 'true';
export const SOURCE_TAG_KEY = 'vaultic:source';
/** Azure/GCP need the original (pre-sanitization) Vaultic key preserved to map back on read. */
export const ORIGINAL_KEY_TAG_KEY = 'vaultic:original-key';

export function sourceTagValue(workspace: string, project: string, environment: string): string {
  return `${workspace}/${project}/${environment}`;
}

/**
 * GCP label keys/values must be lowercase letters, digits, underscores, or hyphens, and at
 * most 63 characters (https://cloud.google.com/resource-manager/docs/tags/tags-creating-and-managing#requirements).
 * Managed-state comparisons only need round-trip stability, not readability, so this is a
 * one-way sanitizer.
 */
export function toGcpLabelValue(value: string): string {
  const sanitized = value.toLowerCase().replace(/[^a-z0-9_-]/g, '-');
  return sanitized.slice(0, 63);
}

/**
 * Azure Key Vault secret names may only contain letters, digits, and hyphens
 * (https://learn.microsoft.com/azure/key-vault/general/about-keys-secrets-certificates#vault-name-and-object-name).
 * Vaultic keys are conventionally SCREAMING_SNAKE_CASE, so underscores are the main collision:
 * "FOO_BAR" and "FOO-BAR" both sanitize to "FOO-BAR".
 */
export function toAzureSecretName(key: string): string {
  const sanitized = key.replace(/[^0-9A-Za-z-]+/g, '-').replace(/^-+|-+$/g, '');
  if (!sanitized) {
    throw new Error(`Secret key "${key}" has no characters valid in an Azure Key Vault secret name.`);
  }
  return sanitized;
}

/**
 * The name each secret gets in a cloud target, which spells folders its own way: AWS as a path
 * ("db/HOST"), GCP "db__HOST", Azure "db--HOST" (docs/features/14-folders.md). Root secrets keep
 * their key. Throws when a folder secret would end up under the same name as another secret, since
 * one of them would silently overwrite the other.
 */
export function cloudSecretNames(target: CloudSyncTarget, names: Iterable<string>): Map<string, string> {
  const separator = target === 'gcp' ? '__' : target === 'azure-keyvault' ? '--' : '/';
  const result = new Map<string, string>();
  const takenBy = new Map<string, string>();
  for (const name of [...names].sort()) {
    const { path, key } = splitSecretName(name);
    const cloudName = path === ROOT_FOLDER ? key : [...path.slice(1).split('/'), key].join(separator);
    // Azure names are case-insensitive and lose their underscores.
    const stored = target === 'azure-keyvault' ? toAzureSecretName(cloudName).toLowerCase() : cloudName;
    const other = takenBy.get(stored);
    if (other !== undefined && (name.startsWith('/') || other.startsWith('/'))) {
      throw new Error(`"${other}" and "${name}" would both be stored as "${cloudName}" in ${target}. Rename one of them.`);
    }
    takenBy.set(stored, name);
    result.set(name, cloudName);
  }
  return result;
}

// ---------- CloudSyncConfig (Phase 2: server-side automatic sync) request/response shapes ----------

export const CloudSyncTargetSchema = z.enum(CLOUD_SYNC_TARGETS);

/** Target-specific, non-secret settings — never credentials (those go in `credentials` below,
 *  separately, so the server can encrypt them and never echo them back). */
export const CloudSyncConfigSettingsSchema = z.object({
  prefix: z.string().optional(),
  path: z.string().optional(),
  region: z.string().optional(),
  project: z.string().optional(),
  vault: z.string().optional(),
});
export type CloudSyncConfigSettings = z.infer<typeof CloudSyncConfigSettingsSchema>;

/** Cloud credential shapes accepted per target — validated on the way in, encrypted at rest,
 *  and never echoed back by any GET response. */
export const CloudSyncCredentialsSchema = z.union([
  z.object({
    target: z.literal('aws-secrets-manager'),
    accessKeyId: z.string().min(1),
    secretAccessKey: z.string().min(1),
    sessionToken: z.string().optional(),
  }),
  z.object({
    target: z.literal('aws-ssm'),
    accessKeyId: z.string().min(1),
    secretAccessKey: z.string().min(1),
    sessionToken: z.string().optional(),
  }),
  z.object({
    target: z.literal('gcp'),
    /** raw service-account JSON key, as downloaded from the GCP console */
    serviceAccountJson: z.string().min(1),
  }),
  z.object({
    target: z.literal('azure-keyvault'),
    tenantId: z.string().min(1),
    clientId: z.string().min(1),
    clientSecret: z.string().min(1),
  }),
]);
export type CloudSyncCredentials = z.infer<typeof CloudSyncCredentialsSchema>;

export const CreateCloudSyncConfigRequestSchema = z
  .object({
    target: CloudSyncTargetSchema,
    settings: CloudSyncConfigSettingsSchema,
    credentials: CloudSyncCredentialsSchema,
    prune: z.boolean().default(false),
  })
  .refine((body) => body.credentials.target === body.target, {
    message: 'credentials.target must match target',
    path: ['credentials'],
  });
export type CreateCloudSyncConfigRequest = z.infer<typeof CreateCloudSyncConfigRequestSchema>;

/** Never includes credentials — write-only, same posture as a webhook's signing secret after
 *  creation. */
export const CloudSyncConfigSchema = z.object({
  id: z.string(),
  environmentId: z.string(),
  target: CloudSyncTargetSchema,
  settings: CloudSyncConfigSettingsSchema,
  prune: z.boolean(),
  scheduledTaskId: z.string().nullable(),
  createdAt: z.string(),
  updatedAt: z.string(),
  lastSyncAt: z.string().nullable(),
  lastSyncError: z.string().nullable(),
});
export type CloudSyncConfigDto = z.infer<typeof CloudSyncConfigSchema>;

export const CloudSyncRunResultSchema = z.object({
  created: z.number().int(),
  updated: z.number().int(),
  deleted: z.number().int(),
});
export type CloudSyncRunResult = z.infer<typeof CloudSyncRunResultSchema>;

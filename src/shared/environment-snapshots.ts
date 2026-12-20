import { z } from 'zod';

// ---------- Environment snapshots & point-in-time restore (docs/feature/06-environment-snapshots.md) ----------

export const ENVIRONMENT_SNAPSHOT_LIMITS = {
  /** Named (manual) snapshots kept per environment. */
  maxManualPerEnvironment: 50,
  /** Automatic snapshots (pre-restore, pre-promote, pre-import) are pruned after this long. */
  autoRetentionDays: 30,
  /** History entries returned per page of the environment change feed. */
  maxHistoryPage: 1000,
} as const;

export const EnvironmentSnapshotReasonSchema = z.enum(['manual', 'pre-restore', 'pre-promote', 'pre-import']);
export type EnvironmentSnapshotReason = z.infer<typeof EnvironmentSnapshotReasonSchema>;

export const CreateEnvironmentSnapshotRequestSchema = z.object({
  name: z.string().trim().min(1).max(100).optional(),
  /** also capture child sandboxes, for a recursive restore later */
  includeChildren: z.boolean().optional(),
});
export type CreateEnvironmentSnapshotRequest = z.infer<typeof CreateEnvironmentSnapshotRequestSchema>;

export const EnvironmentSnapshotSchema = z.object({
  id: z.string(),
  environmentId: z.string(),
  name: z.string().nullable(),
  reason: EnvironmentSnapshotReasonSchema,
  takenAt: z.string(),
  createdBy: z.string().nullable(),
  createdByLabel: z.string().nullable(),
  itemCount: z.number().int(),
  /** slugs of the environments captured (the environment itself, plus children if included) */
  includedEnvironments: z.array(z.string()),
  /** automatic snapshots only: when the prune job removes it */
  expiresAt: z.string().nullable(),
});
export type EnvironmentSnapshot = z.infer<typeof EnvironmentSnapshotSchema>;

export const EnvironmentHistoryChangeTypeSchema = z.enum([
  'create',
  'update',
  'rollback',
  'rename',
  'delete',
  'rotate',
  'restore',
  'metadata',
]);
export type EnvironmentHistoryChangeType = z.infer<typeof EnvironmentHistoryChangeTypeSchema>;

export const EnvironmentHistoryEntrySchema = z.object({
  secretId: z.string(),
  environmentSlug: z.string(),
  key: z.string(),
  /** null for metadata-only entries */
  version: z.number().int().nullable(),
  changeType: EnvironmentHistoryChangeTypeSchema,
  /** metadata entries: which fields changed */
  fields: z.array(z.string()).optional(),
  actorId: z.string().nullable(),
  /** email/name of the user, or null for a token, agent or system write */
  actorLabel: z.string().nullable(),
  at: z.string(),
});
export type EnvironmentHistoryEntry = z.infer<typeof EnvironmentHistoryEntrySchema>;

export const EnvironmentHistoryResponseSchema = z.object({
  entries: z.array(EnvironmentHistoryEntrySchema),
  /** earliest time this plan may look back to (null = unlimited) */
  windowStart: z.string().nullable(),
  /** state before this instant is approximate (no delete/rename/metadata history) */
  approximateBefore: z.string().nullable(),
  /** pass as `before` to get the next (older) page; null when there are no more */
  nextBefore: z.string().nullable(),
});
export type EnvironmentHistoryResponse = z.infer<typeof EnvironmentHistoryResponseSchema>;

/** Exactly one of `at` (ISO timestamp) or `snapshotId`. */
const RestoreTargetFields = {
  at: z.string().datetime({ offset: true }).optional(),
  snapshotId: z.string().min(1).optional(),
};

function exactlyOneTarget(v: { at?: string; snapshotId?: string }) {
  return (v.at ? 1 : 0) + (v.snapshotId ? 1 : 0) === 1;
}
const EXACTLY_ONE_TARGET = { message: 'Give exactly one of "at" or "snapshotId"' };

export const RestoreEnvironmentRequestSchema = z
  .object({
    ...RestoreTargetFields,
    /** restore only these keys (matched against the key at the target or the current key) */
    keys: z.array(z.string().min(1)).min(1).max(1000).optional(),
    /** trash keys that exist now but did not exist at the target (default: keep them) */
    removeAddedKeys: z.boolean().default(false),
    /** allow bringing back a value that a later rotation replaced */
    allowPreRotation: z.boolean().default(false),
    /** also restore child sandboxes to the same point */
    recursive: z.boolean().default(false),
    /** compute and return the preview without changing anything */
    dryRun: z.boolean().default(false),
  })
  .refine(exactlyOneTarget, EXACTLY_ONE_TARGET);
export type RestoreEnvironmentRequest = z.input<typeof RestoreEnvironmentRequestSchema>;

/** Query string of GET .../state and GET .../restore-preview. Booleans arrive as strings. */
export const RestoreTargetQuerySchema = z
  .object({
    at: z.string().datetime({ offset: true }).optional(),
    snapshot: z.string().min(1).optional(),
    keys: z.string().optional(),
    removeAddedKeys: z.enum(['true', 'false']).optional(),
    recursive: z.enum(['true', 'false']).optional(),
    reveal: z.enum(['true', 'false']).optional(),
  })
  .refine((v) => (v.at ? 1 : 0) + (v.snapshot ? 1 : 0) === 1, { message: 'Give exactly one of "at" or "snapshot"' });

export const RestorePlanItemSchema = z.object({
  environmentSlug: z.string(),
  secretId: z.string(),
  /** key at the target (for `added`: the current key) */
  key: z.string(),
  /** key now, or null if the secret is gone or in the trash under the same key */
  currentKey: z.string().nullable(),
  currentVersion: z.number().int().nullable(),
  targetVersion: z.number().int().nullable(),
  valueChanged: z.boolean(),
  /** metadata fields that differ (visibility, note, tags, ...) */
  metadataChanged: z.array(z.string()),
  /** the target value predates a later rotation of this secret */
  preRotation: z.boolean(),
  /** in the trash now; the restore brings it back */
  trashed: z.boolean(),
  reason: z.string().optional(),
  /** masked values, present unless withheld (RESTRICTED for a user) or unchanged */
  currentMasked: z.string().optional(),
  targetMasked: z.string().optional(),
  /** plaintext, only with reveal=true (audited) */
  currentValue: z.string().optional(),
  targetValue: z.string().optional(),
});
export type RestorePlanItem = z.infer<typeof RestorePlanItemSchema>;

export const RestorePreviewSchema = z.object({
  target: z.object({
    at: z.string(),
    snapshotId: z.string().nullable(),
    snapshotName: z.string().nullable(),
  }),
  environments: z.array(z.string()),
  /** exist now, did not exist at the target; trashed only with removeAddedKeys */
  added: z.array(RestorePlanItemSchema),
  /** existed at the target, in the trash now; brought back */
  removed: z.array(RestorePlanItemSchema),
  /** value and/or metadata differ */
  changed: z.array(RestorePlanItemSchema),
  unchanged: z.array(RestorePlanItemSchema),
  /** called something else now; restored under the historical key */
  renamed: z.array(RestorePlanItemSchema),
  /** purged since (its versions are gone) */
  unrecoverable: z.array(RestorePlanItemSchema),
  /** cannot be applied (historical key taken, staged version active, ...) */
  conflicts: z.array(RestorePlanItemSchema),
  warnings: z.array(z.string()),
  /** the target is before this instant, so the state is approximate */
  approximateBefore: z.string().nullable(),
  removeAddedKeys: z.boolean(),
});
export type RestorePreview = z.infer<typeof RestorePreviewSchema>;

export const RestoreEnvironmentResultSchema = z.object({
  status: z.enum(['dry-run', 'applied', 'pending-approval']),
  preview: RestorePreviewSchema,
  /** applied: the automatic snapshot of the state before the restore (restore it to undo) */
  preRestoreSnapshotId: z.string().nullable(),
  /** pending-approval: the grouped change request raised on a locked environment */
  proposalId: z.string().nullable(),
  restoredKeys: z.array(z.string()),
  removedKeys: z.array(z.string()),
  skipped: z.array(z.object({ key: z.string(), environmentSlug: z.string(), reason: z.string() })),
  warnings: z.array(z.string()),
});
export type RestoreEnvironmentResult = z.infer<typeof RestoreEnvironmentResultSchema>;

export const EnvironmentStateEntrySchema = z.object({
  environmentSlug: z.string(),
  secretId: z.string(),
  key: z.string(),
  version: z.number().int(),
  visibility: z.enum(['masked', 'unmasked', 'restricted']),
  maskedValue: z.string().optional(),
  value: z.string().optional(),
  restricted: z.boolean().optional(),
  /** docs/feature/08-custom-roles.md — the caller lacks `secrets.reveal`: no masked value */
  valueHidden: z.boolean().optional(),
  /** null when metadata at that time is unknown (before history was kept) */
  metadata: z
    .object({
      typeHint: z.string(),
      type: z.string(),
      note: z.string().nullable(),
      tags: z.array(z.string()),
      expiresAt: z.string().nullable(),
      rotationReminderIntervalDays: z.number().int().nullable(),
    })
    .nullable(),
  /** the secret has been purged since; its value can no longer be read */
  unrecoverable: z.boolean().optional(),
});
export type EnvironmentStateEntry = z.infer<typeof EnvironmentStateEntrySchema>;

export const EnvironmentStateResponseSchema = z.object({
  at: z.string(),
  snapshotId: z.string().nullable(),
  entries: z.array(EnvironmentStateEntrySchema),
  approximateBefore: z.string().nullable(),
});
export type EnvironmentStateResponse = z.infer<typeof EnvironmentStateResponseSchema>;

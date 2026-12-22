import { z } from 'zod';

// ---------- Rotation template catalog + stored rotation configs ----------
//
// docs/feature/10-more-rotation-providers.md. The catalog (`GET /rotation/providers`) describes
// every server-side rotation provider: its value shape, options and capabilities. A rotation
// config (`.../secrets/:key/rotation-config`) stores how one secret is rotated — provider,
// options (credential options envelope-encrypted, write-only), schedule — so rotation can run
// on demand ("Rotate now") or unattended.

export const RotationProviderCategorySchema = z.enum([
  'database',
  'cloud-iam',
  'saas-api-key',
  'source-control',
  'registry',
  'identity',
  'custom',
]);
export type RotationProviderCategory = z.infer<typeof RotationProviderCategorySchema>;

export const RotationProviderOptionSchema = z.object({
  name: z.string(),
  required: z.boolean(),
  /** credential material: write-only, stored encrypted, never returned */
  secret: z.boolean(),
  description: z.string(),
  /** only read by retire() */
  retireOnly: z.boolean().optional(),
  /** per-call override that a stored config must not keep (newPassword, newValue) */
  adHocOnly: z.boolean().optional(),
});
export type RotationProviderOption = z.infer<typeof RotationProviderOptionSchema>;

export const RotationProviderDescriptorSchema = z.object({
  name: z.string(),
  displayName: z.string(),
  category: RotationProviderCategorySchema,
  description: z.string(),
  valueFormat: z.object({
    kind: z.enum(['raw', 'json', 'connection-string']),
    jsonSchema: z.record(z.unknown()).optional(),
    example: z.string(),
  }),
  options: z.array(RotationProviderOptionSchema),
  /** `depends`: decided per run (mysql, generic-webhook); `none`: the provider never executes */
  previousCredential: z.enum(['retained', 'cutover', 'depends', 'none']),
  supportsExecute: z.boolean(),
  supportsRetire: z.boolean(),
  gatewayCapable: z.boolean(),
  minIntervalMinutes: z.number().int(),
  maxIntervalMinutes: z.number().int().optional(),
  credentialLifetimeMinutes: z.number().int().optional(),
  docsUrl: z.string().optional(),
});
export type RotationProviderDescriptor = z.infer<typeof RotationProviderDescriptorSchema>;

export const RotationProvidersResponseSchema = z.object({
  providers: z.array(RotationProviderDescriptorSchema),
});
export type RotationProvidersResponse = z.infer<typeof RotationProvidersResponseSchema>;

/**
 * A schedule running a provider that cuts the old credential over (or may: `depends`) causes
 * downtime for every consumer that has not re-read the secret yet. Scheduling one needs explicit
 * acknowledgement (`acknowledgeCutover: true`), matching the warning other vendors show.
 */
export function rotationNeedsCutoverAcknowledgement(
  descriptor: Pick<RotationProviderDescriptor, 'previousCredential'>
): boolean {
  return descriptor.previousCredential === 'cutover' || descriptor.previousCredential === 'depends';
}

/** Default and bounds for the wait between a retained rotation and its automatic retire. */
export const ROTATION_DEFAULT_GRACE_MINUTES = 60;
export const ROTATION_MAX_GRACE_MINUTES = 7 * 24 * 60;
/** Longest schedule: one year. */
export const ROTATION_MAX_INTERVAL_MINUTES = 366 * 24 * 60;

export const PutRotationConfigRequestSchema = z.object({
  provider: z.string().min(1),
  /**
   * Every option, credential or not. Credential options (`secret: true` in the catalog) are
   * write-only: omit one to keep the stored value (when the provider is unchanged), send "" to
   * remove it. Non-credential options are replaced as a whole.
   */
  options: z.record(z.string()).default({}),
  /** minutes between scheduled rotations; null = manual only ("Rotate now") */
  intervalMinutes: z.number().int().positive().max(ROTATION_MAX_INTERVAL_MINUTES).nullable().default(null),
  /** minutes between a retained rotation and its automatic retire */
  graceMinutes: z.number().int().positive().max(ROTATION_MAX_GRACE_MINUTES).default(ROTATION_DEFAULT_GRACE_MINUTES),
  /** retire the previous credential automatically after the grace period (consumer barrier
   *  honoured, never forced). Only for providers that support retire. */
  autoRetire: z.boolean().default(false),
  /** required when scheduling a provider that cuts over — see rotationNeedsCutoverAcknowledgement */
  acknowledgeCutover: z.boolean().optional(),
});
export type PutRotationConfigRequest = z.input<typeof PutRotationConfigRequestSchema>;

export const RotationRunStatusSchema = z.enum(['succeeded', 'failed']);

export const RotationConfigSchema = z.object({
  key: z.string(),
  provider: z.string(),
  /** non-credential options only */
  options: z.record(z.string()),
  /** names of the credential options that have a stored value (values are never returned) */
  secretOptionsSet: z.array(z.string()),
  intervalMinutes: z.number().int().nullable(),
  graceMinutes: z.number().int(),
  autoRetire: z.boolean(),
  cutoverAcknowledgedAt: z.string().nullable(),
  nextRunAt: z.string().nullable(),
  /** when the automatic retire of the previous credential is due, if one is pending */
  retireAt: z.string().nullable(),
  lastRunAt: z.string().nullable(),
  lastStatus: RotationRunStatusSchema.nullable(),
  lastError: z.string().nullable(),
  lastRetiredAt: z.string().nullable(),
  createdBy: z.string().nullable(),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type RotationConfig = z.infer<typeof RotationConfigSchema>;

export const RunRotationResponseSchema = z.object({
  summary: z.string(),
  /** the provider that ran, for the follow-up `secrets retire --provider` hint */
  provider: z.string(),
  previousCredential: z.enum(['retained', 'cutover']),
  supportsRetire: z.boolean(),
  /** the secret's version after the rotation was stored */
  version: z.number().int(),
  /** when the previous credential will be retired automatically, if autoRetire scheduled it */
  retireAt: z.string().nullable(),
});
export type RunRotationResponse = z.infer<typeof RunRotationResponseSchema>;

/** Parses "45m", "12h", "30d" or "2w" into minutes for rotation schedules. */
export function parseRotationInterval(spec: string): number {
  const match = /^(\d+)\s*(m|h|d|w)$/.exec(spec.trim());
  if (!match) throw new Error(`Invalid interval "${spec}" (expected e.g. "45m", "12h", "30d", "2w")`);
  const n = Number(match[1]);
  const minutes = n * { m: 1, h: 60, d: 1440, w: 10080 }[match[2] as 'm' | 'h' | 'd' | 'w'];
  if (minutes <= 0) throw new Error(`Interval "${spec}" must be positive`);
  return minutes;
}

/** "45m" / "12h" / "30d" for display. */
export function formatRotationInterval(minutes: number): string {
  if (minutes % 10080 === 0) return `${minutes / 10080}w`;
  if (minutes % 1440 === 0) return `${minutes / 1440}d`;
  if (minutes % 60 === 0) return `${minutes / 60}h`;
  return `${minutes}m`;
}

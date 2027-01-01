import { z } from 'zod';

export * from './entitlements.js';
export * from './permissions.js';
export * from './audit-streams.js';
export * from './rotation-configs.js';
export * from './secret-folders.js';
export * from './generator.js';
import { GeneratorSpecSchema, KEYPAIR_ALGORITHMS, KEYPAIR_FORMATS } from './generator.js';
import { ROOT_FOLDER, SecretFolderPathSchema } from './secret-folders.js';
import { PlanIdSchema } from './entitlements.js';
export * from './cloud-sync.js';
export * from './token-access.js';
import { TokenAccessSchema } from './token-access.js';
export * from './workload-identity.js';
export * from './workspace-encryption.js';
export * from './kms.js';
import { KmsScopesSchema } from './kms.js';
export * from './agents.js';
export * from './policy.js';
export * from './dynamic-secrets.js';
export * from './agent-proxy.js';
export * from './access-requests.js';
export * from './environment-snapshots.js';
export * from './agent-approvals.js';
export * from './validators.js';
import { SecretTypeSchema, ValidationIssueSchema, SecretTypeMetadataSchema } from './validators.js';

/** Secret keys must be UPPER_SNAKE_CASE, matching common env-var conventions. */
export const SECRET_KEY_REGEX = /^[A-Z][A-Z0-9_]*$/;

export const SlugSchema = z
  .string()
  .min(1)
  .max(64)
  .regex(/^[a-z0-9][a-z0-9-]*$/, 'must be lowercase alphanumeric with dashes');

/** Derives a URL/CLI-safe slug from a free-form display name: lowercase, non-alphanumerics
 *  collapsed to single dashes, leading/trailing dashes trimmed, capped at SlugSchema's 64-char
 *  max. Can return "" for input with no letters or digits (e.g. all emoji/punctuation) — callers
 *  must treat an empty result as a validation error rather than passing it on. This is the one
 *  source of truth for slug derivation; server, web, and CLI all import it rather than keeping
 *  their own copies. */
export function slugify(value: string): string {
  return value
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/(^-|-$)/g, '')
    .slice(0, 64)
    .replace(/-$/, '');
}

/** Case-folds a secret key so any casing a caller sends (or types back later — e.g. a route's
 *  `:key` path param) resolves to the same stored identifier: `fooBar`, `FOO_BAR`, and
 *  `foo_bar` are all `FOO_BAR`. Exported so every place that receives a raw key string — not
 *  just `SecretKeySchema` below — can normalize before doing a lookup. */
export function normalizeSecretKey(key: string): string {
  return key.toUpperCase();
}

/** Case is normalized before validation (see `normalizeSecretKey`) — accepting mixed case and
 *  folding it is friendlier than rejecting it outright (this mirrors the `.toUpperCase()` the
 *  `secrets/import` route already applied ad hoc before validating each incoming key).
 *  Everything else about the key still has to be UPPER_SNAKE_CASE-shaped after folding — this
 *  only forgives casing, not stray characters like `-` or spaces. Since this is a shared schema,
 *  the normalization applies uniformly wherever a key is validated (CLI, web UI, direct API
 *  calls), not just one entry point. */
export const SecretKeySchema = z
  .string()
  .min(1)
  .max(256)
  .transform(normalizeSecretKey)
  .pipe(
    z
      .string()
      .regex(
        SECRET_KEY_REGEX,
        'keys must be UPPER_SNAKE_CASE (e.g. DATABASE_URL)'
      )
  );

/** Normalizes a tag for storage/comparison: lowercase + trim, so "PII" and "pii" (or " pii ")
 *  are treated as the same tag (spec: "Tags on secrets + tag-based search"). Shared between
 *  server-side write validation and web-UI autocomplete/filtering so both agree on identity. */
export function normalizeTag(tag: string): string {
  return tag.trim().toLowerCase();
}

/** A single normalized tag value. */
export const TagSchema = z
  .string()
  .trim()
  .min(1, 'tag cannot be empty')
  .max(64, 'tag must be 64 characters or fewer')
  .transform(normalizeTag);

/** A tag list for a secret write: each value normalized, duplicates (after normalization)
 *  collapsed, capped at a sane count so one secret can't accumulate an unbounded tag list. */
export const SecretTagsSchema = z
  .array(TagSchema)
  .max(50, 'a secret can have at most 50 tags')
  .transform(tags => Array.from(new Set(tags)));

export const RoleSchema = z.enum(['owner', 'admin', 'developer', 'read-only']);
export type Role = z.infer<typeof RoleSchema>;


export const SecretTypeHintSchema = z.enum([
  'string',
  'multiline',
  'json',
  'url',
  'boolean',
  'number',
  'certificate',
  'private-key',
]);
export type SecretTypeHint = z.infer<typeof SecretTypeHintSchema>;
export const SECRET_TYPE_HINTS = SecretTypeHintSchema.options;

/** Fallback used for a workspace that has no `WorkspaceDefaultEnvironment` rows of its own —
 *  in practice only brand-new workspaces created before this list became per-workspace
 *  configurable, or the rare workspace-creation retry path. See
 *  `WorkspaceDefaultEnvironmentSchema` below for the owner/admin-editable, DB-backed version
 *  every workspace is seeded with going forward. */
export const DEFAULT_ENVIRONMENTS = [
  'development',
  'staging',
  'production',
] as const;

// ---------- Domain entities (as returned by the API) ----------

export const WorkspaceSchema = z.object({
  id: z.string(),
  /** account this workspace is addressed under — slugs are unique per owner, not globally, so
   *  two different accounts can each have their own workspace with the same slug. */
  ownerId: z.string(),
  slug: SlugSchema,
  name: z.string(),
  createdAt: z.string(),
  /** Subscription tier. Optional so clients (CLI) tolerate older servers that don't send it. */
  plan: PlanIdSchema.optional(),
});
export type Workspace = z.infer<typeof WorkspaceSchema>;

/** One entry in a workspace's owner/admin-managed default-environments list — see the schema
 *  doc comment on `WorkspaceDefaultEnvironment` for what seeds/reads it. */
export const WorkspaceDefaultEnvironmentSchema = z.object({
  id: z.string(),
  workspaceId: z.string(),
  slug: SlugSchema,
  name: z.string(),
  position: z.number().int(),
  createdAt: z.string(),
});
export type WorkspaceDefaultEnvironment = z.infer<
  typeof WorkspaceDefaultEnvironmentSchema
>;

export const CreateDefaultEnvironmentRequestSchema = z.object({
  slug: SlugSchema,
  /** defaults to the slug if omitted, matching CreateEnvironmentRequestSchema's convention */
  name: z.string().min(1).optional(),
});
export type CreateDefaultEnvironmentRequest = z.infer<
  typeof CreateDefaultEnvironmentRequestSchema
>;

export const ProjectSchema = z.object({
  id: z.string(),
  workspaceId: z.string(),
  /** denormalized from the parent workspace's ownerId at creation time; see WorkspaceSchema. */
  ownerId: z.string(),
  slug: SlugSchema,
  name: z.string(),
  createdAt: z.string(),
  /** display-only grouping label ("team/backend"); null = ungrouped. Never part of the slug. */
  folder: z.string().nullable().optional(),
});
export type Project = z.infer<typeof ProjectSchema>;

export const EnvironmentSchema = z.object({
  id: z.string(),
  projectId: z.string(),
  slug: SlugSchema,
  name: z.string(),
  parentId: z.string().nullable(),
  parentSlug: z.string().nullable().optional(),
  lockedAt: z.string().nullable(),
  createdAt: z.string(),
  /** ephemeral/preview environments auto-expire — see Rotation/Environments in the spec */
  isEphemeral: z.boolean().default(false),
  expiresAt: z.string().nullable().default(null),
  sourceBranch: z.string().nullable().optional(),
  /** live count of non-deleted secrets defined directly in this environment; only populated
   *  by the environments-list endpoint (cheap to compute there), not on single-environment reads */
  secretCount: z.number().int().optional(),
  /** count of keys this environment resolves from its inheritance chain that it doesn't
   *  shadow locally (i.e. `secretCount` is the "overridden" half, this is the "inherited"
   *  half) — lets the board show how far a sandbox has diverged from its base. Only
   *  populated by the environments-list endpoint; 0 for a parentless environment. */
  inheritedKeyCount: z.number().int().optional(),
  /** newest of this environment's own audit-log activity or any of its secrets' updatedAt,
   *  ISO timestamp; null if there's been no activity since creation. Board-only, populated by
   *  the environments-list endpoint. */
  lastActivityAt: z.string().nullable().optional(),
  /** persistent, non-deletable environment anchoring a board column — see
   *  docs/features/environment-board.md. Always false for a sandbox. */
  isBase: z.boolean().default(false),
  /** id of the user who created this environment, for "delete your own sandbox" — null for
   *  environments seeded at project creation or created by a service token. */
  createdById: z.string().nullable().optional(),
  /** stable, user-editable order among siblings sharing the same parent (board columns among
   *  bases; sandbox cards within a column/parent). See POST .../environments/reorder. */
  position: z.number().int().default(0),
  /** whether members may set per-user PersonalOverride values in this environment; off by
   *  default for new environments. Toggling it off deletes every existing override for the
   *  environment. See PATCH .../environments/:envSlug. */
  personalConfigsEnabled: z.boolean().default(false),
  /** the requesting actor's effective role *for this specific environment* — "owner"/"admin"
   *  mirror their workspace-wide role (always full access), "developer"/"read-only" reflect
   *  the resolved AccessGrant (env-level grant wins over project-level). Populated by the
   *  environments-list and single-environment endpoints for user actors only; the web UI uses
   *  it to gray out write actions (add/edit/delete/rollback/restore) before the user clicks
   *  into a 403, since workspace role alone doesn't determine grant-scoped access. */
  myRole: RoleSchema.nullable().optional(),
});
export type Environment = z.infer<typeof EnvironmentSchema>;

export const WorkspaceMemberSchema = z.object({
  id: z.string(),
  workspaceId: z.string(),
  userId: z.string(),
  email: z.string(),
  name: z.string(),
  role: RoleSchema,
  createdAt: z.string(),
  /** workspace-scope custom role (docs/feature/08-custom-roles.md), if any */
  customRoleId: z.string().nullable().optional(),
  customRoleName: z.string().nullable().optional(),
});
export type WorkspaceMember = z.infer<typeof WorkspaceMemberSchema>;

// ---------- Invites & member management ----------

/** Role an invite/role-change can target. OWNER is deliberately excluded from invites (you
 *  can't invite someone straight to ownership) but included in role-change, since promoting/
 *  demoting an existing member to/from OWNER is a real (tightly-gated) operation. */
export const InviteRoleSchema = z.enum(['admin', 'developer', 'read-only']);
export type InviteRole = z.infer<typeof InviteRoleSchema>;

export const NormalizedEmailSchema = z.string().email().transform(email => email.toLowerCase());

export const CreateInviteRequestSchema = z.object({
  email: NormalizedEmailSchema,
  role: InviteRoleSchema,
});
export type CreateInviteRequest = z.infer<typeof CreateInviteRequestSchema>;

export const WorkspaceInviteSchema = z.object({
  id: z.string(),
  workspaceId: z.string(),
  email: z.string(),
  role: RoleSchema,
  status: z.enum(['pending', 'accepted', 'revoked']),
  invitedByEmail: z.string().nullable(),
  createdAt: z.string(),
  expiresAt: z.string().nullable(),
});
export type WorkspaceInvite = z.infer<typeof WorkspaceInviteSchema>;

/** Returned once, at creation time only — the raw bearer token for the invite link. */
export const WorkspaceInviteCreatedSchema = WorkspaceInviteSchema.extend({
  token: z.string(),
});
export type WorkspaceInviteCreated = z.infer<
  typeof WorkspaceInviteCreatedSchema
>;

/** Public (unauthenticated) view of an invite, for the accept-invite page before login. */
export const PublicInviteSchema = z.object({
  workspaceSlug: z.string(),
  workspaceName: z.string(),
  email: z.string(),
  role: RoleSchema,
  expiresAt: z.string().nullable(),
});
export type PublicInvite = z.infer<typeof PublicInviteSchema>;

export const ChangeMemberRoleRequestSchema = z.object({
  role: RoleSchema,
});
export type ChangeMemberRoleRequest = z.infer<
  typeof ChangeMemberRoleRequestSchema
>;

// ---------- Per-project / per-environment access grants ----------

/** Only DEVELOPER/READ_ONLY are meaningful grant roles — see authorize()'s docs for why
 *  OWNER/ADMIN stay workspace-wide governance concepts. */
export const GrantRoleSchema = z.enum(['developer', 'read-only']);
export type GrantRole = z.infer<typeof GrantRoleSchema>;

export const CreateAccessGrantRequestSchema = z.object({
  memberId: z.string(),
  /** omit for a project-wide grant; set to scope the grant to one environment */
  environmentSlug: z.string().optional(),
  /** limits the grant to this folder and everything below it; requires `environmentSlug` */
  folderPath: SecretFolderPathSchema.optional(),
  role: GrantRoleSchema.optional(),
  /** project-scope custom role; replaces `role` */
  customRoleId: z.string().optional(),
  /** ISO time the grant stops working; omit for a permanent grant. */
  expiresAt: z.string().datetime({ offset: true }).optional(),
});
export type CreateAccessGrantRequest = z.infer<
  typeof CreateAccessGrantRequestSchema
>;

export const AccessGrantSchema = z.object({
  id: z.string(),
  memberId: z.string(),
  memberEmail: z.string(),
  projectId: z.string(),
  environmentId: z.string().nullable(),
  environmentSlug: z.string().nullable(),
  /** null = the whole environment (or project) */
  folderPath: z.string().nullable().default(null),
  role: GrantRoleSchema,
  createdAt: z.string(),
  /** null = permanent */
  expiresAt: z.string().nullable(),
  /** the AccessRequest that produced this grant, if any */
  requestId: z.string().nullable(),
  customRoleId: z.string().nullable().optional(),
  customRoleName: z.string().nullable().optional(),
});
export type AccessGrant = z.infer<typeof AccessGrantSchema>;

// ---------- Trusted IPs (per-environment network allowlist) ----------

export const CreateTrustedIpRequestSchema = z.object({
  /** full CIDR (e.g. "203.0.113.0/24") or a bare IP (auto-widened to /32 or /128) */
  cidr: z.string(),
});
export type CreateTrustedIpRequest = z.infer<
  typeof CreateTrustedIpRequestSchema
>;

export const TrustedIpSchema = z.object({
  id: z.string(),
  environmentId: z.string(),
  cidr: z.string(),
  format: z.enum(['ipv4', 'ipv6']),
  createdAt: z.string(),
});
export type TrustedIp = z.infer<typeof TrustedIpSchema>;

/** See docs/features/secret-visibility.md. `unmasked` always shows its real value in list/get
 *  responses; `masked` (default) is today's behavior — hidden until revealed, by any actor
 *  with read access; `restricted` can never be revealed to a `user` actor (dashboard/CLI-as-
 *  a-person) through any route — only a `token` actor (ServiceToken) can retrieve it. */
export const SecretVisibilitySchema = z.enum([
  'masked',
  'unmasked',
  'restricted',
]);
export type SecretVisibility = z.infer<typeof SecretVisibilitySchema>;

/** Table/JSON placeholder the CLI prints in place of a restricted secret's value. */
export const RESTRICTED_PLACEHOLDER = '[RESTRICTED]';

/** Masked view of a secret (default for list/read operations). */
export const SecretSummarySchema = z.object({
  id: z.string(),
  environmentId: z.string(),
  key: z.string(),
  /** docs/features/14-folders.md — "/" is the root folder */
  folderPath: z.string().default(ROOT_FOLDER),
  /** set when the secret comes from a folder import rather than this folder itself */
  importedFrom: z.object({ environmentSlug: z.string(), path: z.string() }).nullable().optional(),
  visibility: SecretVisibilitySchema,
  /** absent when `visibility` is `restricted` and the requesting actor is a `user` — the
   *  value (not even its masked trailing characters) is withheld entirely. See `restricted`. */
  maskedValue: z.string().optional(), // e.g. "••••••••"
  /** present when `visibility` is `unmasked` (real value, no reveal click needed) — or when a
   *  personal override is active on an otherwise-restricted row (the override is the user's
   *  own value, independent of the canonical restricted secret; see the design doc's "Open
   *  questions"). */
  value: z.string().optional(),
  /** true when this row's real value was withheld from a `user` actor because the secret (or
   *  a `${...}` reference it composes) is `restricted` and no personal override applies. */
  restricted: z.boolean().optional(),
  typeHint: SecretTypeHintSchema,
  /** Typed content validator — see docs/features/secret-value-validators.md. Additive to (not a
   *  replacement for) `typeHint` above, which drives input *rendering*; this drives *content
   *  validation* on write. Defaults to STRING (no content validation) for every pre-existing
   *  secret, so nothing changes until someone opts in. */
  type: SecretTypeSchema.default('STRING'),
  /** When true, a validation failure blocks the write (422) instead of just warning. */
  enforceValidation: z.boolean().default(false),
  /** the rules last used to generate this secret's value, null when it never was; absent for a
   *  restricted secret (the rules give away the length) */
  generatorSpec: GeneratorSpecSchema.nullable().optional(),
  /** true when this secret has at least one unresolved validation warning (persisted at the
   *  last write that produced one) — backs the row's warning badge without a second round-trip
   *  per row. Only populated by the list endpoint, same posture as `commentCount`. */
  hasValidationIssues: z.boolean().optional(),
  /** Pre-extracted, non-sensitive type metadata (certificate subject/expiry, JWT expiry) — see
   *  `SecretTypeMetadataSchema`'s doc comment. Withheld (never even the shape) for a `RESTRICTED`
   *  secret viewed by a `user` actor, same gate as `maskedValue`/`isReference` in
   *  `visibilityFields` — see that function's doc comment for why. */
  typeMetadata: SecretTypeMetadataSchema.optional(),
  note: z.string().nullable(),
  version: z.number().int(),
  createdBy: z.string().nullable(),
  updatedAt: z.string(),
  createdAt: z.string(),
  /** set when this key isn't defined directly in the requested environment but falls
   *  through from a parent via inheritance */
  inheritedFrom: z.string().nullable().optional(),
  /** set when this key's value is `${...}` reference syntax rather than a literal */
  isReference: z.boolean().optional(),
  /** set when the current user has a personal override active for this key */
  hasPersonalOverride: z.boolean().optional(),
  /** set when this secret has a previous version fetchable via `--previous` (see Rotation) */
  hasPreviousVersion: z.boolean().optional(),
  /** ISO timestamp after which `--previous` stops serving the pre-rotation value; null means
   *  no time limit was set on the grace window */
  rotationGraceUntil: z.string().nullable().optional(),
  /** optional expiry date (spec: "Expiring secrets") — warnings only, never enforced */
  expiresAt: z.string().nullable().optional(),
  /** optional rotation-reminder cadence in days (spec: "Rotation reminders per secret") */
  rotationReminderIntervalDays: z.number().int().nullable().optional(),
  /** when this secret's value was last changed — `rotatedAt` if it's ever gone through
   *  `rotate`, otherwise the most recent version's createdAt. Used to compute rotation-due
   *  state (see `isRotationDue`) client-side, in the CLI, and by the scheduled lifecycle job. */
  lastRotatedAt: z.string().nullable().optional(),
  /** freeform, normalized (lowercase + trim) tags assigned to this secret (spec: "Tags on
   *  secrets + tag-based search"). Visible to anyone who can see the secret at all — not
   *  sensitive, same as key names. */
  tags: z.array(z.string()).optional(),
  /** number of entries in this secret's comment thread (see SecretComment) — surfaced on the
   *  row so the comment/mention feature is discoverable without opening the panel first. */
  commentCount: z.number().int().optional(),
  /** docs/features/secret-usage-attribution.md — denormalized off `SecretAccessRollup`, null
   *  means never read since that column existed (see `Secret.lastReadAt`'s doc comment). Backs
   *  the row's "never read" badge. */
  lastReadAt: z.string().nullable().optional(),
});
export type SecretSummary = z.infer<typeof SecretSummarySchema>;

/** Revealed view of a secret; only returned by the explicit reveal endpoint. */
export const SecretRevealedSchema = SecretSummarySchema.extend({
  value: z.string(),
}).omit({ maskedValue: true });
export type SecretRevealed = z.infer<typeof SecretRevealedSchema>;

export const SecretVersionSchema = z.object({
  id: z.string(),
  secretId: z.string(),
  version: z.number().int(),
  value: z.string().optional(), // only present when explicitly revealed
  createdBy: z.string().nullable(),
  createdAt: z.string(),
  changeType: z.enum([
    'create',
    'update',
    'rollback',
    'rename',
    'delete',
    'rotate',
  ]),
  /** true when Vaultic generated this version's value */
  generated: z.boolean().optional(),
});
export type SecretVersion = z.infer<typeof SecretVersionSchema>;

// ---------- Trash / soft-delete restore ----------

/** How long a soft-deleted secret stays restorable before the background job hard-deletes it. */
export const SECRET_TRASH_RETENTION_DAYS = 30;

export const TrashedSecretSchema = z.object({
  id: z.string(),
  environmentId: z.string(),
  key: z.string(),
  folderPath: z.string().default(ROOT_FOLDER),
  typeHint: SecretTypeHintSchema,
  note: z.string().nullable(),
  version: z.number().int(),
  deletedAt: z.string(),
  /** ISO timestamp after which the background job hard-deletes this secret for good */
  purgesAt: z.string(),
});
export type TrashedSecret = z.infer<typeof TrashedSecretSchema>;

// ---------- Data retention (GDPR storage limitation, Art. 5(1)(e)) ----------

/** How long an AuditLogEntry is kept before the background retention job hard-deletes it is now
 *  per-plan — see `ENTITLEMENTS[plan].auditRetentionDays` in ./entitlements.js and
 *  lib/retention.ts's purgeExpiredAuditLog, which runs one deleteMany per plan tier. */

/** How long a resolved (accepted/revoked) WorkspaceInvite is kept before purge. A still-PENDING
 *  invite is purged as soon as it's past its own `expiresAt` instead — it's already unusable by
 *  then, unlike a resolved invite which stays as a short-lived historical record. */
export const WORKSPACE_INVITE_RETENTION_DAYS = 30;

// ---------- Rotation ----------

const hasOneValueSource = (body: { value?: string; generate?: unknown }) =>
  (body.value === undefined) !== (body.generate === undefined);
const ONE_VALUE_SOURCE = { message: 'Provide either "value" or "generate"' };

export const RotateSecretRequestSchema = z
  .object({
    value: z.string().optional(),
    /** have the server generate the new value; `true` reuses the rules stored on the secret */
    generate: z.union([z.literal(true), GeneratorSpecSchema]).optional(),
    /** e.g. "1h", "30m", "2d" — how long the pre-rotation value stays fetchable via
     *  `secrets get KEY --previous`. Omit for no time limit. */
    graceWindow: z.string().optional(),
  })
  .refine(hasOneValueSource, ONE_VALUE_SOURCE);
export type RotateSecretRequest = z.infer<typeof RotateSecretRequestSchema>;

/**
 * Provider-assisted rotation *execution*, run server-side so the CLI (and any other client)
 * never needs direct network access or credentials to talk to the target system (e.g. a
 * customer's Postgres). The server resolves the secret's current value from storage, runs the
 * provider, and returns the new value to store via the existing `/secrets/:key/rotate` endpoint
 * — execution and storage stay two separate calls.
 */
export const ExecuteRotationRequestSchema = z.object({
  /** rotation provider id, e.g. "postgres" — must be one the server implements */
  provider: z.string(),
  /** Deprecated compatibility field. Ignored by the server; current value is resolved there. */
  currentValue: z.string().optional(),
  /** provider-specific flags, e.g. { role, adminConnString, newPassword } for postgres */
  options: z.record(z.string().optional()).optional(),
});
export type ExecuteRotationRequest = z.infer<
  typeof ExecuteRotationRequestSchema
>;

/**
 * What happened to the pre-rotation credential when the provider ran.
 *
 * - `retained` — it still authenticates against the target system, so the secret's grace window
 *   genuinely keeps consumers working until the credential is retired.
 * - `cutover`  — it stopped working the moment the rotation ran. Consumers that have not yet
 *   re-read the secret are already failing, and the grace window cannot help them.
 */
export const PreviousCredentialStateSchema = z.enum(['retained', 'cutover']);
export type PreviousCredentialState = z.infer<
  typeof PreviousCredentialStateSchema
>;

export const ExecuteRotationResponseSchema = z.object({
  /** the new value to store as the secret's next version */
  newValue: z.string(),
  /** one-line human-readable description of what was rotated, printed by the CLI */
  summary: z.string(),
  /** whether the pre-rotation credential survived — decides whether a grace window means
   *  anything. Optional so this CLI keeps working against a server predating two-phase
   *  rotation, where the answer is unknown rather than "cutover". */
  previousCredential: PreviousCredentialStateSchema.optional(),
  /** whether this provider implements retirement at all, so the CLI knows a second phase exists */
  supportsRetire: z.boolean().optional(),
});
export type ExecuteRotationResponse = z.infer<
  typeof ExecuteRotationResponseSchema
>;

/**
 * Phase two of provider-assisted rotation: invalidating the credential the *previous* value
 * names, once consumers have had a grace window to pick up the new one. Only meaningful for
 * providers that reported `previousCredential: "retained"`.
 */
export const RetireRotationRequestSchema = z.object({
  /** rotation provider id — must match the one used to execute the rotation */
  provider: z.string(),
  /** the same provider-specific flags passed to execution, e.g. { role, adminConnString } */
  options: z.record(z.string().optional()).optional(),
});
export type RetireRotationRequest = z.infer<typeof RetireRotationRequestSchema>;

export const RetireRotationResponseSchema = z.object({
  /** one-line human-readable description of what was retired, printed by the CLI */
  summary: z.string(),
});
export type RetireRotationResponse = z.infer<
  typeof RetireRotationResponseSchema
>;

/** Parses durations like "1h", "30m", "2d" into milliseconds. Shared by the server (grace
 *  windows, share-link expiry) and the CLI (`--expires-in`, `--remind-every`). */
export function parseDurationMs(spec: string): number {
  const match = /^(\d+)(s|m|h|d)$/.exec(spec.trim());
  if (!match)
    throw new Error(
      `Invalid duration "${spec}" (expected e.g. "30m", "1h", "2d")`
    );
  const value = Number(match[1]);
  const unitMs = { s: 1000, m: 60_000, h: 3_600_000, d: 86_400_000 }[
    match[2] as 's' | 'm' | 'h' | 'd'
  ];
  return value * unitMs;
}

// ---------- Secret expiry & rotation reminders ----------

/** How many days before `expiresAt` the "expiring soon" state (and webhook/notification)
 *  kicks in, unless overridden server-side via SECRET_EXPIRY_WARNING_DAYS. */
export const DEFAULT_SECRET_EXPIRY_WARNING_DAYS = 7;

/**
 * Single source of truth for "is this secret expiring soon / already expired", used by the
 * web UI's row badges, `vaultic status`/`vaultic secrets list`, and the server's scheduled lifecycle
 * job — so the three surfaces agree on when a secret counts as expiring.
 */
export function secretExpiryState(
  expiresAt: string | null | undefined,
  now: Date = new Date(),
  warningDays: number = DEFAULT_SECRET_EXPIRY_WARNING_DAYS
): 'expired' | 'expiring' | null {
  if (!expiresAt) return null;
  const expiresAtMs = new Date(expiresAt).getTime();
  const nowMs = now.getTime();
  if (expiresAtMs <= nowMs) return 'expired';
  if (expiresAtMs - nowMs <= warningDays * 86_400_000) return 'expiring';
  return null;
}

/**
 * Is a secret overdue for rotation? `lastRotatedAt` is `rotatedAt` if the secret has ever
 * gone through `rotate`, otherwise the most recent version's `createdAt` (see
 * `SecretSummarySchema.lastRotatedAt`'s doc comment for why).
 */
export function isRotationDue(
  rotationReminderIntervalDays: number | null | undefined,
  lastRotatedAt: string | null | undefined,
  now: Date = new Date()
): boolean {
  if (!rotationReminderIntervalDays || !lastRotatedAt) return false;
  const lastRotatedMs = new Date(lastRotatedAt).getTime();
  return (
    now.getTime() - lastRotatedMs >= rotationReminderIntervalDays * 86_400_000
  );
}

export const ServiceTokenSchema = z.object({
  id: z.string(),
  name: z.string(),
  workspaceId: z.string(),
  projectId: z.string().nullable(),
  environmentId: z.string().nullable(),
  /** null = every folder in scope */
  folderPath: z.string().nullable().default(null),
  access: TokenAccessSchema,
  secretsAccess: z.boolean(),
  certificatesAccess: z.boolean(),
  /** KMS keys and operations it may use, as "key:operation" */
  kmsScopes: z.array(z.string()).optional(),
  expiresAt: z.string().nullable(),
  createdAt: z.string(),
  lastUsedAt: z.string().nullable(),
  revokedAt: z.string().nullable(),
});
export type ServiceToken = z.infer<typeof ServiceTokenSchema>;

/** Returned once, at creation time only. */
export const ServiceTokenCreatedSchema = ServiceTokenSchema.extend({
  token: z.string(),
});
export type ServiceTokenCreated = z.infer<typeof ServiceTokenCreatedSchema>;

export const AuditLogEntrySchema = z.object({
  id: z.string(),
  workspaceId: z.string(),
  projectId: z.string().nullable(),
  environmentId: z.string().nullable(),
  actorType: z.enum(['user', 'token', 'agent']),
  actorId: z.string().nullable(),
  actorLabel: z.string(),
  action: z.string(), // e.g. "secret.created", "secret.revealed"
  targetKey: z.string().nullable(),
  source: z.enum(['ui', 'cli', 'api', 'token', 'mcp']),
  ip: z.string().nullable(),
  /** Set only when `actorType: "agent"`. */
  agentSessionId: z.string().nullable(),
  onBehalfOfUserId: z.string().nullable(),
  /** Set only on `secrets.imported` entries written by `vaultic import <source>` (e.g.
   *  "import:doppler") — see docs/features/migration-importers.md. */
  importSource: z.string().nullable(),
  /** Set only on `environment.exported` entries: what the CLI fetched the values for (`run`,
   *  `mount`, `export`, …). Self-reported by the client. */
  client: z.string().nullable(),
  createdAt: z.string(),
});
export type AuditLogEntry = z.infer<typeof AuditLogEntrySchema>;

// ---------- Notifications ----------

/** `type` is a plain string (not a fixed union) — see the schema comment on the server's
 *  Notification.type column for why: more types are landing right after workspace_invite. */
export const NotificationSchema = z.object({
  id: z.string(),
  type: z.string(),
  refId: z.string().nullable(),
  refType: z.string().nullable(),
  data: z.record(z.string(), z.unknown()).nullable(),
  read: z.boolean(),
  readAt: z.string().nullable(),
  createdAt: z.string(),
});
export type Notification = z.infer<typeof NotificationSchema>;

export const NotificationListResponseSchema = z.object({
  notifications: z.array(NotificationSchema),
  unreadCount: z.number(),
});
export type NotificationListResponse = z.infer<
  typeof NotificationListResponseSchema
>;

// ---------- Comments + @mentions on secrets ----------
// (spec: docs/features/collaboration-and-hygiene-features.md Part 1)

/** Matches an `@token` mention in comment text: `@` followed by one or more word/./-/_
 *  characters. Deliberately permissive about what a token can contain (so `@jane.doe`,
 *  `@jane_doe`, or `@jane` all parse as one mention) — resolving a token to an actual workspace
 *  member is a separate step (`resolveMentions`) that only matches real handles, so an overly
 *  permissive token regex here just means "not a mention" tokens are silently ignored rather
 *  than mis-parsed. Shared between the server's mention-resolution-on-comment-write and the web
 *  UI's autocomplete/highlighting, so both agree on what counts as a mention. */
export const MENTION_TOKEN_REGEX = /@([a-zA-Z0-9][a-zA-Z0-9._-]*)/g;

/** Extracts the raw `@token` strings (without the leading `@`) from a comment body, in order of
 *  first appearance, deduplicated case-insensitively. */
export function extractMentionTokens(body: string): string[] {
  const seen = new Set<string>();
  const tokens: string[] = [];
  for (const match of body.matchAll(MENTION_TOKEN_REGEX)) {
    const token = match[1];
    const key = token.toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      tokens.push(token);
    }
  }
  return tokens;
}

/** Canonical mention handle(s) for a workspace member: their display name (the same string
 *  MembersView.tsx shows as "Name") with whitespace stripped and lowercased — e.g. "Jane Doe"
 *  -> "janedoe" — plus their email's local-part as a fallback, so both `@janedoe` and
 *  `@jane.doe`-style (matching `jane.doe@example.com`) mentions resolve. Exported so the web
 *  autocomplete and the server's mention resolver always derive the exact same handles. */
export function mentionHandlesFor(member: {
  name: string;
  email: string;
}): string[] {
  const handles = new Set<string>();
  const nameHandle = member.name.toLowerCase().replace(/\s+/g, '');
  if (nameHandle) handles.add(nameHandle);
  const localPart = member.email.split('@')[0]?.toLowerCase();
  if (localPart) handles.add(localPart);
  return Array.from(handles);
}

/** Resolves the `@token` mentions found in `body` to the subset of `members` they refer to
 *  (case-insensitive match against `mentionHandlesFor`). This is the single source of truth for
 *  "who does this comment mention" — used server-side to decide who gets a `secret_mention`
 *  notification (see `notifications.ts`/`secret-comments.ts`) and can be reused client-side for
 *  highlighting. A mention can never resolve to anyone outside `members`, by construction — the
 *  caller is responsible for passing only actual workspace members, which is what keeps a
 *  mention from leaking a notification to someone outside the workspace. */
export function resolveMentions<T extends { name: string; email: string }>(
  body: string,
  members: T[]
): T[] {
  const tokens = new Set(extractMentionTokens(body).map(t => t.toLowerCase()));
  if (tokens.size === 0) return [];
  return members.filter(member =>
    mentionHandlesFor(member).some(h => tokens.has(h))
  );
}

/** A comment on a secret's operational thread — not a general chat feature, just short
 *  operational context ("rotated 2026-07-01, next due October"). `authorId`/`authorName`/
 *  `authorEmail` are null when the comment was created by a service token (no User to
 *  attribute it to — same reasoning as `SecretVersion.createdBy` being nullable). */
export const SecretCommentSchema = z.object({
  id: z.string(),
  secretId: z.string(),
  authorId: z.string().nullable(),
  authorName: z.string().nullable(),
  authorEmail: z.string().nullable(),
  body: z.string(),
  createdAt: z.string(),
  /** null until the comment has been edited at least once */
  editedAt: z.string().nullable(),
});
export type SecretComment = z.infer<typeof SecretCommentSchema>;

const SecretCommentBodySchema = z
  .string()
  .trim()
  .min(1, 'comment cannot be empty')
  .max(4000, 'comment must be 4000 characters or fewer');

export const CreateSecretCommentRequestSchema = z.object({
  body: SecretCommentBodySchema,
});
export type CreateSecretCommentRequest = z.infer<
  typeof CreateSecretCommentRequestSchema
>;

export const UpdateSecretCommentRequestSchema = z.object({
  body: SecretCommentBodySchema,
});
export type UpdateSecretCommentRequest = z.infer<
  typeof UpdateSecretCommentRequestSchema
>;

// ---------- Auth ----------

export const LoginRequestSchema = z.object({
  email: NormalizedEmailSchema,
  password: z.string().min(1),
});
export type LoginRequest = z.infer<typeof LoginRequestSchema>;

/** Self-service email signup — the "Email" option on the signup page. Unlike LoginRequestSchema
 *  the password has a real minimum here: login must accept whatever is already stored (including
 *  passwords set before any policy change), signup is where the policy is actually applied.
 *  `turnstileToken` and `website` back docs/features/signup-spam-prevention.md Layers 2 and 4:
 *  `turnstileToken` is the Cloudflare Turnstile widget response (required only when the server
 *  reports Turnstile configured — see AuthProvidersSchema); `website` is a honeypot field the
 *  web form renders off-screen — a real user never populates it, so a non-empty value here means
 *  the caller is a bot and the server responds with a fake success rather than rejecting it (see
 *  auth.ts's `/register` handler for why: an outright error just teaches the bot to detect and
 *  strip the field). */
export const RegisterRequestSchema = z.object({
  email: NormalizedEmailSchema,
  password: z.string().min(8, 'password must be at least 8 characters'),
  name: z.string().trim().min(1, 'name is required').max(80),
  turnstileToken: z.string().optional(),
  website: z.string().max(200).optional(),
});
export type RegisterRequest = z.infer<typeof RegisterRequestSchema>;

/** GET /auth/providers — which of the four signup/login options this deployment can actually
 *  offer, so the web app renders only the buttons that work rather than ones that 400 on an
 *  unconfigured server. `sso: true` means the server can *serve* SAML, not that any particular
 *  email has a connection (that's POST /sso/discover). `turnstileSiteKey` is non-null exactly
 *  when Cloudflare Turnstile is configured (see lib/turnstile.ts) — it's the public site key
 *  itself, not just a boolean, since the web form needs it to render the widget and Turnstile
 *  site keys are public by construction (they ship inside the widget markup regardless). */
export const AuthProvidersSchema = z.object({
  github: z.boolean(),
  google: z.boolean(),
  email: z.boolean(),
  sso: z.boolean(),
  webAppUrl: z.string(),
  turnstileSiteKey: z.string().nullable(),
});
export type AuthProviders = z.infer<typeof AuthProvidersSchema>;

export const AuthResponseSchema = z.object({
  token: z.string(),
  user: z.object({
    id: z.string(),
    email: z.string(),
    name: z.string(),
  }),
});
export type AuthResponse = z.infer<typeof AuthResponseSchema>;

// ---------- Requests ----------

/** "at least one of slug/name" — an explicitly provided slug is still strictly validated
 *  (SlugSchema, no silent normalization); when only name is given the server derives
 *  slug = slugify(name). Keeps both optional at the schema level so scripted/IaC callers
 *  that only ever sent `slug` keep working unchanged. */
const AT_LEAST_ONE_SLUG_OR_NAME = 'either slug or name is required';

export const CreateWorkspaceRequestSchema = z
  .object({
    slug: SlugSchema.optional(),
    name: z.string().min(1).optional(),
  })
  .refine(v => v.slug !== undefined || v.name !== undefined, {
    message: AT_LEAST_ONE_SLUG_OR_NAME,
  });
export type CreateWorkspaceRequest = z.infer<
  typeof CreateWorkspaceRequestSchema
>;

export const CreateProjectRequestSchema = z
  .object({
    slug: SlugSchema.optional(),
    name: z.string().min(1).optional(),
    /** defaults to development/staging/production if omitted */
    environments: z.array(z.string()).optional(),
  })
  .refine(v => v.slug !== undefined || v.name !== undefined, {
    message: AT_LEAST_ONE_SLUG_OR_NAME,
  });
export type CreateProjectRequest = z.infer<typeof CreateProjectRequestSchema>;

export const CreateEnvironmentRequestSchema = z
  .object({
    slug: SlugSchema.optional(),
    name: z.string().min(1).optional(),
    /** slug of an existing environment in the same project to inherit unset keys from */
    inherits: z.string().optional(),
    /** flags this as an ephemeral/preview environment; pair with ttlDays and/or expiresAt */
    ephemeral: z.boolean().optional(),
    /** convenience: sets expiresAt to now + ttlDays */
    ttlDays: z.number().positive().optional(),
    /** explicit expiry timestamp (ISO), takes precedence over ttlDays if both are given */
    expiresAt: z.string().datetime().optional(),
    /** creates a new board column instead of a sandbox — requires ADMIN+ and can't be combined
     *  with `inherits` (a base environment is always parentless). See environment-board.md. */
    isBase: z.boolean().optional(),
  })
  .refine(v => v.slug !== undefined || v.name !== undefined, {
    message: AT_LEAST_ONE_SLUG_OR_NAME,
  });
export type CreateEnvironmentRequest = z.infer<
  typeof CreateEnvironmentRequestSchema
>;

export const DuplicateEnvironmentRequestSchema = z
  .object({
    targetSlug: SlugSchema.optional(),
    targetName: z.string().min(1).optional(),
    mode: z.enum(['values', 'keys-only', 'link']).default('values'),
  })
  .refine(v => v.targetSlug !== undefined || v.targetName !== undefined, {
    message: 'either targetSlug or targetName is required',
  });
export type DuplicateEnvironmentRequest = z.infer<
  typeof DuplicateEnvironmentRequestSchema
>;

/** Reorders one sibling group at a time — either every board column (base environments) or
 *  every child of one specific parent — by giving their slugs in the desired order. The set
 *  must be exactly that sibling group, not a subset, so no position value is left stale. */
export const ReorderEnvironmentsRequestSchema = z.object({
  items: z.array(z.string()).min(1),
});
export type ReorderEnvironmentsRequest = z.infer<
  typeof ReorderEnvironmentsRequestSchema
>;

/** Renames an environment (name and/or slug) and/or flips its `personalConfigsEnabled`
 *  switch. At least one field must be present. Unlike create, slug here is never derived
 *  from name — an explicit rename shouldn't silently change the URL-facing slug too. */
export const UpdateEnvironmentRequestSchema = z
  .object({
    name: z.string().min(1).optional(),
    slug: SlugSchema.optional(),
    personalConfigsEnabled: z.boolean().optional(),
  })
  .refine(
    v =>
      v.name !== undefined ||
      v.slug !== undefined ||
      v.personalConfigsEnabled !== undefined,
    {
      message:
        'at least one of name, slug, or personalConfigsEnabled is required',
    }
  );
export type UpdateEnvironmentRequest = z.infer<
  typeof UpdateEnvironmentRequestSchema
>;

export const PromoteEnvironmentRequestSchema = z.object({
  to: z.string().min(1),
  /** Restrict the promote to this subset of keys (still bounded by the from/to diff — a key not
   *  actually changed is a no-op even if listed). Omit to promote every changed/missing key. */
  keys: z.array(z.string()).optional(),
  /** promote only this folder and everything below it; omitted = the whole environment */
  path: SecretFolderPathSchema.optional(),
});
export type PromoteEnvironmentRequest = z.infer<
  typeof PromoteEnvironmentRequestSchema
>;

export const PromoteEnvironmentResultSchema = z.object({
  promoted: z.array(z.string()),
  created: z.array(z.string()),
  updated: z.array(z.string()),
  targetOnly: z.array(z.string()),
  unchanged: z.array(z.string()),
});
export type PromoteEnvironmentResult = z.infer<
  typeof PromoteEnvironmentResultSchema
>;

export const SetSecretRequestSchema = z.object({
  value: z.string().optional(),
  /** have the server generate the value: nobody sees it, and the rules are kept on the secret */
  generate: GeneratorSpecSchema.optional(),
  typeHint: SecretTypeHintSchema.optional(),
  /** omit to leave unchanged (defaults to STRING on create) — see docs/features/secret-value-validators.md. */
  type: SecretTypeSchema.optional(),
  /** omit to leave unchanged (defaults to false on create). */
  enforceValidation: z.boolean().optional(),
  note: z.string().optional(),
  /** omit to leave unchanged, null to clear, an ISO datetime string to set (see "Expiring
   *  secrets" in the spec) */
  expiresAt: z.string().datetime().nullable().optional(),
  /** omit to leave unchanged, null to clear, a positive integer (days) to set (see
   *  "Rotation reminders" in the spec) */
  rotationReminderIntervalDays: z
    .number()
    .int()
    .positive()
    .nullable()
    .optional(),
  /** omit to leave tags unchanged, an array (possibly empty, to clear all tags) to replace
   *  the full tag set — normalized/deduped by SecretTagsSchema (see "Tags on secrets"). */
  tags: SecretTagsSchema.optional(),
  /** omit to leave unchanged (defaults to "masked" on create). Since this endpoint always
   *  carries a new `value`, it's the only place a `restricted` secret can be loosened to a
   *  less-restrictive tier (see docs/features/secret-visibility.md) — UpdateSecretMetadataRequest
   *  below rejects that transition. */
  visibility: SecretVisibilitySchema.optional(),
}).refine(hasOneValueSource, ONE_VALUE_SOURCE);
export type SetSecretRequest = z.infer<typeof SetSecretRequestSchema>;

/** `POST .../secrets/generate-keypair`: writes both halves as two secrets, or neither. */
export const GenerateKeypairRequestSchema = z
  .object({
    privateKey: SecretKeySchema,
    publicKey: SecretKeySchema,
    algorithm: z.enum(KEYPAIR_ALGORITHMS).default('ed25519'),
    format: z.enum(KEYPAIR_FORMATS).default('pem'),
    /** replace both existing secrets (the previous pair stays fetchable, like any rotation) */
    rotate: z.boolean().default(false),
    graceWindow: z.string().optional(),
    /** visibility of the private key, "masked" when omitted. The public key is "unmasked". */
    visibility: SecretVisibilitySchema.optional(),
    publicVisibility: SecretVisibilitySchema.optional(),
    /** set on both secrets; omitted ones keep what an existing secret has */
    expiresAt: z.string().datetime().optional(),
    rotationReminderIntervalDays: z.number().int().positive().optional(),
    tags: SecretTagsSchema.optional(),
  })
  .refine((b) => b.privateKey !== b.publicKey, { path: ['publicKey'], message: 'Must differ from the private key' });
export type GenerateKeypairRequest = z.input<typeof GenerateKeypairRequestSchema>;

/** Metadata-only update — same expiresAt/rotationReminderIntervalDays/tags semantics as
 *  SetSecretRequestSchema, but doesn't touch the secret's value or create a new version.
 *  Lets `vaultic secrets set KEY --expires-in 90d` (no value) adjust just these fields. */
export const UpdateSecretMetadataRequestSchema = z.object({
  /** omit to leave unchanged — same field as SetSecretRequestSchema.type, settable without a
   *  new value since changing a secret's declared type doesn't require re-encrypting it. */
  type: SecretTypeSchema.optional(),
  enforceValidation: z.boolean().optional(),
  expiresAt: z.string().datetime().nullable().optional(),
  rotationReminderIntervalDays: z
    .number()
    .int()
    .positive()
    .nullable()
    .optional(),
  /** omit to leave tags unchanged, an array (possibly empty, to clear all tags) to replace
   *  the full tag set. */
  tags: SecretTagsSchema.optional(),
  /** omit to leave unchanged. May only tighten (e.g. masked -> restricted), never loosen a
   *  restricted secret — this endpoint never carries a new value, and loosening without one
   *  would defeat the point of "restricted" (see SetSecretRequestSchema.visibility). The
   *  server rejects a loosening attempt here with 400. */
  visibility: SecretVisibilitySchema.optional(),
});
export type UpdateSecretMetadataRequest = z.infer<
  typeof UpdateSecretMetadataRequestSchema
>;

export const RenameSecretRequestSchema = z
  .object({
    newKey: SecretKeySchema.optional(),
    /** moves the secret to this folder */
    newPath: SecretFolderPathSchema.optional(),
  })
  .refine(v => v.newKey !== undefined || v.newPath !== undefined, {
    message: 'provide newKey, newPath, or both',
  });
export type RenameSecretRequest = z.infer<typeof RenameSecretRequestSchema>;

export const SetPersonalOverrideRequestSchema = z.object({
  value: z.string(),
});
export type SetPersonalOverrideRequest = z.infer<
  typeof SetPersonalOverrideRequestSchema
>;

/** A link covers 1-25 secrets from a single environment — see
 *  docs/features/multi-secret-share-links.md's Non-goals ("not a bulk-export tool"). */
export const MAX_SHARE_LINK_KEYS = 25;
/** Aggregate plaintext size cap across every key on a link, checked before any KMS/encryption
 *  work — matches the posture other write-adjacent endpoints use. */
export const MAX_SHARE_LINK_BYTES = 256 * 1024;

export const CreateShareLinkRequestSchema = z.object({
  /** e.g. "1h", "30m", "2d" */
  expiresIn: z.string().optional(),
  maxViews: z.number().int().positive().optional(),
});
export type CreateShareLinkRequest = z.infer<
  typeof CreateShareLinkRequestSchema
>;

/** Body for `POST {base}/share` — one or more keys from the same environment, one expiry/max-views
 *  policy for the whole set. The single-key route (`POST {base}/secrets/:key/share`) is a thin
 *  wrapper over the same underlying create path with a one-element `keys` array. */
export const CreateMultiShareLinkRequestSchema = CreateShareLinkRequestSchema.extend({
  keys: z.array(z.string()).min(1).max(MAX_SHARE_LINK_KEYS),
});
export type CreateMultiShareLinkRequest = z.infer<
  typeof CreateMultiShareLinkRequestSchema
>;

export const ShareLinkCreatedSchema = z.object({
  token: z.string(),
  keys: z.array(z.string()),
  expiresAt: z.string().nullable(),
  maxViews: z.number().nullable(),
});
export type ShareLinkCreated = z.infer<typeof ShareLinkCreatedSchema>;

/** `GET /share/:token` — metadata only, does not decrypt any value or count as a view. */
export const SharePublicInfoSchema = z.object({
  keys: z.array(z.string()),
  viewCount: z.number(),
  maxViews: z.number().nullable(),
  expiresAt: z.string().nullable(),
});
export type SharePublicInfo = z.infer<typeof SharePublicInfoSchema>;

export const SharePublicRevealItemSchema = z.object({
  key: z.string(),
  value: z.string(),
});
export type SharePublicRevealItem = z.infer<typeof SharePublicRevealItemSchema>;

/** `POST /share/:token/reveal` — the explicit click-to-reveal action; decrypts every item and
 *  counts as exactly one view regardless of how many keys are on the link. */
export const SharePublicRevealSchema = SharePublicInfoSchema.extend({
  items: z.array(SharePublicRevealItemSchema),
});
export type SharePublicReveal = z.infer<typeof SharePublicRevealSchema>;

// ---------- Webhooks ----------

/** Every event a webhook (generic or Slack) can subscribe to. `member.*` now fires for real —
 *  see the invite/role-change/remove-member API under `/workspaces/:slug/members` and
 *  `/workspaces/:slug/invites`. */
export const WEBHOOK_EVENTS = [
  'secret.created',
  'secret.updated',
  'secret.deleted',
  'secret.restored',
  'secret.revealed',
  'secret.rotated',
  'secret.expiring',
  'secret.expired',
  'secret.rotation_due',
  'secret.rotation_failed',
  'environment.created',
  'environment.duplicated',
  'environment.promoted',
  'environment.expired',
  'token.created',
  'token.revoked',
  /** A workload exchanged a federated OIDC token for a short-lived Vaultic token — payload
   *  carries the matched trust rule and the workload's subject claims, not a token value. */
  'workload.authenticated',
  'member.invited',
  'member.joined',
  'member.removed',
  'member.role_changed',
  'cloudsync.applied',
  'cloudsync.failed',
  'access_review.started',
  'access_review.completed',
  'access_request.created',
  'access_request.approved',
  'access_request.denied',
  'access_request.break_glass',
  'access_grant.expired',
  'audit_stream.failing',
] as const;
export type WebhookEvent = (typeof WEBHOOK_EVENTS)[number];

export const CreateWebhookRequestSchema = z.object({
  url: z.string().url(),
  events: z.array(z.enum(WEBHOOK_EVENTS)).min(1),
  kind: z.enum(['generic', 'slack']).default('generic'),
});
export type CreateWebhookRequest = z.infer<typeof CreateWebhookRequestSchema>;

export const WebhookSchema = z.object({
  id: z.string(),
  workspaceId: z.string(),
  kind: z.enum(['generic', 'slack']),
  url: z.string(),
  events: z.array(z.string()),
  disabledAt: z.string().nullable(),
  createdAt: z.string(),
});
export type Webhook = z.infer<typeof WebhookSchema>;

export const WebhookCreatedSchema = WebhookSchema.extend({
  /** the HMAC signing secret — returned once, at creation, for GENERIC webhooks only */
  secret: z.string().nullable(),
});
export type WebhookCreated = z.infer<typeof WebhookCreatedSchema>;

export const WebhookDeliverySchema = z.object({
  id: z.string(),
  event: z.string(),
  statusCode: z.number().nullable(),
  success: z.boolean(),
  error: z.string().nullable(),
  durationMs: z.number().nullable(),
  createdAt: z.string(),
});
export type WebhookDelivery = z.infer<typeof WebhookDeliverySchema>;

export const RollbackSecretRequestSchema = z.object({
  version: z.number().int().positive(),
});
export type RollbackSecretRequest = z.infer<typeof RollbackSecretRequestSchema>;

export const CreateServiceTokenRequestSchema = z
  .object({
    name: z.string().min(1),
    projectSlug: z.string().optional(),
    environmentSlug: z.string().optional(),
    /** limits the token to this folder and everything below it; requires `environmentSlug` */
    folderPath: SecretFolderPathSchema.optional(),
    access: TokenAccessSchema.default('read'),
    expiresInDays: z.number().int().positive().optional(),
    secretsAccess: z.boolean().default(true),
    certificatesAccess: z.boolean().default(false),
    kmsScopes: KmsScopesSchema.default([]),
  })
  .refine((v) => v.secretsAccess || v.certificatesAccess || v.kmsScopes.length > 0, {
    message: 'Enable at least one of Secrets Management, Certificate Manager or KMS',
    path: ['secretsAccess'],
  });
export type CreateServiceTokenRequest = z.infer<
  typeof CreateServiceTokenRequestSchema
>;

export const ImportSecretsRequestSchema = z.object({
  secrets: z.record(z.string(), z.string()),
  prefix: z.string().optional(),
  /** destination folder */
  path: SecretFolderPathSchema.default(ROOT_FOLDER),
  overwrite: z.boolean().default(false),
  /** Free-text provenance tag (e.g. `import:doppler`), recorded on the resulting SecretVersion
   *  and AuditLogEntry rows — see docs/features/migration-importers.md. Omitted for a plain
   *  `vaultic import <file>`, so existing callers are unaffected. */
  source: z.string().max(64).optional(),
});
export type ImportSecretsRequest = z.input<typeof ImportSecretsRequestSchema>;

/** Import source kinds `vaultic import <source>` supports — see
 *  docs/features/migration-importers.md. Exported so CLI dispatch and docs generation share one
 *  source of truth for the recognized source names. */
export const IMPORT_SOURCE_KINDS = [
  'doppler',
  'vault',
  'aws-secrets-manager',
  'aws-ssm',
  'gcp',
  'azure-keyvault',
  '1password',
  'infisical',
  'env-files',
] as const;
export type ImportSourceKind = (typeof IMPORT_SOURCE_KINDS)[number];

// ---------- Git integration (inbound webhook -> ephemeral/preview environments) ----------

export const CreateGitIntegrationRequestSchema = z.object({
  owner: z.string().min(1),
  repo: z.string().min(1),
  /** glob-style, single `*` wildcard, e.g. "preview/*" (default) */
  branchPattern: z.string().min(1).default('preview/*'),
  /** slug of an existing environment new preview environments inherit unset keys from */
  previewEnvironmentTemplate: z.string().optional(),
  defaultTtlDays: z.number().int().positive().default(7),
});
export type CreateGitIntegrationRequest = z.infer<
  typeof CreateGitIntegrationRequestSchema
>;

export const GitIntegrationSchema = z.object({
  id: z.string(),
  projectId: z.string(),
  provider: z.literal('github'),
  owner: z.string(),
  repo: z.string(),
  branchPattern: z.string(),
  previewEnvironmentTemplate: z.string().nullable(),
  defaultTtlDays: z.number(),
  /** the webhook URL to configure on GitHub (Settings -> Webhooks -> Add webhook) */
  webhookUrl: z.string(),
  createdAt: z.string(),
});
export type GitIntegration = z.infer<typeof GitIntegrationSchema>;

export const GitIntegrationCreatedSchema = GitIntegrationSchema.extend({
  /** the HMAC signing secret (GitHub's "Secret" field) — returned once, at creation only */
  webhookSecret: z.string(),
});
export type GitIntegrationCreated = z.infer<typeof GitIntegrationCreatedSchema>;

// ---------- Environment matrix (for web UI) ----------

export const EnvironmentMatrixSchema = z.object({
  environments: z.array(EnvironmentSchema),
  rows: z.array(
    z.object({
      key: z.string(),
      cells: z.record(
        z.string(), // environmentId
        z
          .object({
            maskedValue: z.string(),
            secretId: z.string(),
            version: z.number(),
            isReference: z.boolean().optional(),
          })
          .nullable() // null => missing in this environment
      ),
    })
  ),
});
export type EnvironmentMatrix = z.infer<typeof EnvironmentMatrixSchema>;

export const EnvironmentDiffSchema = z.object({
  added: z.array(z.string()),
  removed: z.array(z.string()),
  changed: z.array(z.string()),
  unchanged: z.array(z.string()),
});
export type EnvironmentDiff = z.infer<typeof EnvironmentDiffSchema>;

// ---------- .vaultic.yaml project config ----------

export const ProjectConfigSchema = z.object({
  version: z.literal(1),
  workspace: z.string(),
  project: z.string(),
  default_environment: z.string().default('development'),
  /** folder used when a command gets no `--path` */
  path: SecretFolderPathSchema.optional(),
  branch_mapping: z.record(z.string(), z.string()).optional(),
  export: z
    .object({
      format: z
        .enum(['dotenv', 'json', 'yaml', 'shell', 'appsettings'])
        .default('dotenv'),
      path: z.string().default('.env'),
      include: z.array(z.string()).default(['*']),
      exclude: z.array(z.string()).default([]),
      /** appsettings format only: section-separator for nested keys, e.g.
       *  CONNECTIONSTRINGS__DEFAULTCONNECTION -> { ConnectionStrings: { DefaultConnection } } */
      delimiter: z.string().default('__'),
      /** appsettings format only: namespaces every exported secret under one top-level key
       *  instead of merging at the root of the file */
      section: z.string().optional(),
      /** appsettings format only: reserved for a future PascalCase-per-segment key transform —
       *  v1 always preserves keys as-is (uppercase), see docs/features/dotnet-appsettings-export.md */
      pascal_case: z.boolean().default(false),
    })
    .partial()
    .optional(),
  /** Defaults for `vaultic run --mount` and `vaultic mount`. */
  mount: z
    .object({
      path: z.string().min(1).default('.env'),
      format: z.enum(['dotenv', 'json', 'yaml', 'shell']),
      /** the mount disappears after this many reads; null = no limit */
      max_reads: z.number().int().positive().nullable(),
      backend: z.enum(['pipe', 'fuse']),
    })
    .partial()
    .optional(),
  hooks: z
    .object({
      post_sync: z.string().optional(),
    })
    .optional(),
});
export type ProjectConfig = z.infer<typeof ProjectConfigSchema>;

export function maskValue(value: string): string {
  if (value.length <= 4) return '••••••••';
  return '••••••••' + value.slice(-4);
}

// ---------- Secrets Health (workspace-wide dashboard) ----------

/** Default "last changed" threshold for the Stale Secrets tab, in days. */
export const DEFAULT_STALE_SECRET_DAYS = 180;

/** Default no-activity threshold for the Inactive Configs tab, in days. */
export const DEFAULT_INACTIVE_CONFIG_DAYS = 30;

const SecretsHealthLocationSchema = z.object({
  projectSlug: SlugSchema,
  projectName: z.string(),
  environmentSlug: SlugSchema,
  environmentName: z.string(),
});

export const StaleSecretSchema = SecretsHealthLocationSchema.extend({
  key: z.string(),
  folderPath: z.string().default(ROOT_FOLDER),
  /** rotatedAt if ever rotated, otherwise the most recent version's createdAt — same
   *  definition as `SecretSummary.lastRotatedAt`. */
  lastChangedAt: z.string(),
});
export type StaleSecret = z.infer<typeof StaleSecretSchema>;

export const ExpiredReminderSchema = SecretsHealthLocationSchema.extend({
  key: z.string(),
  folderPath: z.string().default(ROOT_FOLDER),
  state: z.enum(['expired', 'rotation_due']),
  expiresAt: z.string().nullable(),
  rotationReminderIntervalDays: z.number().int().nullable(),
  lastChangedAt: z.string(),
});
export type ExpiredReminder = z.infer<typeof ExpiredReminderSchema>;

export const InactiveConfigSchema = SecretsHealthLocationSchema.extend({
  environmentId: z.string(),
  /** null means no audit log activity has ever been recorded for this environment. */
  lastActivityAt: z.string().nullable(),
});
export type InactiveConfig = z.infer<typeof InactiveConfigSchema>;

export const SecretsHealthSchema = z.object({
  staleDays: z.number().int(),
  inactiveDays: z.number().int(),
  stale: z.array(StaleSecretSchema),
  expiredReminders: z.array(ExpiredReminderSchema),
  inactiveConfigs: z.array(InactiveConfigSchema),
});
export type SecretsHealth = z.infer<typeof SecretsHealthSchema>;

/** One secret within a duplicate-value group (see `DuplicateValueGroupSchema`) — identifiers
 *  only, deliberately no value/masked-value field: this feature must never surface the shared
 *  value itself, only the fact that these secrets share *a* value. */
export const DuplicateValueMemberSchema = SecretsHealthLocationSchema.extend({
  key: z.string(),
  folderPath: z.string().default(ROOT_FOLDER),
});
export type DuplicateValueMember = z.infer<typeof DuplicateValueMemberSchema>;

/** A group of two or more secrets (canonical values only, not personal overrides — see
 *  collaboration-and-hygiene-features.md Part 2's "Open questions") that currently share the
 *  same decrypted value, as evidenced by their `SecretVersion.valueHmac`s matching. Served by
 *  its own endpoint (`GET /workspaces/:slug/secrets-health/duplicate-values`), separate from
 *  the other three Secrets Health tabs, so the web UI can show it with its own loading state
 *  rather than block the fast tabs on it. */
export const DuplicateValueGroupSchema = z.object({
  count: z.number().int(),
  members: z.array(DuplicateValueMemberSchema),
});
export type DuplicateValueGroup = z.infer<typeof DuplicateValueGroupSchema>;

export const DuplicateValuesResponseSchema = z.object({
  groups: z.array(DuplicateValueGroupSchema),
  /** true if at least one visible secret's current version hasn't been HMAC-indexed yet
   *  (null valueHmac) — e.g. a version written before this feature existed. Lets the UI show
   *  a "results may be incomplete" notice instead of silently under-reporting duplicates. */
  incomplete: z.boolean(),
});
export type DuplicateValuesResponse = z.infer<
  typeof DuplicateValuesResponseSchema
>;

/** Request body for "Search by Secret Value": the plaintext to look for. Always sent as a POST
 *  body, never a query string, so it never lands in server access logs or browser history. */
export const SearchSecretsByValueRequestSchema = z.object({
  value: z.string().min(1, 'value is required'),
});
export type SearchSecretsByValueRequest = z.infer<
  typeof SearchSecretsByValueRequestSchema
>;

/** One secret whose *current* value exactly matches the searched-for value — identifiers only,
 *  same minimal-disclosure shape as `DuplicateValueMemberSchema`: this feature confirms a match
 *  exists, never echoes the value (or the search input) back. */
export const SecretValueMatchSchema = SecretsHealthLocationSchema.extend({
  key: z.string(),
  folderPath: z.string().default(ROOT_FOLDER),
});
export type SecretValueMatch = z.infer<typeof SecretValueMatchSchema>;

export const SearchSecretsByValueResponseSchema = z.object({
  matches: z.array(SecretValueMatchSchema),
  /** true if at least one visible, searchable secret's current version hasn't been HMAC-indexed
   *  yet (null valueHmac) and was therefore excluded — mirrors `DuplicateValuesResponse.incomplete`. */
  incomplete: z.boolean(),
});
export type SearchSecretsByValueResponse = z.infer<
  typeof SearchSecretsByValueResponseSchema
>;

/** One secret elsewhere in the workspace whose current value names the target secret via a
 *  `${...}` reference — the "Secret References" row action's answer to "where is this used?".
 *  `referenceText` is the literal token found (e.g. `${DB_HOST}` or `${staging/DB_HOST}`), not
 *  the resolved value — this feature never surfaces anyone's secret value. */
export const SecretReferenceUsageSchema = SecretsHealthLocationSchema.extend({
  key: z.string(),
  folderPath: z.string().default(ROOT_FOLDER),
  referenceText: z.string(),
});
export type SecretReferenceUsage = z.infer<typeof SecretReferenceUsageSchema>;

export const SecretReferencesResponseSchema = z.object({
  usages: z.array(SecretReferenceUsageSchema),
  /** true if at least one visible RESTRICTED secret was skipped during the scan — a RESTRICTED
   *  secret's value can never be inspected again for a user actor (see secret-visibility.md), so
   *  it's excluded rather than decrypted, meaning results may be incomplete. */
  incomplete: z.boolean(),
});
export type SecretReferencesResponse = z.infer<
  typeof SecretReferencesResponseSchema
>;

// ---------- Secret usage attribution & blast-radius analysis ----------
// (docs/features/secret-usage-attribution.md) — the join between AuditLogEntry (who read what)
// and the `${...}` reference graph (references.ts/resolve.ts) that neither answered on its own.

/** Discriminates a consumer/blast-radius actor row. `workload` is a federated read (see
 *  docs/features/workload-identity-federation-v1.md) attributed to the matched trust *rule*
 *  rather than the ephemeral per-run token it minted — distinct from a plain `token` (an
 *  admin-created ServiceToken) even though both are `ActorType.TOKEN` under the hood, because
 *  conflating them would show "token: workload:github:acme/backend-api" identically to a real
 *  static CI credential, losing the one distinction that matters here (one row per workflow, not
 *  per run). */
export const SecretUsageActorTypeSchema = z.enum(['user', 'token', 'agent', 'workload']);
export type SecretUsageActorType = z.infer<typeof SecretUsageActorTypeSchema>;

/** One distinct actor that has read or revealed a secret — a `SecretAccessRollup` row, joined to
 *  a display label. Never includes the value itself, only that it was read. */
export const SecretConsumerSchema = z.object({
  actorType: SecretUsageActorTypeSchema,
  /** e.g. "alice@acme.com" (user), "token:ci-deploy" (token), "agent:release-bot" (agent), or
   *  "workload:github:acme/backend-api@main" (workload) — same "type:name" convention as
   *  `AuditLogEntry.actorLabel`. Suffixed with " (revoked)"/" (disabled)" when the underlying
   *  token/agent no longer exists or is disabled, so a stale consumer row doesn't read as live. */
  actorLabel: z.string(),
  firstSeenAt: z.string(),
  lastSeenAt: z.string(),
  readCount: z.number().int(),
  revealCount: z.number().int(),
  /** see `SecretAccessRollup.bulkReadCount`'s doc comment — always <= readCount. */
  bulkReadCount: z.number().int(),
});
export type SecretConsumer = z.infer<typeof SecretConsumerSchema>;

export const SecretConsumersResponseSchema = z.object({
  consumers: z.array(SecretConsumerSchema),
});
export type SecretConsumersResponse = z.infer<
  typeof SecretConsumersResponseSchema
>;

/** One secret elsewhere in the workspace whose value transitively resolves back to the target
 *  (`A -> B -> C`: C is a depth-2 dependent of A) — the transitive closure of
 *  `SecretReferenceUsageSchema`'s one-level reverse lookup. */
export const SecretDependentSchema = SecretsHealthLocationSchema.extend({
  key: z.string(),
  folderPath: z.string().default(ROOT_FOLDER),
  referenceText: z.string(),
  /** 1 = directly references the target; 2+ = reaches it through intermediate secrets. */
  depth: z.number().int(),
});
export type SecretDependent = z.infer<typeof SecretDependentSchema>;

export const SecretDependentsResponseSchema = z.object({
  dependents: z.array(SecretDependentSchema),
  incomplete: z.boolean(),
});
export type SecretDependentsResponse = z.infer<
  typeof SecretDependentsResponseSchema
>;

/** Minimal location+key identifier for a dependent secret inside a blast-radius summary —
 *  same minimal-disclosure shape as `DuplicateValueMemberSchema`, no reference text needed here
 *  since the summary only needs to say *how many* and *which*, not *how*. */
export const BlastRadiusDependentSchema = SecretsHealthLocationSchema.extend({
  key: z.string(),
  folderPath: z.string().default(ROOT_FOLDER),
});
export type BlastRadiusDependent = z.infer<typeof BlastRadiusDependentSchema>;

export const BlastRadiusConsumerSchema = z.object({
  actorType: SecretUsageActorTypeSchema,
  actorLabel: z.string(),
  lastSeenAt: z.string(),
});
export type BlastRadiusConsumer = z.infer<typeof BlastRadiusConsumerSchema>;

/** Combined "what breaks if I rotate/delete this" summary shown before both actions, in the CLI
 *  and web — see the design doc's CLI example. `recentConsumers` is capped/windowed (last 7
 *  days) rather than every consumer ever, since this is a confirmation prompt, not a report. */
export const BlastRadiusSchema = z.object({
  key: z.string(),
  folderPath: z.string().default(ROOT_FOLDER),
  dependents: z.array(BlastRadiusDependentSchema),
  dependentsIncomplete: z.boolean(),
  /** consumers seen within the last 7 days, most recent first — capped at 10 for the prompt;
   *  see `consumerCount` for the true total. */
  recentConsumers: z.array(BlastRadiusConsumerSchema),
  /** total distinct consumers ever recorded, not just the windowed `recentConsumers` above. */
  consumerCount: z.number().int(),
  /** cloud-sync target names (e.g. "aws-secrets-manager") configured on the secret's environment
   *  — these pull the whole environment, so they're blast-radius even with zero individual
   *  consumer reads recorded. */
  cloudSyncTargets: z.array(z.string()),
  /** true when at least one consumer read this within the last 24h ("this is live") — the CLI's
   *  single loudest signal for "don't rotate this without warning someone first". */
  liveWithinLast24h: z.boolean(),
});
export type BlastRadius = z.infer<typeof BlastRadiusSchema>;

/** Default "never read" threshold for the Unused Secrets tab, in days — matches the design doc's
 *  `?days=90` example. */
export const DEFAULT_UNUSED_SECRET_DAYS = 90;

export const UnusedSecretSchema = SecretsHealthLocationSchema.extend({
  key: z.string(),
  folderPath: z.string().default(ROOT_FOLDER),
  /** null means never read since `Secret.lastReadAt` existed (see that column's doc comment) —
   *  distinct from "not read in `days`", which also covers this case. */
  lastReadAt: z.string().nullable(),
  /** true when every recorded read of this secret was a bulk environment-wide fetch, never an
   *  individually-targeted one — a weaker "used" signal (see `SecretAccessRollup.bulkReadCount`'s
   *  doc comment). False (not just "no data") when there's no read activity at all. */
  bulkOnly: z.boolean(),
});
export type UnusedSecret = z.infer<typeof UnusedSecretSchema>;

export const UnusedSecretsResponseSchema = z.object({
  days: z.number().int(),
  /** ISO timestamp the workspace's one-off usage backfill finished, or null while it's still
   *  pending — the caller must show a "collecting data since <date>" banner instead of `secrets`
   *  when null, since every secret would otherwise look unread on day one (see
   *  `Workspace.secretUsageBackfilledAt`'s doc comment). */
  collectingSince: z.string().nullable(),
  secrets: z.array(UnusedSecretSchema),
});
export type UnusedSecretsResponse = z.infer<
  typeof UnusedSecretsResponseSchema
>;

/** Bulk "move to trash" from the Unused Secrets tab/CLI — always routes through the existing
 *  30-day trash (see SECRET_TRASH_RETENTION_DAYS above), never a hard delete, same as the
 *  single-secret delete route it reuses. */
export const BulkDeleteUnusedSecretsRequestSchema = z.object({
  items: z
    .array(
      z.object({
        projectSlug: SlugSchema,
        environmentSlug: SlugSchema,
        key: z.string(),
        folderPath: SecretFolderPathSchema.default(ROOT_FOLDER),
      })
    )
    .min(1),
});
export type BulkDeleteUnusedSecretsRequest = z.input<
  typeof BulkDeleteUnusedSecretsRequestSchema
>;

export const BulkDeleteUnusedSecretsResponseSchema = z.object({
  deleted: z.array(z.string()), // "projectSlug/environmentSlug/key"
  skipped: z.array(z.string()),
});
export type BulkDeleteUnusedSecretsResponse = z.infer<
  typeof BulkDeleteUnusedSecretsResponseSchema
>;

// ---------- SAML SSO (workspace-scoped identity provider connection) ----------

/** Lowercase letters, digits, and hyphens, matching the shape of every other user-chosen slug
 *  in the product (workspace/project/environment) — but this one is globally unique (see the
 *  `SsoConnection.slug` doc comment in schema.prisma), not scoped to a workspace or owner. */
const SSO_SLUG_PATTERN = /^[a-z0-9][a-z0-9-]{1,62}[a-z0-9]$/;

function normalizeDomain(domain: string): string {
  return domain.trim().toLowerCase().replace(/^@/, '');
}

/** A workspace's SAML 2.0 SSO configuration — the "Secure SSO" option on the signup/login page.
 *  `spEntityId` and `acsUrl` are derived server-side from `slug` + `SERVER_URL` (see
 *  `lib/saml.ts`), not stored — included here purely for display, so an admin can copy them into
 *  their IdP's app config. `loginUrl` is the browser-facing entry point (`GET /sso/:slug/login`). */
export const SsoConnectionSchema = z.object({
  id: z.string(),
  workspaceId: z.string(),
  slug: z.string(),
  idpEntityId: z.string(),
  idpSsoUrl: z.string(),
  /** PEM-encoded X.509 certificate. Never redacted in the API response — an admin needs to see
   *  it to diff against what they configured on the IdP side, and it's a public key, not a
   *  secret (it only lets you *verify* signatures, not create them). */
  idpCertificate: z.string(),
  spEntityId: z.string(),
  acsUrl: z.string(),
  loginUrl: z.string(),
  domain: z.string(),
  enforced: z.boolean(),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type SsoConnection = z.infer<typeof SsoConnectionSchema>;

export const CreateSsoConnectionRequestSchema = z.object({
  slug: z
    .string()
    .regex(
      SSO_SLUG_PATTERN,
      'lowercase letters, numbers, and hyphens only (3-64 characters)'
    ),
  idpEntityId: z.string().min(1),
  idpSsoUrl: z.string().url(),
  idpCertificate: z.string().min(1, 'IdP signing certificate is required'),
  domain: z.string().min(1).transform(normalizeDomain),
  enforced: z.boolean().optional(),
});
export type CreateSsoConnectionRequest = z.infer<
  typeof CreateSsoConnectionRequestSchema
>;

export const UpdateSsoConnectionRequestSchema = z
  .object({
    idpEntityId: z.string().min(1).optional(),
    idpSsoUrl: z.string().url().optional(),
    idpCertificate: z.string().min(1).optional(),
    domain: z.string().min(1).transform(normalizeDomain).optional(),
    enforced: z.boolean().optional(),
  })
  .refine(v => Object.values(v).some(x => x !== undefined), {
    message: 'at least one field is required',
  });
export type UpdateSsoConnectionRequest = z.infer<
  typeof UpdateSsoConnectionRequestSchema
>;

/** "Continue with SSO" on the signup/login page: the user types a work email, and this maps its
 *  domain to a connection slug so the browser can be sent to `GET /sso/:slug/login`. Deliberately
 *  a POST — the email is personal data and must not land in server access logs or browser
 *  history as a query string. */
export const SsoDiscoverRequestSchema = z.object({
  email: NormalizedEmailSchema,
});
export type SsoDiscoverRequest = z.infer<typeof SsoDiscoverRequestSchema>;

/** `slug: null` means "no SSO connection covers this domain" rather than a 404 — a wrong answer
 *  here is a normal outcome of typing a personal address into the SSO box, not an error. */
export const SsoDiscoverResponseSchema = z.object({
  slug: z.string().nullable(),
  loginUrl: z.string().nullable(),
});
export type SsoDiscoverResponse = z.infer<typeof SsoDiscoverResponseSchema>;

/** Workspace-wide summary counts backing the Certificate Manager dashboard's top row —
 *  `activeCount` and `expiringSoonCount` overlap (expiring-soon certs are still active; the
 *  dashboard shows them as separate cards for visibility, not as a partition). */
export const CertificateDashboardCountsSchema = z.object({
  total: z.number().int(),
  active: z.number().int(),
  expiringSoon: z.number().int(),
  expired: z.number().int(),
  revoked: z.number().int(),
});
export type CertificateDashboardCounts = z.infer<
  typeof CertificateDashboardCountsSchema
>;

/** One row in a breakdown list (by enrollment method / algorithm / issuing CA / expiration
 *  timeline) — just a label and a count, ordering is chosen server-side per breakdown. */
export const CertificateDashboardBucketSchema = z.object({
  label: z.string(),
  count: z.number().int(),
});
export type CertificateDashboardBucket = z.infer<
  typeof CertificateDashboardBucketSchema
>;

export const CertificateDashboardRangeSchema = z.enum(['7d', '30d', '6m']);
export type CertificateDashboardRange = z.infer<
  typeof CertificateDashboardRangeSchema
>;

/** One point on the Certificate Activity Trend chart — a day (7D/30D ranges) or a week-start
 *  date (6M range), with counts broken out by what kind of certificate event happened. */
export const CertificateActivityPointSchema = z.object({
  date: z.string(),
  issued: z.number().int(),
  renewed: z.number().int(),
  revoked: z.number().int(),
  expired: z.number().int(),
});
export type CertificateActivityPoint = z.infer<
  typeof CertificateActivityPointSchema
>;

export const CertificateDashboardSchema = z.object({
  counts: CertificateDashboardCountsSchema,
  byEnrollmentMethod: z.array(CertificateDashboardBucketSchema),
  byAlgorithm: z.array(CertificateDashboardBucketSchema),
  byIssuingCa: z.array(CertificateDashboardBucketSchema),
  expirationTimeline: z.array(CertificateDashboardBucketSchema),
  activity: z.object({
    range: CertificateDashboardRangeSchema,
    points: z.array(CertificateActivityPointSchema),
  }),
});
export type CertificateDashboard = z.infer<typeof CertificateDashboardSchema>;

// ---------- Access Review Campaigns (docs/features/access-review-campaigns.md) ----------

export const CampaignStatusSchema = z.enum(['DRAFT', 'ACTIVE', 'COMPLETED', 'CANCELLED']);
export type CampaignStatus = z.infer<typeof CampaignStatusSchema>;

export const ReviewDecisionSchema = z.enum(['PENDING', 'CERTIFIED', 'REVOKED']);
export type ReviewDecision = z.infer<typeof ReviewDecisionSchema>;

export const ReviewSubjectSchema = z.enum(['MEMBER', 'ACCESS_GRANT', 'SERVICE_TOKEN']);
export type ReviewSubject = z.infer<typeof ReviewSubjectSchema>;

export const CreateAccessReviewCampaignRequestSchema = z.object({
  name: z.string().min(1),
  /** omit/empty = whole workspace */
  projectSlugs: z.array(z.string()).default([]),
  dueAt: z.string().datetime().optional(),
  /** how often this campaign re-creates itself once completed; omit for a one-off campaign */
  recurrence: z.enum(['quarterly', 'annually']).optional(),
});
export type CreateAccessReviewCampaignRequest = z.infer<
  typeof CreateAccessReviewCampaignRequestSchema
>;

export const AccessReviewItemSchema = z.object({
  id: z.string(),
  campaignId: z.string(),
  subjectType: ReviewSubjectSchema,
  subjectId: z.string(),
  /** frozen human-readable description + usage context, stable even after the underlying row
   *  is deleted — see the doc's Data model section on why this must never be a live join */
  snapshot: z.record(z.string(), z.unknown()),
  reviewerId: z.string(),
  reviewerEmail: z.string(),
  decision: ReviewDecisionSchema,
  note: z.string().nullable(),
  decidedAt: z.string().nullable(),
  executedAt: z.string().nullable(),
  executeError: z.string().nullable(),
});
export type AccessReviewItem = z.infer<typeof AccessReviewItemSchema>;

export const AccessReviewCampaignSchema = z.object({
  id: z.string(),
  workspaceId: z.string(),
  name: z.string(),
  status: CampaignStatusSchema,
  projectSlugs: z.array(z.string()),
  dueAt: z.string().nullable(),
  startedAt: z.string().nullable(),
  completedAt: z.string().nullable(),
  recurrence: z.enum(['quarterly', 'annually']).nullable(),
  createdById: z.string(),
  createdAt: z.string(),
  itemCounts: z.object({
    total: z.number().int(),
    pending: z.number().int(),
    certified: z.number().int(),
    revoked: z.number().int(),
  }),
});
export type AccessReviewCampaign = z.infer<typeof AccessReviewCampaignSchema>;

export const DecideAccessReviewItemRequestSchema = z.object({
  decision: z.enum(['CERTIFIED', 'REVOKED']),
  note: z.string().optional(),
});
export type DecideAccessReviewItemRequest = z.infer<
  typeof DecideAccessReviewItemRequestSchema
>;

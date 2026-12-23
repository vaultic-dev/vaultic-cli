import { z } from 'zod';
import { SecretFolderPathSchema } from './secret-folders.js';
import { CLOUD_SYNC_TARGETS } from './cloud-sync.js';

/**
 * Policy-as-Code — see docs/features/Implemented/policy-as-code.md. A `Policy` is a declarative
 * guardrail on the *content and shape* of what gets written (key naming, expiry, value strength,
 * exposure), enforced uniformly regardless of who is writing — distinct from the procedural
 * controls (`authorize()`/`Role`, `Environment.lockedAt`/`ChangeProposal`, `SecretVisibility`)
 * which gate *who* may act and *when*. This file is the single source of truth for the rule
 * catalog's wire shape and for the *pure* evaluation semantics (glob/entropy) shared between the
 * server's live enforcement and the web UI's impact preview — anything requiring a database read
 * (scope resolution, `forbid_value_reuse`'s cross-environment lookup) stays server-side in
 * `packages/server/src/lib/policy.ts`, which calls back into the pure helpers here.
 *
 * Deliberately a small, enumerated rule set, not a general expression language (no Rego, CEL, JS
 * eval) — see the design doc's Non-goals. Every new rule type is a real code change here, in the
 * evaluator, and in the web form; that is the intended trade for a policy engine that can't be
 * talked into a sandbox escape and that renders as a form instead of a text editor.
 */

export const PolicyEffectSchema = z.enum(['warn', 'block']);
export type PolicyEffect = z.infer<typeof PolicyEffectSchema>;

// ---------- Rule catalog ----------

export const PolicyRuleTypeSchema = z.enum([
  'key_pattern',
  'require_expiry',
  'require_rotation_reminder',
  'min_value_length',
  'min_value_entropy',
  'forbid_value_reuse',
  'require_visibility',
  'forbid_share_links',
  'forbid_cloud_sync',
  'forbid_plaintext_export',
  'require_approvals',
  'require_tags',
]);
export type PolicyRuleType = z.infer<typeof PolicyRuleTypeSchema>;

const GlobPatternSchema = z.string().min(1).max(256);

export const PolicyRuleSchema = z.discriminatedUnion('type', [
  /** Secret key must (mode: allow) or must not (mode: deny) match `pattern` — a `*`-only glob,
   *  same semantics as `matchesGlob` (single wildcard, anchored both ends). Evaluated on write
   *  and rename. */
  z.object({
    type: z.literal('key_pattern'),
    pattern: GlobPatternSchema,
    mode: z.enum(['allow', 'deny']),
  }),
  /** Every secret in scope must carry an `expiresAt`, optionally no further out than `maxDays`
   *  from now. Evaluated on write and metadata update. */
  z.object({
    type: z.literal('require_expiry'),
    maxDays: z.number().int().min(1).max(3650).optional(),
  }),
  /** Every secret in scope must have a rotation-reminder interval set, no longer than
   *  `maxIntervalDays`. Evaluated on write and metadata update. */
  z.object({
    type: z.literal('require_rotation_reminder'),
    maxIntervalDays: z.number().int().min(1).max(3650),
  }),
  /** Value must be at least `length` characters. Evaluated on write only — the plaintext is
   *  never persisted or logged, only its length is measured at write time. */
  z.object({
    type: z.literal('min_value_length'),
    length: z.number().int().min(1).max(4096),
  }),
  /** Value's Shannon entropy per character must be at least `bitsPerChar`. Deliberately measures
   *  entropy rather than trying to detect "is this a real secret" — cheap, explainable in an
   *  error message, and not a false-positive machine. Evaluated on write only. */
  z.object({
    type: z.literal('min_value_entropy'),
    bitsPerChar: z.number().min(0).max(8),
  }),
  /** Value must not be identical (by `SecretVersion.valueHmac`) to a value elsewhere.
   *  `acrossEnvironments: true` compares against every environment in the workspace (the "a
   *  staging key got pasted into prod" catch); `false` only within the same environment.
   *  Evaluated on write only. Never included in the violation message — only the key + location
   *  of the colliding secret. */
  z.object({
    type: z.literal('forbid_value_reuse'),
    acrossEnvironments: z.boolean(),
  }),
  /** Secret's visibility tier must be at least as restrictive as `atLeast` (masked < restricted).
   *  Evaluated on write and metadata update. */
  z.object({
    type: z.literal('require_visibility'),
    atLeast: z.enum(['masked', 'restricted']),
  }),
  /** No secret in scope may be share-linked. Evaluated on share-link creation. */
  z.object({
    type: z.literal('forbid_share_links'),
  }),
  /** Environment in scope may not sync to the given cloud targets (or, with `targets` omitted,
   *  to any target). Evaluated on cloud-sync apply. */
  z.object({
    type: z.literal('forbid_cloud_sync'),
    targets: z.array(z.enum(CLOUD_SYNC_TARGETS)).min(1).optional(),
  }),
  /** Secrets in scope may not be written out as plaintext by the CLI (`vaultic export`,
   *  `vaultic sync`, `vaultic secrets substitute`); `vaultic run` and `vaultic mount` still work.
   *  Evaluated on `GET .../export`, from the self-reported `x-vaultic-client` header, so this
   *  steers people away from plaintext files rather than stopping a determined caller who
   *  already holds `secrets.export`. */
  z.object({
    type: z.literal('forbid_plaintext_export'),
  }),
  /** A change proposal in scope needs at least `count` approvals; `distinctApprovers: true`
   *  additionally requires them to be different users (rejects the same admin approving twice
   *  under two different proposals as a rubber stamp — see the data model, which records one
   *  approval per proposal, so in v1 this is evaluated as "the approver differs from the
   *  proposal's creator" rather than a multi-approval chain; see Open Questions in the design
   *  doc for why a full multi-approver chain is out of scope for v1). Evaluated on proposal
   *  approval. */
  z.object({
    type: z.literal('require_approvals'),
    count: z.number().int().min(1).max(10),
    distinctApprovers: z.boolean(),
  }),
  /** Secret must carry at least every tag in `tags`. Evaluated on write. */
  z.object({
    type: z.literal('require_tags'),
    tags: z.array(z.string().min(1).max(64)).min(1).max(20),
  }),
]);
export type PolicyRule = z.infer<typeof PolicyRuleSchema>;

/** A policy with zero rules would never fire — never what anyone means when creating one. */
export const PolicyRulesSchema = z.array(PolicyRuleSchema).min(1).max(20);

// ---------- Export clients (`x-vaultic-client`) ----------

/** What the CLI is about to do with the values it asks `GET .../export` for. Recorded as `client`
 *  on the `environment.exported` audit entry and used by `forbid_plaintext_export`. */
export const EXPORT_CLIENTS = ['run', 'mount', 'export', 'substitute', 'status', 'push', 'import'] as const;
export type ExportClient = (typeof EXPORT_CLIENTS)[number];

/** The clients whose purpose is to produce plaintext output. */
export const PLAINTEXT_EXPORT_CLIENTS: readonly ExportClient[] = ['export', 'substitute'];

// ---------- Pure evaluation helpers (also used by the web UI's live rule preview) ----------

/** `*`-only glob, anchored at both ends — same semantics as workload-identity's claim-matching
 *  glob, reused here for key-naming rules (secret keys never contain `/`, so the "no
 *  cross-segment wildcard" restriction is a non-issue in practice). */
export function matchesKeyGlob(pattern: string, key: string): boolean {
  const escaped = pattern.replace(/[.*+?^${}()|[\]\\]/g, (ch) => (ch === '*' ? '.*' : `\\${ch}`));
  return new RegExp(`^${escaped}$`).test(key);
}

/** Shannon entropy in bits per character of `value`. Empty string is defined as zero entropy
 *  (not NaN) so callers can compare it against a rule's threshold without a special case. */
export function shannonEntropyPerChar(value: string): number {
  if (value.length === 0) return 0;
  const counts = new Map<string, number>();
  for (const ch of value) counts.set(ch, (counts.get(ch) ?? 0) + 1);
  let entropy = 0;
  for (const count of counts.values()) {
    const p = count / value.length;
    entropy -= p * Math.log2(p);
  }
  return entropy;
}

// ---------- Wire shapes ----------

export const PolicySchema = z.object({
  id: z.string(),
  workspaceId: z.string(),
  projectId: z.string().nullable(),
  environmentId: z.string().nullable(),
  /** limits the policy to this folder (and below) in every environment it covers */
  folderPath: z.string().nullable().default(null),
  name: z.string(),
  description: z.string().nullable(),
  effect: PolicyEffectSchema,
  enabled: z.boolean(),
  rules: PolicyRulesSchema,
  createdById: z.string().nullable(),
  createdAt: z.string(),
  /** Count of unresolved `PolicyViolation` rows for this policy — cheap summary for the list
   *  view, so it doesn't need a second round-trip per row. */
  violationCount: z.number().int().optional(),
});
export type Policy = z.infer<typeof PolicySchema>;

export const CreatePolicyRequestSchema = z.object({
  name: z.string().min(1).max(120),
  description: z.string().max(2000).optional(),
  /** Slugs, not ids — same address-by-slug convention as every other create request. Omit both
   *  for a workspace-wide policy. */
  projectSlug: z.string().optional(),
  environmentSlug: z.string().optional(),
  /** Folder scope; unlike a grant's it may be combined with any project/environment scope. */
  folderPath: SecretFolderPathSchema.optional(),
  effect: PolicyEffectSchema.default('block'),
  enabled: z.boolean().default(true),
  rules: PolicyRulesSchema,
});
export type CreatePolicyRequest = z.infer<typeof CreatePolicyRequestSchema>;

export const UpdatePolicyRequestSchema = z.object({
  name: z.string().min(1).max(120).optional(),
  description: z.string().max(2000).nullable().optional(),
  effect: PolicyEffectSchema.optional(),
  enabled: z.boolean().optional(),
  rules: PolicyRulesSchema.optional(),
});
export type UpdatePolicyRequest = z.infer<typeof UpdatePolicyRequestSchema>;

export const PolicyViolationSchema = z.object({
  id: z.string(),
  policyId: z.string(),
  policyName: z.string(),
  workspaceId: z.string(),
  secretId: z.string().nullable(),
  projectSlug: z.string().nullable(),
  environmentSlug: z.string().nullable(),
  secretKey: z.string().nullable(),
  ruleType: PolicyRuleTypeSchema,
  message: z.string(),
  blocked: z.boolean(),
  detectedAt: z.string(),
  resolvedAt: z.string().nullable(),
});
export type PolicyViolation = z.infer<typeof PolicyViolationSchema>;

/** One violation produced by live enforcement (thrown as a 422) or by a dry-run evaluate call —
 *  same shape either way, since `POST .../policies/evaluate` reuses the live code path. */
export const PolicyViolationResultSchema = z.object({
  policyId: z.string(),
  policyName: z.string(),
  ruleType: PolicyRuleTypeSchema,
  message: z.string(),
  effect: PolicyEffectSchema,
});
export type PolicyViolationResult = z.infer<typeof PolicyViolationResultSchema>;

/** `POST .../policies/evaluate` — dry-runs a not-yet-saved (or an existing) policy body against
 *  every current secret in its scope. Powers both `vaultic policy test --policy <file>` and the
 *  web UI's "this would block N existing secrets" impact preview. */
export const EvaluatePolicyRequestSchema = z.object({
  projectSlug: z.string().optional(),
  environmentSlug: z.string().optional(),
  folderPath: SecretFolderPathSchema.optional(),
  effect: PolicyEffectSchema.default('block'),
  rules: PolicyRulesSchema,
});
export type EvaluatePolicyRequest = z.infer<typeof EvaluatePolicyRequestSchema>;

export const EvaluatePolicyResponseSchema = z.object({
  violations: z.array(
    z.object({
      projectSlug: z.string(),
      environmentSlug: z.string(),
      secretKey: z.string(),
      ruleType: PolicyRuleTypeSchema,
      message: z.string(),
    })
  ),
});
export type EvaluatePolicyResponse = z.infer<typeof EvaluatePolicyResponseSchema>;

// ---------- Starter pack (offered, never auto-applied, on workspace creation) ----------

export interface PolicyStarterTemplate {
  name: string;
  description: string;
  effect: PolicyEffect;
  rules: PolicyRule[];
}

/** Offered on workspace creation (never auto-applied — see the design doc's Rollout section).
 *  Scoped workspace-wide (no projectSlug/environmentSlug) by default; the UI lets the user
 *  narrow scope before accepting. */
export const POLICY_STARTER_PACK: PolicyStarterTemplate[] = [
  {
    name: 'No test/dev keys in production',
    description: 'Keys ending in _TEST or _DEV should not exist in a production environment.',
    effect: 'warn',
    rules: [
      { type: 'key_pattern', pattern: '*_TEST', mode: 'deny' },
      { type: 'key_pattern', pattern: '*_DEV', mode: 'deny' },
    ],
  },
  {
    name: 'Production requires expiry',
    description: 'Every secret in a production environment must have an expiry date.',
    effect: 'warn',
    rules: [{ type: 'require_expiry' }],
  },
  {
    name: 'Production forbids value reuse',
    description: 'A production secret’s value must not be identical to one in a lower environment.',
    effect: 'warn',
    rules: [{ type: 'forbid_value_reuse', acrossEnvironments: true }],
  },
];

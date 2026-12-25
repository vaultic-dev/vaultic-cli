import { z } from 'zod';
import { TokenAccessSchema } from './token-access.js';
import { KmsScopesSchema } from './kms.js';
import { SecretFolderPathSchema } from './secret-folders.js';

// ---------- Workload Identity Federation (OIDC machine auth) ----------
//
// See docs/features/workload-identity-federation-v1.md. A workspace registers a trusted OIDC
// issuer, defines trust rules that match JWT claims, and CI jobs / pods exchange the token
// their runtime already gives them for a short-lived Vaultic access token — no static
// VAULTIC_TOKEN anywhere. This file is the single source of truth for the wire shapes and for
// the claim-matching *semantics* (`matchesClaimPredicate` below), which the server enforces
// and the web UI previews — the two must never disagree about what a rule would match.

export const WorkloadProviderKindSchema = z.enum([
  'github_actions',
  'kubernetes',
  'gitlab_ci',
  'generic_oidc',
]);
export type WorkloadProviderKind = z.infer<typeof WorkloadProviderKindSchema>;

/**
 * Deliberately small, and deliberately not a general expression language:
 *
 * - `eq`   — exact string equality
 * - `glob` — `*`-only glob, anchored at both ends
 * - `in`   — value is one of a list
 *
 * There is no regex operator on purpose. Regex in a trust policy is how people write
 * `repository == acme/app.*` and accidentally trust `acme/app-fork-by-attacker`.
 */
export const WorkloadClaimOpSchema = z.enum(['eq', 'glob', 'in']);
export type WorkloadClaimOp = z.infer<typeof WorkloadClaimOpSchema>;

export const WorkloadClaimPredicateSchema = z.discriminatedUnion('op', [
  z.object({
    claim: z.string().min(1),
    op: z.literal('eq'),
    value: z.string().min(1),
  }),
  z.object({
    claim: z.string().min(1),
    op: z.literal('glob'),
    value: z.string().min(1),
  }),
  z.object({
    claim: z.string().min(1),
    op: z.literal('in'),
    value: z.array(z.string().min(1)).min(1),
  }),
]);
export type WorkloadClaimPredicate = z.infer<
  typeof WorkloadClaimPredicateSchema
>;

/** A rule with zero predicates would match every token the issuer ever signs, which is never
 *  what anyone means — the API rejects it rather than quietly granting the whole issuer. */
export const WorkloadClaimPredicatesSchema = z
  .array(WorkloadClaimPredicateSchema)
  .min(1)
  .max(16);

/** Rejected in any claim value a predicate is compared against. A `..` path segment inside an
 *  otherwise-matching `ref`/`sub` is never legitimate and is the classic way a glob gets talked
 *  into covering somewhere it shouldn't; failing the match outright is cheaper to reason about
 *  than trying to normalize it. */
export function hasTraversalSegment(value: string): boolean {
  return value.split('/').some(segment => segment === '.' || segment === '..');
}

/**
 * `*` matches any run of characters **except `/`**, and the pattern is anchored at both ends.
 * That is what makes `refs/heads/*` match `refs/heads/main` but not `refs/heads/main/../evil`
 * or `refs/pull/1/merge` — the failure mode of a too-broad glob stays visible instead of
 * silently swallowing extra path segments.
 *
 * The single-segment limit is a real constraint: `refs/heads/*` does NOT cover the branch
 * `feature/login`. Create one rule per branch shape rather than reaching for a wildcard that
 * crosses separators — same posture as the single-scope-per-rule decision.
 */
export function matchesGlob(pattern: string, value: string): boolean {
  if (hasTraversalSegment(value)) return false;
  const escaped = pattern.replace(/[.*+?^${}()|[\]\\]/g, ch =>
    ch === '*' ? '[^/]*' : `\\${ch}`
  );
  return new RegExp(`^${escaped}$`).test(value);
}

/** Evaluates one predicate against the verified token's claims. A claim that is absent, or
 *  present but not a string, never matches — no coercion, so `{"repository": 5}` can't satisfy
 *  an `eq "5"` rule. */
export function matchesClaimPredicate(
  predicate: WorkloadClaimPredicate,
  claims: Record<string, unknown>
): boolean {
  const actual = claims[predicate.claim];
  if (typeof actual !== 'string') return false;

  switch (predicate.op) {
    case 'eq':
      return !hasTraversalSegment(actual) && actual === predicate.value;
    case 'glob':
      return matchesGlob(predicate.value, actual);
    case 'in':
      return (
        !hasTraversalSegment(actual) && predicate.value.includes(actual)
      );
  }
}

/** Every predicate must match for the rule to apply. */
export function matchesAllClaimPredicates(
  predicates: WorkloadClaimPredicate[],
  claims: Record<string, unknown>
): boolean {
  return predicates.every(p => matchesClaimPredicate(p, claims));
}

// ---------- Presets ----------

export interface WorkloadProviderPreset {
  label: string;
  /** Fixed issuer for hosted services; null when the operator must supply their own (a
   *  self-managed GitLab, a Kubernetes API server, or any generic issuer). */
  issuerUrl: string | null;
  /** Claims the wizard collects, in order, to generate the predicate for a first rule. */
  hint: string;
}

export const WORKLOAD_PROVIDER_PRESETS: Record<
  WorkloadProviderKind,
  WorkloadProviderPreset
> = {
  github_actions: {
    label: 'GitHub Actions',
    issuerUrl: 'https://token.actions.githubusercontent.com',
    hint: 'Rules match `repository` (owner/repo), and optionally `ref` or `environment`.',
  },
  kubernetes: {
    label: 'Kubernetes',
    issuerUrl: null,
    hint: "Supply the cluster's OIDC issuer URL. Rules match `sub` as system:serviceaccount:<namespace>:<name>.",
  },
  gitlab_ci: {
    label: 'GitLab CI',
    issuerUrl: 'https://gitlab.com',
    hint: 'Rules match `project_path` (group/project), and optionally `ref`.',
  },
  generic_oidc: {
    label: 'Generic OIDC',
    issuerUrl: null,
    hint: 'Supply the issuer, audience, and claim predicates yourself.',
  },
};

/** Builds the claim predicate the GitHub Actions preset's two-field form implies. */
export function githubActionsPredicates(opts: {
  repository: string;
  ref?: string;
  environment?: string;
}): WorkloadClaimPredicate[] {
  const predicates: WorkloadClaimPredicate[] = [
    { claim: 'repository', op: 'eq', value: opts.repository },
  ];
  if (opts.ref) {
    predicates.push({
      claim: 'ref',
      op: opts.ref.includes('*') ? 'glob' : 'eq',
      value: opts.ref,
    });
  }
  if (opts.environment) {
    predicates.push({
      claim: 'environment',
      op: 'eq',
      value: opts.environment,
    });
  }
  return predicates;
}

/** Builds the claim predicate the Kubernetes preset's namespace + service-account form implies. */
export function kubernetesPredicates(opts: {
  namespace: string;
  serviceAccount: string;
}): WorkloadClaimPredicate[] {
  return [
    {
      claim: 'sub',
      op: 'eq',
      value: `system:serviceaccount:${opts.namespace}:${opts.serviceAccount}`,
    },
  ];
}

// ---------- TTL bounds ----------

export const WORKLOAD_TTL_MIN_SECONDS = 60;
export const WORKLOAD_TTL_DEFAULT_SECONDS = 900;
/** One hour, per the design doc. A federated credential exists so it can be short-lived; a
 *  longer ceiling would recreate the static-token problem this feature is here to remove. */
export const WORKLOAD_TTL_MAX_SECONDS = 3600;

// ---------- Wire shapes ----------

export const CreateWorkloadProviderRequestSchema = z.object({
  name: z.string().min(1).max(64),
  kind: WorkloadProviderKindSchema,
  /** Optional for presets with a fixed issuer (GitHub Actions, gitlab.com); required otherwise. */
  issuerUrl: z.string().url().optional(),
  audience: z.string().min(1).max(255).default('vaultic'),
  /** Explicit JWKS endpoint; omit to discover it from the issuer's
   *  `/.well-known/openid-configuration`. */
  jwksUri: z.string().url().optional(),
  /** Inline JWKS document, for self-hosted Kubernetes clusters whose discovery endpoint isn't
   *  reachable from this server (`kubectl get --raw /openid/v1/jwks`). Pins the keys: they are
   *  never auto-refreshed, so rotating the cluster's signing keys means PATCHing this again. */
  jwksJson: z.string().min(1).optional(),
});
export type CreateWorkloadProviderRequest = z.infer<
  typeof CreateWorkloadProviderRequestSchema
>;

export const UpdateWorkloadProviderRequestSchema = z.object({
  name: z.string().min(1).max(64).optional(),
  issuerUrl: z.string().url().optional(),
  audience: z.string().min(1).max(255).optional(),
  jwksUri: z.string().url().nullable().optional(),
  jwksJson: z.string().min(1).nullable().optional(),
  disabled: z.boolean().optional(),
});
export type UpdateWorkloadProviderRequest = z.infer<
  typeof UpdateWorkloadProviderRequestSchema
>;

export const WorkloadProviderSchema = z.object({
  id: z.string(),
  workspaceId: z.string(),
  /** Globally unique — this is what `POST /auth/workload` addresses the provider by. */
  slug: z.string(),
  name: z.string(),
  kind: WorkloadProviderKindSchema,
  issuerUrl: z.string(),
  audience: z.string(),
  jwksUri: z.string().nullable(),
  /** true when the JWKS was pasted in rather than fetched (never auto-refreshed) */
  jwksPinned: z.boolean(),
  jwksFetchedAt: z.string().nullable(),
  disabledAt: z.string().nullable(),
  ruleCount: z.number().int(),
  /** most recent `lastUsedAt` across this provider's rules; null if never used */
  lastUsedAt: z.string().nullable(),
  createdAt: z.string(),
});
export type WorkloadProvider = z.infer<typeof WorkloadProviderSchema>;

export const CreateWorkloadTrustRuleRequestSchema = z.object({
  name: z.string().min(1).max(64),
  claims: WorkloadClaimPredicatesSchema,
  projectSlug: z.string().optional(),
  environmentSlug: z.string().optional(),
  /** limits minted tokens to this folder and below; requires `environmentSlug` */
  folderPath: SecretFolderPathSchema.optional(),
  access: TokenAccessSchema.default('read'),
  secretsAccess: z.boolean().default(true),
  certificatesAccess: z.boolean().default(false),
  /** Mint config-capable tokens (projects, base environments, workload identity management) —
   *  see docs/features/config-access-scope.md. Workspace-wide only; only a human admin can set it. */
  configAccess: z.boolean().default(false),
  /** KMS keys and operations minted tokens may use (docs/feature/21-kms.md) */
  kmsScopes: KmsScopesSchema.default([]),
  ttlSeconds: z
    .number()
    .int()
    .min(WORKLOAD_TTL_MIN_SECONDS)
    .max(WORKLOAD_TTL_MAX_SECONDS)
    .default(WORKLOAD_TTL_DEFAULT_SECONDS),
});
export type CreateWorkloadTrustRuleRequest = z.infer<
  typeof CreateWorkloadTrustRuleRequestSchema
>;

/** A rule granting neither scope would mint a token that can authenticate but reach nothing —
 *  never what anyone means, same posture as the "no empty claims" rule above. */
export function hasNoGrantedAccess(rule: {
  secretsAccess: boolean;
  certificatesAccess: boolean;
  configAccess?: boolean;
  kmsScopes?: string[];
}): boolean {
  return !rule.secretsAccess && !rule.certificatesAccess && !rule.configAccess && !rule.kmsScopes?.length;
}

export const WorkloadTrustRuleSchema = z.object({
  id: z.string(),
  providerId: z.string(),
  name: z.string(),
  claims: z.array(WorkloadClaimPredicateSchema),
  projectId: z.string().nullable(),
  environmentId: z.string().nullable(),
  folderPath: z.string().nullable().default(null),
  access: TokenAccessSchema,
  secretsAccess: z.boolean(),
  certificatesAccess: z.boolean(),
  /** Optional so clients tolerate older servers that don't send it. */
  configAccess: z.boolean().optional(),
  kmsScopes: z.array(z.string()).optional(),
  ttlSeconds: z.number().int(),
  lastUsedAt: z.string().nullable(),
  createdAt: z.string(),
});
export type WorkloadTrustRule = z.infer<typeof WorkloadTrustRuleSchema>;

/**
 * `POST /auth/workload` — public, because the OIDC token *is* the authentication.
 *
 * Address the provider by its globally-unique `slug`; `workspace` is optional and only
 * disambiguates the legacy `{workspace, provider-name}` form (see the model's doc comment for
 * why a bare workspace slug can't identify anything on a pre-auth endpoint).
 */
export const WorkloadExchangeRequestSchema = z.object({
  workspace: z.string().optional(),
  provider: z.string().min(1),
  token: z.string().min(1),
  /** Report which rule *would* match and mint nothing. Backs `vaultic workload-identity test`. */
  dryRun: z.boolean().default(false),
});
export type WorkloadExchangeRequest = z.infer<
  typeof WorkloadExchangeRequestSchema
>;

export const WorkloadExchangeResponseSchema = z.object({
  /** The short-lived Vaultic access token. Absent on a dry run. */
  token: z.string().optional(),
  expiresAt: z.string().optional(),
  expiresInSeconds: z.number().int().optional(),
  workspaceSlug: z.string(),
  rule: z.object({
    id: z.string(),
    name: z.string(),
    access: TokenAccessSchema,
    projectSlug: z.string().nullable(),
    environmentSlug: z.string().nullable(),
    folderPath: z.string().nullable().optional(),
  }),
  /** The subject-identifying claims from the verified token, echoed back so `vaultic
   *  workload-identity test` can show *why* a rule matched. */
  claims: z.record(z.string(), z.string()),
});
export type WorkloadExchangeResponse = z.infer<
  typeof WorkloadExchangeResponseSchema
>;

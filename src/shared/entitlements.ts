import { z } from 'zod';

// ---------- Plans & entitlements ----------
//
// Single source of truth for what each subscription tier allows. The server enforces these
// numbers (packages/server/src/lib/plan.ts) and the web app renders them (pricing page, usage
// meters in billing settings) — keeping both sides on this one table means marketing copy can
// never drift from what the API actually enforces.
//
// Values mirror the Prisma `Plan` enum. FREE is the default for every new workspace and the
// state a workspace returns to when a subscription lapses; TEAM is driven by the Stripe
// subscription lifecycle (routes/stripe-webhook.ts). See docs/subscriptions-plan.md for TEAM.
// ENTERPRISE is set by hand by a platform admin (routes/admin.ts); Stripe never changes it.

export const PlanIdSchema = z.enum(['FREE', 'TEAM', 'ENTERPRISE']);
export type PlanId = z.infer<typeof PlanIdSchema>;

export const PLAN_NAMES: Record<PlanId, string> = { FREE: 'Free', TEAM: 'Team', ENTERPRISE: 'Enterprise' };

/** Position in the upgrade order, for telling an upgrade from a downgrade. */
export const PLAN_RANK: Record<PlanId, number> = { FREE: 0, TEAM: 1, ENTERPRISE: 2 };

export interface PlanEntitlements {
  /** FREE-workspace cap per owning user. `null` = unlimited. Only FREE workspaces count toward
   *  it, so a paying customer is never blocked from creating another (FREE) workspace. */
  maxOwnedWorkspaces: number | null;
  maxProjectsPerWorkspace: number | null;
  /** Human members only — service tokens (machine identities) are never counted or billed,
   *  on any plan. */
  maxMembersPerWorkspace: number | null;
  /** Base environments (durable board columns) only — personal sandbox forks are unlimited on
   *  every plan. */
  maxEnvironmentsPerProject: number | null;
  /** How long AuditLogEntry rows are kept by the retention job for workspaces on this plan. */
  auditRetentionDays: number;
  /** docs/feature/06-environment-snapshots.md — how far back environment history, state-at-T
   *  and point-in-time restore may reach, in days. `null` = unlimited. */
  environmentHistoryDays: number | null;
  /** docs/feature/09-audit-log-streaming.md — audit log streams per workspace. Only checked when
   *  creating a stream (the `auditStreaming` feature flag is checked first). `null` = unlimited. */
  maxAuditStreams: number | null;
  /** docs/feature/21-kms.md — KMS keys per workspace, not counting deleted ones. Only checked when
   *  creating a key; existing keys keep working after a downgrade. `null` = unlimited, 0 = none. */
  maxKmsKeys: number | null;
  features: {
    secretRotation: boolean;
    changeRequests: boolean;
    webhooks: boolean;
    trustedIps: boolean;
    shareLinks: boolean;
    certificates: boolean;
    /** SAML SSO ("Secure SSO" on the signup/login page) — gates *creating* a workspace's
     *  SsoConnection. The public /sso/:slug/login + ACS endpoints aren't separately gated: a
     *  workspace with no connection has nothing to log in through in the first place. */
    sso: boolean;
    /** Workload Identity Federation — gates creating/updating a WorkloadIdentityProvider and its
     *  trust rules. `POST /auth/workload` isn't separately gated for the same reason the SSO
     *  endpoints aren't: a workspace with no provider has nothing to exchange against. Static
     *  `ServiceToken`s stay available on every plan — this is the keyless upgrade, not the only
     *  way to authenticate a machine. */
    workloadIdentity: boolean;
    /** Access Review Campaigns (docs/features/access-review-campaigns.md) — gates creating a
     *  campaign. Reading/deciding/exporting an already-created campaign is never gated (same
     *  "downgrade never locks existing data" posture as every other entitlement here). */
    accessReviews: boolean;
    /** Policy-as-Code guardrails (docs/features/Implemented/policy-as-code.md) — gates creating
     *  a Policy. A workspace that downgrades keeps enforcing its existing policies (same
     *  "downgrade never locks existing data" posture as every other entitlement here); it just
     *  can't add more. */
    policies: boolean;
    /** Dynamic secrets (docs/feature/01-dynamic-secrets.md) — gates creating a
     *  DynamicSecretConfig. Issuing, renewing and revoking leases on an existing config is never
     *  gated (same "downgrade never locks existing data" posture as every other entitlement). */
    dynamicSecrets: boolean;
    /** Secretless agent proxy (docs/feature/02-secretless-agent-proxy.md) — gates creating a
     *  ProxiedService. Granting, listing and *using* existing services is never gated (same
     *  "downgrade never locks existing data" posture as every other entitlement). */
    agentProxy: boolean;
    /** Time-bound access requests (docs/feature/05-time-bound-access-requests.md) — gates
     *  creating an AccessRequest or an AccessRequestPolicy. Deciding, revoking and expiring
     *  existing requests is never gated, and expiry always runs, so a downgraded workspace never
     *  keeps temporary access past its end. An admin setting `expiresAt` on a direct grant is
     *  not gated. */
    accessRequests: boolean;
    /** Environment snapshots & point-in-time restore (docs/feature/06-environment-snapshots.md)
     *  — gates creating a named snapshot and looking back past `environmentHistoryDays`.
     *  Restoring within that window, and automatic pre-restore/pre-promote/pre-import snapshots,
     *  work on every plan. */
    environmentRestore: boolean;
    /** Custom roles (docs/feature/08-custom-roles.md) — gates creating a custom role. Built-in
     *  roles work on every plan, and existing custom roles keep working (and can still be
     *  edited, assigned and deleted) after a downgrade. */
    customRoles: boolean;
    /** Audit log streaming to a SIEM (docs/feature/09-audit-log-streaming.md) — gates creating
     *  and updating a stream. Existing streams keep delivering after a downgrade and can still be
     *  paused, replayed, tested and deleted. */
    auditStreaming: boolean;
    /** Offline CLI cache (docs/feature/13-offline-cache.md) — gates choosing a max age other
     *  than 24h. Turning the cache on at 24h, or off, works on every plan. */
    offlineCachePolicy: boolean;
    /** Folder permissions (docs/features/14-folders.md) — gates creating a folder-scoped access
     *  grant, service token or workload trust rule. Folders themselves work on every plan, and
     *  existing folder scopes stay enforced after a downgrade. */
    folderPermissions: boolean;
    /** Per-workspace BYOK (docs/features/Implemented/15-per-workspace-byok.md) — gates turning it on or
     *  switching to another key. A workspace that already uses its own key keeps it after a
     *  downgrade, and can always go back to a Vaultic-managed key. */
    byok: boolean;
  };
}

/** Monthly per-seat price of the TEAM plan — display only; billing truth lives in the Stripe
 *  Price object (`STRIPE_PRICE_TEAM`). Keep in sync with whatever currency/amount that Price
 *  actually uses (see `pnpm --filter @vaultic/server create-stripe-team-product`) — nothing
 *  enforces the two stay matched. */
export const TEAM_SEAT_PRICE = 6;
export const TEAM_SEAT_CURRENCY = 'EUR';

const CURRENCY_SYMBOLS: Record<string, string> = {
  USD: '$',
  EUR: '€',
  GBP: '£',
};

/** e.g. "€6/seat/mo" — the one place that turns the two constants above into display text, so
 *  the pricing page and in-app upgrade prompts can't drift apart on formatting. */
export function formatSeatPrice(): string {
  const symbol =
    CURRENCY_SYMBOLS[TEAM_SEAT_CURRENCY] ?? `${TEAM_SEAT_CURRENCY} `;
  return `${symbol}${TEAM_SEAT_PRICE}/seat/mo`;
}

export const ENTITLEMENTS: Record<PlanId, PlanEntitlements> = {
  FREE: {
    maxOwnedWorkspaces: 2,
    maxProjectsPerWorkspace: 3,
    maxMembersPerWorkspace: 5,
    maxEnvironmentsPerProject: 3,
    auditRetentionDays: 30,
    environmentHistoryDays: 7,
    maxAuditStreams: 0,
    maxKmsKeys: 0,
    features: {
      secretRotation: false,
      changeRequests: false,
      webhooks: false,
      trustedIps: false,
      shareLinks: false,
      certificates: false,
      sso: false,
      workloadIdentity: false,
      accessReviews: false,
      policies: false,
      dynamicSecrets: false,
      agentProxy: false,
      accessRequests: false,
      environmentRestore: false,
      customRoles: false,
      auditStreaming: false,
      offlineCachePolicy: false,
      folderPermissions: false,
      byok: false,
    },
  },
  TEAM: {
    maxOwnedWorkspaces: null,
    maxProjectsPerWorkspace: null,
    maxMembersPerWorkspace: null,
    maxEnvironmentsPerProject: null,
    auditRetentionDays: 90,
    environmentHistoryDays: null,
    maxAuditStreams: 5,
    maxKmsKeys: 20,
    features: {
      secretRotation: true,
      changeRequests: true,
      webhooks: true,
      trustedIps: true,
      shareLinks: true,
      certificates: true,
      sso: true,
      workloadIdentity: true,
      accessReviews: true,
      policies: true,
      dynamicSecrets: true,
      agentProxy: true,
      accessRequests: true,
      environmentRestore: true,
      customRoles: true,
      auditStreaming: true,
      offlineCachePolicy: true,
      folderPermissions: true,
      byok: false,
    },
  },
  ENTERPRISE: {
    maxOwnedWorkspaces: null,
    maxProjectsPerWorkspace: null,
    maxMembersPerWorkspace: null,
    maxEnvironmentsPerProject: null,
    auditRetentionDays: 365,
    environmentHistoryDays: null,
    maxAuditStreams: null,
    maxKmsKeys: null,
    features: {
      secretRotation: true,
      changeRequests: true,
      webhooks: true,
      trustedIps: true,
      shareLinks: true,
      certificates: true,
      sso: true,
      workloadIdentity: true,
      accessReviews: true,
      policies: true,
      dynamicSecrets: true,
      agentProxy: true,
      accessRequests: true,
      environmentRestore: true,
      customRoles: true,
      auditStreaming: true,
      offlineCachePolicy: true,
      folderPermissions: true,
      byok: true,
    },
  },
};

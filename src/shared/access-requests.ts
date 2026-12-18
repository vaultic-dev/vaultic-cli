import { z } from 'zod';

// ---------- Time-bound access requests (docs/feature/05-time-bound-access-requests.md) ----------

/** Workspace defaults, used where no AccessRequestPolicy covers the scope. */
export const ACCESS_REQUEST_DEFAULTS = {
  /** Duration a new request form starts at. */
  defaultMinutes: 8 * 60,
  /** Longest grant any request (or policy) may ask for: 7 days. */
  maxMinutes: 7 * 24 * 60,
  /** An unanswered request closes as EXPIRED after this long. */
  pendingTtlMinutes: 24 * 60,
  /** Approver-spam guard: open requests one member may have at once in a workspace. */
  maxPendingPerRequester: 10,
  /** Approver-spam guard: requests one member may create per hour in a workspace. */
  maxCreatedPerHour: 20,
  requireJustification: true,
  minApprovals: 1,
} as const;

/** Same role vocabulary as access grants: requests can never carry ADMIN/OWNER. */
const RequestRoleSchema = z.enum(['developer', 'read-only']);

export const AccessRequestStatusSchema = z.enum([
  'pending',
  'approved',
  'denied',
  'cancelled',
  'expired',
  'revoked',
]);
export type AccessRequestStatus = z.infer<typeof AccessRequestStatusSchema>;

const DurationMinutesSchema = z
  .number()
  .int()
  .min(1)
  .max(ACCESS_REQUEST_DEFAULTS.maxMinutes);

export const CreateAccessRequestSchema = z.object({
  /** omit to request the whole project */
  environmentSlug: z.string().optional(),
  role: RequestRoleSchema,
  durationMinutes: DurationMinutesSchema,
  justification: z.string().trim().max(1000).optional(),
  /** Self-approve now under a policy that allows break-glass; flagged for a post-hoc review. */
  breakGlass: z.boolean().optional(),
});
export type CreateAccessRequest = z.infer<typeof CreateAccessRequestSchema>;

export const ApproveAccessRequestSchema = z.object({
  /** Shorten the grant; never longer than the requested duration. */
  durationMinutes: DurationMinutesSchema.optional(),
  note: z.string().trim().max(1000).optional(),
});
export type ApproveAccessRequest = z.infer<typeof ApproveAccessRequestSchema>;

export const AccessRequestNoteSchema = z.object({
  note: z.string().trim().max(1000).optional(),
});
export type AccessRequestNote = z.infer<typeof AccessRequestNoteSchema>;

/** Ask for more time on an approved, still-active request: creates a new request. */
export const ExtendAccessRequestSchema = z.object({
  durationMinutes: DurationMinutesSchema,
  justification: z.string().trim().max(1000).optional(),
});
export type ExtendAccessRequest = z.infer<typeof ExtendAccessRequestSchema>;

/** Post-hoc review of a break-glass request. */
export const ReviewAccessRequestSchema = z.object({
  outcome: z.enum(['acknowledge', 'revoke']),
  note: z.string().trim().max(1000).optional(),
});
export type ReviewAccessRequest = z.infer<typeof ReviewAccessRequestSchema>;

export const AccessRequestListQuerySchema = z.object({
  status: AccessRequestStatusSchema.optional(),
  /** "true" = only requests the caller made */
  mine: z.enum(['true', 'false']).optional(),
  /** "pending" = break-glass requests still waiting for their post-hoc review */
  review: z.enum(['pending']).optional(),
  limit: z.coerce.number().int().min(1).max(500).optional(),
});
export type AccessRequestListQuery = z.infer<typeof AccessRequestListQuerySchema>;

/** What happened during the window that expiry cannot take back. */
export const AccessWindowSummarySchema = z.object({
  reveals: z.number(),
  exports: z.number(),
  shareLinksCreated: z.number(),
  shareLinksRevoked: z.number(),
});
export type AccessWindowSummary = z.infer<typeof AccessWindowSummarySchema>;

export const AccessRequestSchema = z.object({
  id: z.string(),
  projectSlug: z.string(),
  projectName: z.string(),
  environmentSlug: z.string().nullable(),
  environmentName: z.string().nullable(),
  requesterMemberId: z.string(),
  requesterEmail: z.string(),
  requesterName: z.string(),
  role: RequestRoleSchema,
  requestedMinutes: z.number(),
  approvedMinutes: z.number().nullable(),
  justification: z.string().nullable(),
  status: AccessRequestStatusSchema,
  pendingExpiresAt: z.string(),
  approvals: z.number(),
  approvalsRequired: z.number(),
  decidedByLabel: z.string().nullable(),
  decidedAt: z.string().nullable(),
  decisionNote: z.string().nullable(),
  grantId: z.string().nullable(),
  grantExpiresAt: z.string().nullable(),
  endedAt: z.string().nullable(),
  extendsRequestId: z.string().nullable(),
  breakGlass: z.boolean(),
  reviewedByLabel: z.string().nullable(),
  reviewedAt: z.string().nullable(),
  reviewNote: z.string().nullable(),
  windowSummary: AccessWindowSummarySchema.nullable(),
  createdAt: z.string(),
  /** Caller-relative: may this caller approve/deny it right now. */
  canDecide: z.boolean(),
  /** Caller-relative: this caller made the request. */
  isMine: z.boolean(),
});
export type AccessRequest = z.infer<typeof AccessRequestSchema>;

export const AccessRequestCreatedSchema = AccessRequestSchema.extend({
  /** e.g. a project-wide request that an existing narrower environment grant will still limit */
  warnings: z.array(z.string()).optional(),
});
export type AccessRequestCreated = z.infer<typeof AccessRequestCreatedSchema>;

export const AccessRequestPolicySchema = z.object({
  id: z.string(),
  projectId: z.string(),
  environmentId: z.string().nullable(),
  environmentSlug: z.string().nullable(),
  maxMinutes: z.number(),
  requireJustification: z.boolean(),
  minApprovals: z.number(),
  approverMemberIds: z.array(z.string()),
  allowBreakGlass: z.boolean(),
  revokeShareLinksOnExpiry: z.boolean(),
  updatedAt: z.string(),
});
export type AccessRequestPolicy = z.infer<typeof AccessRequestPolicySchema>;

export const UpsertAccessRequestPolicySchema = z.object({
  /** omit for the project-wide policy */
  environmentSlug: z.string().optional(),
  maxMinutes: DurationMinutesSchema.default(ACCESS_REQUEST_DEFAULTS.maxMinutes),
  requireJustification: z.boolean().default(ACCESS_REQUEST_DEFAULTS.requireJustification),
  minApprovals: z.number().int().min(1).max(5).default(ACCESS_REQUEST_DEFAULTS.minApprovals),
  approverMemberIds: z.array(z.string()).max(50).default([]),
  allowBreakGlass: z.boolean().default(false),
  revokeShareLinksOnExpiry: z.boolean().default(false),
});
export type UpsertAccessRequestPolicy = z.input<typeof UpsertAccessRequestPolicySchema>;

/** The rules that apply to one scope, for the request form (no approver identities). */
export const EffectiveAccessRequestPolicySchema = z.object({
  source: z.enum(['environment', 'project', 'default']),
  defaultMinutes: z.number(),
  maxMinutes: z.number(),
  requireJustification: z.boolean(),
  minApprovals: z.number(),
  allowBreakGlass: z.boolean(),
});
export type EffectiveAccessRequestPolicy = z.infer<typeof EffectiveAccessRequestPolicySchema>;

/** "90" → 90, "4h" → 240, "2d" → 2880, "1h30m" → 90. Minutes only, for durations of access. */
export function parseDurationMinutes(spec: string): number {
  const s = spec.replace(/\s+/g, '').toLowerCase();
  if (/^\d+$/.test(s)) return Number(s);
  const re = /(\d+)(d|h|m)/g;
  let total = 0;
  let consumed = 0;
  for (const m of s.matchAll(re)) {
    total += Number(m[1]) * { d: 1440, h: 60, m: 1 }[m[2] as 'd' | 'h' | 'm'];
    consumed += m[0].length;
  }
  if (total <= 0 || consumed !== s.length) {
    throw new Error(`Invalid duration "${spec}" (expected e.g. "30m", "4h", "2d", "1h30m")`);
  }
  return total;
}

/** 90 → "1h 30m", 2880 → "2d". */
export function formatDurationMinutes(minutes: number): string {
  const d = Math.floor(minutes / 1440);
  const h = Math.floor((minutes % 1440) / 60);
  const m = minutes % 60;
  const parts = [d ? `${d}d` : '', h ? `${h}h` : '', m ? `${m}m` : ''].filter(Boolean);
  return parts.length ? parts.join(' ') : '0m';
}

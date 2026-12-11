import { z } from 'zod';
import { TokenAccessSchema } from './token-access.js';

// ---------- Agent Identity & Credential Brokering (slice 1) ----------
//
// See docs/features/agent-credential-brokering.md. An `Agent` is a first-class, registered
// non-human identity with a standing maximum scope; an `AgentSession` is a short-lived credential
// minted under it, narrowed (never widened) for one task. Lives in its own module, re-exported
// from index.ts, matching the `token-access.ts`/`workload-identity.ts` split-file precedent.

export const AgentSessionStatusSchema = z.enum([
  'active',
  'ended',
  'expired',
  'revoked',
]);
export type AgentSessionStatus = z.infer<typeof AgentSessionStatusSchema>;

/** The session-scope narrowing a caller may request, addressed by slug like every other
 *  project/environment-scoped request body — the server resolves slugs to ids and computes the
 *  effective (intersected) scope; see lib/agents.ts's `computeEffectiveScope` on the server.
 *  `access` may only narrow (request READ under a WRITE-ceiling agent) — requesting WRITE under
 *  a READ-ceiling agent is rejected, never silently ignored. */
export const TaskScopeRequestSchema = z.object({
  projectSlug: z.string().optional(),
  environmentSlug: z.string().optional(),
  keyPatterns: z.array(z.string()).optional(),
  access: TokenAccessSchema.optional(),
  /** Names of proxied services (docs/feature/02-secretless-agent-proxy.md) this session may use.
   *  Narrowing only: omitted = every service the agent is granted; set = that subset. */
  proxiedServices: z.array(z.string()).optional(),
  /** `false` = this session may use proxied services but can never reveal/export plaintext
   *  ("secretless only"). Narrowing only: `true`/omitted never overrides an agent that already
   *  has `revealAllowed: false`. */
  revealAllowed: z.boolean().optional(),
});
export type TaskScopeRequest = z.infer<typeof TaskScopeRequestSchema>;

/** The resolved, stored shape of a session's narrowing — ids, not slugs (same posture as
 *  `WorkloadTrustRuleSchema`, which returns ids rather than the slugs it was created with). */
export const TaskScopeSchema = z.object({
  projectId: z.string().nullable(),
  environmentId: z.string().nullable(),
  keyPatterns: z.array(z.string()),
  access: TokenAccessSchema.nullable(),
  /** Service names; absent/null = no narrowing. */
  proxiedServices: z.array(z.string()).nullable().optional(),
  revealAllowed: z.boolean().nullable().optional(),
});
export type TaskScope = z.infer<typeof TaskScopeSchema>;

// A session may narrow an agent's standing ceiling down to at most 30 days — without some bound
// "maxSessionMinutes" would let an agent request an effectively-permanent credential, defeating
// the point of the feature.
export const AGENT_MAX_SESSION_MINUTES_CEILING = 43_200;
export const AGENT_MAX_SESSION_ACTIONS_CEILING = 1_000_000;

export const AgentSchema = z.object({
  id: z.string(),
  workspaceId: z.string(),
  name: z.string(),
  description: z.string().nullable(),
  ownerId: z.string(),
  /** Denormalized so the agents list is one request, not N+1 member lookups. */
  ownerEmail: z.string(),
  projectId: z.string().nullable(),
  environmentId: z.string().nullable(),
  access: TokenAccessSchema,
  keyPatterns: z.array(z.string()),
  /** See CreateAgentRequestSchema. */
  requireApproval: z.boolean(),
  /** false = secretless-only: reveal/export/share are refused; only proxy use is possible. */
  revealAllowed: z.boolean(),
  maxSessionMinutes: z.number().int(),
  maxSessionActions: z.number().int(),
  activeSessionCount: z.number().int(),
  disabledAt: z.string().nullable(),
  createdAt: z.string(),
});
export type Agent = z.infer<typeof AgentSchema>;

export const CreateAgentRequestSchema = z.object({
  name: z.string().min(1).max(64),
  description: z.string().max(500).optional(),
  /** Resolved to a workspace member server-side; a non-member email is rejected — an agent
   *  accountable to someone outside the workspace is meaningless. */
  ownerEmail: z.string().email(),
  projectSlug: z.string().optional(),
  environmentSlug: z.string().optional(),
  access: TokenAccessSchema.default('read'),
  keyPatterns: z.array(z.string()).default([]),
  /** First use of each proxied service / revealed secret, per session, needs an admin's approval
   *  (see AgentApprovalSchema). Bulk reads (export, share links, lease issue) are refused outright. */
  requireApproval: z.boolean().default(false),
  /** Set false to make a secretless-only agent (docs/feature/02-secretless-agent-proxy.md). */
  revealAllowed: z.boolean().default(true),
  maxSessionMinutes: z
    .number()
    .int()
    .positive()
    .max(AGENT_MAX_SESSION_MINUTES_CEILING)
    .default(60),
  maxSessionActions: z
    .number()
    .int()
    .positive()
    .max(AGENT_MAX_SESSION_ACTIONS_CEILING)
    .default(500),
});
export type CreateAgentRequest = z.infer<typeof CreateAgentRequestSchema>;

export const AgentSessionSchema = z.object({
  id: z.string(),
  agentId: z.string(),
  agentName: z.string(),
  authorisedById: z.string(),
  /** Denormalized so the sessions panel is one request, not N+1 member lookups. */
  authorisedByEmail: z.string(),
  /** Never the hash or raw token — display-only, e.g. "agt_ab12". */
  tokenPrefix: z.string(),
  taskScope: TaskScopeSchema.nullable(),
  purpose: z.string().nullable(),
  startedAt: z.string(),
  expiresAt: z.string(),
  endedAt: z.string().nullable(),
  status: AgentSessionStatusSchema,
  actionCount: z.number().int(),
  /** Denormalized from the agent at issuance time so the client can render "42 / 500" without a
   *  join. */
  maxSessionActions: z.number().int(),
});
export type AgentSession = z.infer<typeof AgentSessionSchema>;

/** Returned once, at issuance time only. */
export const AgentSessionCreatedSchema = AgentSessionSchema.extend({
  token: z.string(),
});
export type AgentSessionCreated = z.infer<typeof AgentSessionCreatedSchema>;

export const UpdateAgentRequestSchema = z.object({
  revealAllowed: z.boolean().optional(),
  /** Human approval of this agent's first use of each proxied service / revealed secret, per
   *  session. */
  requireApproval: z.boolean().optional(),
});
export type UpdateAgentRequest = z.infer<typeof UpdateAgentRequestSchema>;

export const CreateAgentSessionRequestSchema = z.object({
  purpose: z.string().max(500).optional(),
  taskScope: TaskScopeRequestSchema.optional(),
  durationMinutes: z.number().int().positive().optional(),
});
export type CreateAgentSessionRequest = z.infer<
  typeof CreateAgentSessionRequestSchema
>;

/**
 * `POST /workspaces/:slug/mcp-connector-sessions` — backs the MCP OAuth connector flow
 * (packages/mcp-gateway). Unlike `CreateAgentSessionRequestSchema`, this doesn't name an existing
 * agent: the server derives a deterministic agent identity from the approving human and
 * `clientName` (the OAuth client's self-reported display name — untrusted, display-only, never
 * used for authorization), finds it or creates it, and issues a session under it. See
 * lib/agents.ts's `deriveConnectorAgentName`.
 */
export const CreateMcpConnectorSessionRequestSchema = z.object({
  /** The connecting OAuth client's display name (e.g. "Claude Desktop"), if the client provided
   *  one during registration. Purely cosmetic — folded into the derived agent name so repeat
   *  connections from the same person+client reuse one identity. */
  clientName: z.string().max(128).optional(),
  purpose: z.string().max(500).optional(),
  taskScope: TaskScopeRequestSchema.optional(),
  durationMinutes: z.number().int().positive().optional(),
});
export type CreateMcpConnectorSessionRequest = z.infer<
  typeof CreateMcpConnectorSessionRequestSchema
>;

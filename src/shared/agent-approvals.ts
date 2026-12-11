import { z } from 'zod';

/** Human approval of a `requireApproval` agent's first use of something, per session. */
export const AgentApprovalStatusSchema = z.enum(['pending', 'approved', 'denied']);
export type AgentApprovalStatus = z.infer<typeof AgentApprovalStatusSchema>;

export const AgentApprovalSchema = z.object({
  id: z.string(),
  agentName: z.string(),
  sessionId: z.string(),
  /** "proxy_service" (target = service name) or "reveal" (target = secret key). */
  kind: z.enum(['proxy_service', 'reveal']),
  target: z.string(),
  status: AgentApprovalStatusSchema,
  requestedAt: z.string(),
  decidedAt: z.string().nullable(),
});
export type AgentApproval = z.infer<typeof AgentApprovalSchema>;

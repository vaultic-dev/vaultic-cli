import type { AgentApproval } from "../shared/index.js";
import { ApiClient } from "../lib/api.js";
import { requireProjectConfig } from "../lib/project-config.js";
import { workspaceBase } from "../lib/context.js";

/** First-use approvals for agents created with `--require-approval` (docs/feature/02-secretless-
 *  agent-proxy.md). An agent's first use of a proxied service / secret in a session is refused and
 *  queued here until a workspace admin decides. */

export async function approvalsListCommand(opts: { all?: boolean }) {
  const cfg = requireProjectConfig();
  const api = new ApiClient();
  const rows = await api.get<AgentApproval[]>(
    `${workspaceBase(cfg.workspace)}/agent-approvals${opts.all ? "" : "?status=pending"}`
  );
  if (rows.length === 0) console.log(opts.all ? "No approval requests." : "No pending approvals.");
  for (const a of rows) {
    console.log(`${a.id}  ${a.status}  agent:${a.agentName}  ${a.kind}:${a.target}  requested:${a.requestedAt}`);
  }
}

export async function approvalDecideCommand(id: string, decision: "approve" | "deny") {
  const cfg = requireProjectConfig();
  const api = new ApiClient();
  const a = await api.post<AgentApproval>(`${workspaceBase(cfg.workspace)}/agent-approvals/${id}/${decision}`);
  console.log(`${decision === "approve" ? "Approved" : "Denied"}: ${a.agentName} \u2192 ${a.kind} ${a.target}`);
}

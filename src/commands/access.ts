import {
  formatDurationMinutes,
  parseDurationMinutes,
  type AccessGrant,
  type AccessRequest,
  type AccessRequestCreated,
  type AccessRequestPolicy,
  type GrantRole,
} from "../shared/index.js";
import { ApiClient } from "../lib/api.js";
import { requireProjectConfig } from "../lib/project-config.js";
import { parseFolder, workspaceBase, projectBase } from "../lib/context.js";
import { findCustomRole } from "./roles.js";

type Member = { id: string; email: string };

async function findMember(api: ApiClient, workspace: string, email: string): Promise<Member> {
  const members = await api.get<Member[]>(`${workspaceBase(workspace)}/members`);
  const member = members.find((m) => m.email.toLowerCase() === email.toLowerCase());
  if (!member) throw new Error(`No member with email ${email} in this workspace.`);
  return member;
}

/** "8h" → ISO time 8 hours from `now`. Exported for tests. */
export function expiresAtFrom(spec: string, now: Date = new Date()): string {
  return new Date(now.getTime() + parseDurationMinutes(spec) * 60_000).toISOString();
}

/** "in 3h 20m" / "expired" — for list output. Exported for tests. */
export function formatRemaining(iso: string, now: Date = new Date()): string {
  const minutes = Math.ceil((new Date(iso).getTime() - now.getTime()) / 60_000);
  return minutes <= 0 ? "expired" : `in ${formatDurationMinutes(minutes)}`;
}

export async function accessGrantCommand(
  email: string,
  opts: { role?: GrantRole; customRole?: string; env?: string; path?: string; expires?: string }
) {
  if (opts.path !== undefined && !opts.env) throw new Error("--path needs --env: folders belong to an environment.");
  const cfg = requireProjectConfig();
  const api = new ApiClient();
  const member = await findMember(api, cfg.workspace, email);
  const customRoleId = opts.customRole ? (await findCustomRole(api, cfg.workspace, opts.customRole)).id : undefined;

  const grant = await api.post<AccessGrant>(`${projectBase(cfg)}/access-grants`, {
    memberId: member.id,
    environmentSlug: opts.env,
    folderPath: opts.path === undefined ? undefined : parseFolder(opts.path),
    ...(customRoleId ? { customRoleId } : { role: opts.role ?? "developer" }),
    ...(opts.expires ? { expiresAt: expiresAtFrom(opts.expires) } : {}),
  });
  console.log(
    `Granted ${email} ${grant.customRoleName ?? grant.role} on ${cfg.project}${grant.environmentSlug ? `/${grant.environmentSlug}${grant.folderPath ?? ""}` : " (whole project)"}` +
      (grant.expiresAt ? `, expires ${grant.expiresAt}` : "")
  );
}

export async function accessListCommand() {
  const cfg = requireProjectConfig();
  const api = new ApiClient();
  const grants = await api.get<AccessGrant[]>(`${projectBase(cfg)}/access-grants`);
  if (grants.length === 0) {
    console.log("No access grants for this project.");
    return;
  }
  for (const g of grants) {
    const expiry = g.expiresAt ? `expires ${formatRemaining(g.expiresAt)}` : "permanent";
    console.log(`${g.id}  ${g.memberEmail}  ${g.customRoleName ?? g.role}  ${g.environmentSlug ? `${g.environmentSlug}${g.folderPath ?? ""}` : "(whole project)"}  ${expiry}`);
  }
}

export async function accessRevokeCommand(grantId: string) {
  const cfg = requireProjectConfig();
  const api = new ApiClient();
  await api.delete(`${projectBase(cfg)}/access-grants/${grantId}`);
  console.log(`Revoked grant ${grantId}`);
}

// ---------- Time-bound access requests (docs/feature/05-time-bound-access-requests.md) ----------

function scopeOf(r: AccessRequest): string {
  return r.environmentSlug ? `${r.projectSlug}/${r.environmentSlug}` : `${r.projectSlug} (whole project)`;
}

function describeRequest(r: AccessRequest): string {
  const minutes = r.approvedMinutes ?? r.requestedMinutes;
  let state: string = r.status;
  if (r.status === "pending") state = `pending (${r.approvals}/${r.approvalsRequired} approvals)`;
  if (r.status === "approved" && r.grantExpiresAt) state = `approved, expires ${formatRemaining(r.grantExpiresAt)}`;
  if (r.breakGlass) state += r.reviewedAt ? " [break-glass, reviewed]" : " [break-glass, needs review]";
  const reason = r.justification ? `  "${r.justification}"` : "";
  return `${r.id}  ${state}  ${r.requesterEmail}  ${r.role} on ${scopeOf(r)} for ${formatDurationMinutes(minutes)}${reason}`;
}

export async function accessRequestCommand(opts: {
  env?: string;
  role?: GrantRole;
  duration?: string;
  reason?: string;
  breakGlass?: boolean;
}) {
  const cfg = requireProjectConfig();
  const api = new ApiClient();
  const durationMinutes = opts.duration ? parseDurationMinutes(opts.duration) : undefined;
  const policy = await api.get<{ defaultMinutes: number }>(
    `${projectBase(cfg)}/access-requests/policy${opts.env ? `?environmentSlug=${encodeURIComponent(opts.env)}` : ""}`
  );
  const r = await api.post<AccessRequestCreated>(`${projectBase(cfg)}/access-requests`, {
    environmentSlug: opts.env,
    role: opts.role ?? "developer",
    durationMinutes: durationMinutes ?? policy.defaultMinutes,
    justification: opts.reason,
    ...(opts.breakGlass ? { breakGlass: true } : {}),
  });
  for (const w of r.warnings ?? []) console.warn(`Warning: ${w}`);
  if (r.status === "approved") {
    console.log(`Break-glass access granted: ${r.role} on ${scopeOf(r)} until ${r.grantExpiresAt}. An approver will review it.`);
  } else {
    console.log(`Requested ${r.role} on ${scopeOf(r)} for ${formatDurationMinutes(r.requestedMinutes)} (request ${r.id}).`);
  }
}

export async function accessRequestsCommand(opts: { pending?: boolean; mine?: boolean; review?: boolean; all?: boolean }) {
  const cfg = requireProjectConfig();
  const api = new ApiClient();
  const params = new URLSearchParams();
  if (opts.pending) params.set("status", "pending");
  if (opts.mine) params.set("mine", "true");
  if (opts.review) params.set("review", "pending");
  const qs = params.toString();
  const rows = await api.get<AccessRequest[]>(`${workspaceBase(cfg.workspace)}/access-requests${qs ? `?${qs}` : ""}`);
  if (rows.length === 0) {
    console.log("No access requests.");
    return;
  }
  for (const r of rows) console.log(describeRequest(r));
}

export async function accessApproveCommand(id: string, opts: { duration?: string; note?: string }) {
  const cfg = requireProjectConfig();
  const api = new ApiClient();
  const r = await api.post<AccessRequest>(`${workspaceBase(cfg.workspace)}/access-requests/${id}/approve`, {
    ...(opts.duration ? { durationMinutes: parseDurationMinutes(opts.duration) } : {}),
    ...(opts.note ? { note: opts.note } : {}),
  });
  if (r.status === "approved") {
    console.log(`Approved: ${r.requesterEmail} has ${r.role} on ${scopeOf(r)} until ${r.grantExpiresAt}.`);
  } else {
    console.log(`Approval recorded (${r.approvals}/${r.approvalsRequired}); more approvals needed.`);
  }
}

export async function accessDecideCommand(id: string, action: "deny" | "cancel" | "revoke", opts: { note?: string } = {}) {
  const cfg = requireProjectConfig();
  const api = new ApiClient();
  const r = await api.post<AccessRequest>(
    `${workspaceBase(cfg.workspace)}/access-requests/${id}/${action}`,
    action === "cancel" ? {} : opts.note ? { note: opts.note } : {}
  );
  const verb = { deny: "Denied", cancel: "Cancelled", revoke: "Ended access for" }[action];
  console.log(`${verb} request ${r.id}: ${r.requesterEmail}, ${r.role} on ${scopeOf(r)}.`);
}

export async function accessExtendCommand(id: string, opts: { duration: string; reason?: string }) {
  const cfg = requireProjectConfig();
  const api = new ApiClient();
  const r = await api.post<AccessRequestCreated>(`${workspaceBase(cfg.workspace)}/access-requests/${id}/extend`, {
    durationMinutes: parseDurationMinutes(opts.duration),
    ...(opts.reason ? { justification: opts.reason } : {}),
  });
  console.log(`Asked to extend ${scopeOf(r)} by ${formatDurationMinutes(r.requestedMinutes)} (request ${r.id}).`);
}

export async function accessReviewBreakGlassCommand(id: string, opts: { revoke?: boolean; note?: string }) {
  const cfg = requireProjectConfig();
  const api = new ApiClient();
  const r = await api.post<AccessRequest>(`${workspaceBase(cfg.workspace)}/access-requests/${id}/review`, {
    outcome: opts.revoke ? "revoke" : "acknowledge",
    ...(opts.note ? { note: opts.note } : {}),
  });
  console.log(`Reviewed break-glass request ${r.id}${opts.revoke ? " and ended the access" : ""}.`);
}

// ---------- Policies ----------

function describePolicy(p: AccessRequestPolicy, emails: Map<string, string>): string {
  const approvers = p.approverMemberIds.length
    ? p.approverMemberIds.map((id) => emails.get(id) ?? id).join(", ")
    : "any admin/owner";
  return [
    `${p.environmentSlug ?? "(whole project)"}`,
    `max ${formatDurationMinutes(p.maxMinutes)}`,
    `${p.minApprovals} approval(s) from ${approvers}`,
    p.requireJustification ? "justification required" : "no justification needed",
    p.allowBreakGlass ? "break-glass allowed" : null,
    p.revokeShareLinksOnExpiry ? "revokes share links on expiry" : null,
  ]
    .filter(Boolean)
    .join("  ·  ");
}

export async function accessPolicyListCommand() {
  const cfg = requireProjectConfig();
  const api = new ApiClient();
  const [policies, members] = await Promise.all([
    api.get<AccessRequestPolicy[]>(`${projectBase(cfg)}/access-request-policies`),
    api.get<Member[]>(`${workspaceBase(cfg.workspace)}/members`),
  ]);
  if (policies.length === 0) {
    console.log("No access request policies; workspace defaults apply (max 7d, 1 approval from any admin/owner, justification required).");
    return;
  }
  const emails = new Map(members.map((m) => [m.id, m.email]));
  for (const p of policies) console.log(`${p.id}  ${describePolicy(p, emails)}`);
}

export async function accessPolicySetCommand(opts: {
  env?: string;
  max?: string;
  approvals?: string;
  approver?: string[];
  justification?: boolean;
  breakGlass?: boolean;
  revokeShareLinks?: boolean;
}) {
  const cfg = requireProjectConfig();
  const api = new ApiClient();
  const approverMemberIds: string[] = [];
  for (const email of opts.approver ?? []) approverMemberIds.push((await findMember(api, cfg.workspace, email)).id);
  const minApprovals = opts.approvals ? Number(opts.approvals) : undefined;
  if (minApprovals !== undefined && (!Number.isInteger(minApprovals) || minApprovals < 1)) {
    throw new Error(`--approvals must be a positive whole number, got "${opts.approvals}"`);
  }
  const p = await api.put<AccessRequestPolicy>(`${projectBase(cfg)}/access-request-policies`, {
    environmentSlug: opts.env,
    ...(opts.max ? { maxMinutes: parseDurationMinutes(opts.max) } : {}),
    ...(minApprovals !== undefined ? { minApprovals } : {}),
    approverMemberIds,
    requireJustification: opts.justification !== false,
    allowBreakGlass: !!opts.breakGlass,
    revokeShareLinksOnExpiry: !!opts.revokeShareLinks,
  });
  const emails = new Map<string, string>();
  (opts.approver ?? []).forEach((email, i) => emails.set(approverMemberIds[i], email));
  console.log(`Saved policy: ${describePolicy(p, emails)}`);
}

export async function accessPolicyDeleteCommand(policyId: string) {
  const cfg = requireProjectConfig();
  const api = new ApiClient();
  await api.delete(`${projectBase(cfg)}/access-request-policies/${policyId}`);
  console.log(`Deleted policy ${policyId}; workspace defaults apply to that scope.`);
}

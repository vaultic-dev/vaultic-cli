import type { AccessGrant, GrantRole } from "../shared/index.js";
import { ApiClient } from "../lib/api.js";
import { requireProjectConfig } from "../lib/project-config.js";
import { workspaceBase, projectBase } from "../lib/context.js";

export async function accessGrantCommand(email: string, opts: { role?: GrantRole; env?: string }) {
  const cfg = requireProjectConfig();
  const api = new ApiClient();
  const members = await api.get<{ id: string; email: string }[]>(`${workspaceBase(cfg.workspace)}/members`);
  const member = members.find((m) => m.email.toLowerCase() === email.toLowerCase());
  if (!member) {
    throw new Error(`No member with email ${email} in this workspace.`);
  }

  const grant = await api.post<AccessGrant>(`${projectBase(cfg)}/access-grants`, {
    memberId: member.id,
    environmentSlug: opts.env,
    role: opts.role ?? "developer",
  });
  console.log(
    `Granted ${email} ${grant.role} on ${cfg.project}${grant.environmentSlug ? `/${grant.environmentSlug}` : " (whole project)"}`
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
    console.log(`${g.id}  ${g.memberEmail}  ${g.role}  ${g.environmentSlug ?? "(whole project)"}`);
  }
}

export async function accessRevokeCommand(grantId: string) {
  const cfg = requireProjectConfig();
  const api = new ApiClient();
  await api.delete(`${projectBase(cfg)}/access-grants/${grantId}`);
  console.log(`Revoked grant ${grantId}`);
}

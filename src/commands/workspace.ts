import type { WorkspaceInviteCreated, WorkspaceInvite, WorkspaceMember, InviteRole, Role } from "../shared/index.js";
import { ApiClient } from "../lib/api.js";
import { requireProjectConfig } from "../lib/project-config.js";
import { workspaceBase } from "../lib/context.js";
import { webUrl } from "../lib/web-url.js";
import { findCustomRole } from "./roles.js";

export async function workspaceInviteCommand(email: string, opts: { role?: InviteRole }) {
  const cfg = requireProjectConfig();
  const api = new ApiClient();
  const invite = await api.post<WorkspaceInviteCreated>(`${workspaceBase(cfg.workspace)}/invites`, {
    email,
    role: opts.role ?? "developer",
  });
  console.log(`Invited ${email} as ${invite.role}. Share this link:`);
  console.log(`${await webUrl(api)}/accept-invite/${invite.token}`);
  if (invite.expiresAt) console.log(`(expires ${invite.expiresAt})`);
}

export async function workspaceInvitesCommand() {
  const cfg = requireProjectConfig();
  const api = new ApiClient();
  const invites = await api.get<WorkspaceInvite[]>(`${workspaceBase(cfg.workspace)}/invites`);
  if (invites.length === 0) {
    console.log("No pending invites.");
    return;
  }
  for (const i of invites) {
    console.log(`${i.id}  ${i.email}  ${i.role}  invited by ${i.invitedByEmail ?? "?"}  expires ${i.expiresAt ?? "never"}`);
  }
}

export async function workspaceRevokeInviteCommand(inviteId: string) {
  const cfg = requireProjectConfig();
  const api = new ApiClient();
  await api.post(`${workspaceBase(cfg.workspace)}/invites/${inviteId}/revoke`);
  console.log(`Revoked invite ${inviteId}`);
}

export async function workspaceMembersCommand() {
  const cfg = requireProjectConfig();
  const api = new ApiClient();
  const members = await api.get<WorkspaceMember[]>(`${workspaceBase(cfg.workspace)}/members`);
  for (const m of members) {
    console.log(`${m.id}  ${m.name} <${m.email}>  ${m.role}${m.customRoleName ? ` + ${m.customRoleName}` : ""}`);
  }
}

async function findMemberByEmail(api: ApiClient, workspace: string, email: string): Promise<WorkspaceMember> {
  const members = await api.get<WorkspaceMember[]>(`${workspaceBase(workspace)}/members`);
  const member = members.find((m) => m.email.toLowerCase() === email.toLowerCase());
  if (!member) {
    console.error(`No member with email ${email} in this workspace.`);
    process.exit(1);
  }
  return member;
}

/** `role` sets the built-in role (and clears a custom role unless `--custom` is also given);
 *  `--custom <role>` assigns a workspace-scope custom role to a developer/read-only member;
 *  `--clear-custom` drops it. docs/feature/08-custom-roles.md */
export async function workspaceSetRoleCommand(
  email: string,
  role: Role | undefined,
  opts: { custom?: string; clearCustom?: boolean } = {}
) {
  if (!role && !opts.custom && !opts.clearCustom) throw new Error("Give a role, --custom <role> or --clear-custom.");
  if (opts.custom && opts.clearCustom) throw new Error("--custom and --clear-custom can't be combined.");
  const cfg = requireProjectConfig();
  const api = new ApiClient();
  const member = await findMemberByEmail(api, cfg.workspace, email);
  const customRoleId = opts.custom
    ? (await findCustomRole(api, cfg.workspace, opts.custom)).id
    : opts.clearCustom
      ? null
      : undefined;
  const updated = await api.patch<WorkspaceMember>(`${workspaceBase(cfg.workspace)}/members/${member.id}`, {
    ...(role ? { role } : {}),
    ...(customRoleId !== undefined ? { customRoleId } : {}),
  });
  console.log(`${email} is now ${updated.role}${updated.customRoleName ? ` with custom role "${updated.customRoleName}"` : ""}`);
}

export async function workspaceRemoveMemberCommand(email: string) {
  const cfg = requireProjectConfig();
  const api = new ApiClient();
  const member = await findMemberByEmail(api, cfg.workspace, email);
  await api.delete(`${workspaceBase(cfg.workspace)}/members/${member.id}`);
  console.log(`Removed ${email} from the workspace`);
}

export async function workspaceAcceptInviteCommand(token: string) {
  const api = new ApiClient();
  const result = await api.post<{ workspace: { slug: string; name: string } }>(`/invites/${token}/accept`);
  console.log(`Joined "${result.workspace.name}" (${result.workspace.slug})`);
}

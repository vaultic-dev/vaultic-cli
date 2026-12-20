import {
  PERMISSIONS,
  type CustomRole,
  type CustomRoleUsage,
  type Permission,
  type PermissionsCatalog,
  type RoleScope,
} from "../shared/index.js";
import { ApiClient, ApiError } from "../lib/api.js";
import { requireProjectConfig } from "../lib/project-config.js";
import { workspaceBase } from "../lib/context.js";

/** Custom roles (docs/feature/08-custom-roles.md). */

/** Finds a custom role by id or (case-insensitive) name. Exported for access/workspace commands. */
export async function findCustomRole(api: ApiClient, workspace: string, nameOrId: string): Promise<CustomRole> {
  const roles = await api.get<CustomRole[]>(`${workspaceBase(workspace)}/roles`);
  const role = roles.find((r) => r.id === nameOrId) ?? roles.find((r) => r.name.toLowerCase() === nameOrId.toLowerCase());
  if (!role) throw new Error(`No custom role "${nameOrId}" in this workspace. See: vaultic workspace roles list`);
  return role;
}

/** "a,b c" → validated permission list. Exported for tests. */
export function parsePermissions(values: string[]): Permission[] {
  const out: Permission[] = [];
  for (const raw of values.flatMap((v) => v.split(/[\s,]+/)).filter(Boolean)) {
    if (!(PERMISSIONS as readonly string[]).includes(raw)) {
      throw new Error(`Unknown permission "${raw}". See: vaultic workspace roles permissions`);
    }
    if (!out.includes(raw as Permission)) out.push(raw as Permission);
  }
  return out;
}

export async function rolesListCommand() {
  const cfg = requireProjectConfig();
  const api = new ApiClient();
  const roles = await api.get<CustomRole[]>(`${workspaceBase(cfg.workspace)}/roles`);
  console.log("Built-in: owner, admin, developer, read-only");
  if (roles.length === 0) {
    console.log("No custom roles.");
    return;
  }
  for (const r of roles) {
    console.log(`${r.id}  ${r.name}  ${r.scope}  ${r.permissions.length} permission(s)  used by ${r.usageCount ?? 0}`);
  }
}

export async function rolesShowCommand(nameOrId: string) {
  const cfg = requireProjectConfig();
  const api = new ApiClient();
  const builtin = ["owner", "admin", "developer", "read-only"];
  if (builtin.includes(nameOrId)) {
    const catalog = await api.get<PermissionsCatalog>(`${workspaceBase(cfg.workspace)}/permissions`);
    console.log(`${nameOrId} (built-in)`);
    for (const p of catalog.builtinRoles[nameOrId] ?? []) console.log(`  ${p}`);
    return;
  }
  const role = await findCustomRole(api, cfg.workspace, nameOrId);
  console.log(`${role.name} (${role.scope} role, id ${role.id})`);
  if (role.description) console.log(role.description);
  for (const p of role.permissions) console.log(`  ${p}`);
  console.log(`Used by ${role.usageCount ?? 0} member(s)/grant(s)`);
}

export async function rolesPermissionsCommand() {
  const cfg = requireProjectConfig();
  const api = new ApiClient();
  const catalog = await api.get<PermissionsCatalog>(`${workspaceBase(cfg.workspace)}/permissions`);
  for (const g of catalog.groups) {
    console.log(`${g.label} (${g.level} level)`);
    for (const p of g.permissions) {
      const deps = catalog.dependencies[p.id];
      const ownerOnly = catalog.ownerOnly.includes(p.id) ? "  [owner only]" : "";
      console.log(`  ${p.id.padEnd(26)} ${p.label}${ownerOnly}${deps?.length ? `  (needs ${deps.join(", ")})` : ""}`);
    }
  }
  console.log(`\nYour permissions: ${catalog.myPermissions?.join(", ") || "(none workspace-wide)"}`);
}

export async function rolesCreateCommand(opts: { name: string; scope?: RoleScope; perm: string[]; description?: string }) {
  const cfg = requireProjectConfig();
  const api = new ApiClient();
  const permissions = parsePermissions(opts.perm);
  if (permissions.length === 0) throw new Error("Give at least one --perm.");
  const role = await api.post<CustomRole>(`${workspaceBase(cfg.workspace)}/roles`, {
    name: opts.name,
    scope: opts.scope ?? "project",
    permissions,
    ...(opts.description ? { description: opts.description } : {}),
  });
  console.log(`Created ${role.scope} role "${role.name}" (${role.id}) with ${role.permissions.length} permission(s)`);
  if (role.addedDependencies?.length) console.log(`  added dependencies: ${role.addedDependencies.join(", ")}`);
}

export async function rolesDeleteCommand(nameOrId: string) {
  const cfg = requireProjectConfig();
  const api = new ApiClient();
  const role = await findCustomRole(api, cfg.workspace, nameOrId);
  try {
    await api.delete(`${workspaceBase(cfg.workspace)}/roles/${role.id}`);
  } catch (err) {
    if (err instanceof ApiError && err.status === 409 && err.details?.usage) {
      const usage = err.details.usage as CustomRoleUsage;
      console.error(`Role "${role.name}" is still assigned. Reassign or revoke these first:`);
      for (const m of usage.members) console.error(`  member ${m.email}`);
      for (const g of usage.grants) console.error(`  grant ${g.grantId}  ${g.email}  ${g.projectSlug}${g.environmentSlug ? `/${g.environmentSlug}` : ""}`);
      process.exit(1);
    }
    throw err;
  }
  console.log(`Deleted role "${role.name}"`);
}

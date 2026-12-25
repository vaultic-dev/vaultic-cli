import { z } from 'zod';

// ---------- Custom roles & fine-grained permissions (docs/feature/08-custom-roles.md) ----------
//
// The action vocabulary every user-facing authorization check is expressed in. The four built-in
// roles map to fixed permission sets that reproduce the old role ladder exactly; a workspace on
// the TEAM plan may add its own named sets ("custom roles"). Service tokens and agents are not
// permission-based: they keep their READ/WRITE scope.

export const PERMISSIONS = [
  // Secrets
  'secrets.read_metadata',
  'secrets.reveal',
  'secrets.export',
  'secrets.history_reveal',
  'secrets.write',
  'secrets.delete',
  'secrets.rollback_restore',
  'secrets.rotate',
  'secrets.rotation_execute',
  'secrets.share',
  'secrets.stage',
  // Environments
  'environments.sandbox',
  'environments.manage',
  'environments.promote',
  'overrides.use',
  // Approvals / sync / network
  'proposals.approve',
  'cloud_sync.manage',
  'cloud_sync.trigger',
  'trusted_ips.manage',
  // Workspace
  'access.manage',
  'members.manage',
  'tokens.manage',
  'agents.manage',
  'webhooks.manage',
  'policies.manage',
  'kms.use',
  'kms.manage',
  'audit.read',
  'sso.manage',
  'billing.manage',
  'workspace.delete',
] as const;

export const PermissionSchema = z.enum(PERMISSIONS);
export type Permission = z.infer<typeof PermissionSchema>;

export interface PermissionInfo {
  id: Permission;
  label: string;
  description: string;
}

export interface PermissionGroup {
  id: 'secrets' | 'environments' | 'governance' | 'workspace';
  label: string;
  /** `project` permissions apply per project/environment (grants); `workspace` ones only at
   *  workspace level. */
  level: 'project' | 'workspace';
  permissions: PermissionInfo[];
}

export const PERMISSION_GROUPS: PermissionGroup[] = [
  {
    id: 'secrets',
    label: 'Secrets',
    level: 'project',
    permissions: [
      { id: 'secrets.read_metadata', label: 'Read metadata', description: 'List keys, notes, tags, types, history entries and comments, without values.' },
      { id: 'secrets.reveal', label: 'Reveal values', description: 'See secret values: reveal, unmasked lists, masked previews, previous values.' },
      { id: 'secrets.export', label: 'Export', description: 'Download every value of an environment at once (export, SDK/CLI pulls).' },
      { id: 'secrets.history_reveal', label: 'Reveal history', description: 'See the values of past versions and point-in-time states.' },
      { id: 'secrets.write', label: 'Write', description: 'Create and update secrets, rename, edit metadata, import, named snapshots.' },
      { id: 'secrets.delete', label: 'Delete', description: 'Move secrets to the trash.' },
      { id: 'secrets.rollback_restore', label: 'Rollback & restore', description: 'Roll back to a previous version and restore from the trash.' },
      { id: 'secrets.rotate', label: 'Rotate manually', description: 'Rotate a value by hand (keeps the previous value for the grace window).' },
      { id: 'secrets.rotation_execute', label: 'Run provider rotation', description: 'Run provider-assisted rotation and retire previous credentials.' },
      { id: 'secrets.share', label: 'Share links', description: 'Create one-time share links for secret values.' },
      { id: 'secrets.stage', label: 'Stage versions', description: 'Stage a version for a limited audience before publishing it.' },
    ],
  },
  {
    id: 'environments',
    label: 'Environments',
    level: 'project',
    permissions: [
      { id: 'environments.sandbox', label: 'Sandboxes', description: 'Create sandbox environments and delete your own.' },
      { id: 'environments.manage', label: 'Manage environments', description: 'Create, rename, lock, unlock and delete base environments; project configuration (git integration, dynamic secret configs, snapshot restore).' },
      { id: 'environments.promote', label: 'Promote', description: 'Promote changed values from another environment into this one.' },
      { id: 'overrides.use', label: 'Personal overrides', description: 'Set and clear your own personal override values.' },
    ],
  },
  {
    id: 'governance',
    label: 'Approvals, sync & network',
    level: 'project',
    permissions: [
      { id: 'proposals.approve', label: 'Approve change requests', description: 'Approve or reject change requests on locked environments.' },
      { id: 'cloud_sync.manage', label: 'Manage cloud sync', description: 'Configure and remove cloud sync targets.' },
      { id: 'cloud_sync.trigger', label: 'Trigger cloud sync', description: 'Run an existing cloud sync now.' },
      { id: 'trusted_ips.manage', label: 'Manage trusted IPs', description: 'View and edit an environment’s IP allowlist.' },
    ],
  },
  {
    id: 'workspace',
    label: 'Workspace',
    level: 'workspace',
    permissions: [
      { id: 'access.manage', label: 'Manage access', description: 'Project/environment grants, access requests, access reviews and project roles.' },
      { id: 'members.manage', label: 'Manage members', description: 'Invite, remove and change members’ roles; workspace roles.' },
      { id: 'tokens.manage', label: 'Manage tokens', description: 'Create, list and revoke service tokens.' },
      { id: 'agents.manage', label: 'Manage agents', description: 'AI agents, sessions, approvals and proxied services.' },
      { id: 'webhooks.manage', label: 'Manage webhooks', description: 'Create, edit and delete webhooks.' },
      { id: 'policies.manage', label: 'Manage policies', description: 'Policy-as-code guardrails.' },
      { id: 'kms.use', label: 'Use KMS keys', description: 'Encrypt, decrypt, sign and verify with every KMS key of the workspace.' },
      { id: 'kms.manage', label: 'Manage KMS keys', description: 'Create, rotate, disable and delete KMS keys, and give tokens access to them.' },
      { id: 'audit.read', label: 'Read audit log', description: 'Read and export the audit log for what you can see.' },
      { id: 'sso.manage', label: 'Manage SSO', description: 'Configure SAML single sign-on.' },
      { id: 'billing.manage', label: 'Manage billing', description: 'Change the plan and payment details.' },
      { id: 'workspace.delete', label: 'Delete workspace', description: 'Delete the workspace and everything in it.' },
    ],
  },
];

/** Permissions evaluated per project/environment (what a PROJECT role may hold). */
export const PROJECT_PERMISSIONS: Permission[] = PERMISSION_GROUPS.filter(g => g.level === 'project').flatMap(g =>
  g.permissions.map(p => p.id)
);
/** Permissions evaluated at workspace level only. */
export const WORKSPACE_PERMISSIONS: Permission[] = PERMISSION_GROUPS.filter(g => g.level === 'workspace').flatMap(g =>
  g.permissions.map(p => p.id)
);

/** Only an OWNER may create, edit or assign a custom role holding any of these. */
export const OWNER_ONLY_PERMISSIONS: Permission[] = ['members.manage', 'billing.manage', 'workspace.delete', 'sso.manage'];

/** Direct dependencies: holding the key is meaningless without the listed permissions. The
 *  server adds missing dependencies (transitively) and echoes the final set back. */
export const PERMISSION_DEPENDENCIES: Partial<Record<Permission, Permission[]>> = {
  'secrets.reveal': ['secrets.read_metadata'],
  'secrets.export': ['secrets.reveal'],
  'secrets.history_reveal': ['secrets.reveal'],
  'secrets.share': ['secrets.reveal'],
  'secrets.write': ['secrets.read_metadata'],
  'secrets.delete': ['secrets.read_metadata'],
  'secrets.rollback_restore': ['secrets.write'],
  'secrets.rotate': ['secrets.write'],
  'secrets.rotation_execute': ['secrets.rotate'],
  'secrets.stage': ['secrets.read_metadata'],
  'environments.sandbox': ['secrets.write'],
  'environments.manage': ['secrets.read_metadata'],
  'environments.promote': ['secrets.write'],
  'overrides.use': ['secrets.read_metadata'],
  'proposals.approve': ['secrets.read_metadata'],
  'cloud_sync.manage': ['secrets.read_metadata'],
  'cloud_sync.trigger': ['secrets.read_metadata'],
  'trusted_ips.manage': ['secrets.read_metadata'],
  'kms.manage': ['kms.use'],
};

const ORDER = new Map<Permission, number>(PERMISSIONS.map((p, i) => [p, i]));

/** Sorts into vocabulary order and removes duplicates. */
export function sortPermissions(perms: Iterable<Permission>): Permission[] {
  return Array.from(new Set(perms)).sort((a, b) => ORDER.get(a)! - ORDER.get(b)!);
}

/** `perms` plus every transitive dependency, in vocabulary order. */
export function withPermissionDependencies(perms: Iterable<Permission>): Permission[] {
  const out = new Set<Permission>();
  const stack = Array.from(perms);
  while (stack.length > 0) {
    const p = stack.pop()!;
    if (out.has(p)) continue;
    out.add(p);
    for (const dep of PERMISSION_DEPENDENCIES[p] ?? []) stack.push(dep);
  }
  return sortPermissions(out);
}

/** Dependencies `perms` is missing (what `withPermissionDependencies` would add). */
export function missingPermissionDependencies(perms: Iterable<Permission>): Permission[] {
  const have = new Set(perms);
  return withPermissionDependencies(have).filter(p => !have.has(p));
}

const READ_ONLY_PERMISSIONS: Permission[] = [
  'secrets.read_metadata',
  'secrets.reveal',
  'secrets.export',
  'secrets.history_reveal',
  'secrets.share',
  'overrides.use',
  'audit.read',
];

const DEVELOPER_PERMISSIONS: Permission[] = [
  ...READ_ONLY_PERMISSIONS,
  'secrets.write',
  'secrets.delete',
  'secrets.rollback_restore',
  'secrets.rotate',
  'secrets.stage',
  'environments.sandbox',
  'environments.promote',
  'cloud_sync.trigger',
];

/** Built-in role → permission set. These reproduce the pre-custom-roles behavior exactly; they
 *  are immutable. Keys use the API role spelling. */
export const BUILTIN_ROLE_PERMISSIONS: Record<'owner' | 'admin' | 'developer' | 'read-only', Permission[]> = {
  owner: sortPermissions(PERMISSIONS),
  admin: sortPermissions(PERMISSIONS.filter(p => p !== 'billing.manage' && p !== 'workspace.delete')),
  developer: sortPermissions(DEVELOPER_PERMISSIONS),
  'read-only': sortPermissions(READ_ONLY_PERMISSIONS),
};

export const RoleScopeSchema = z.enum(['workspace', 'project']);
export type RoleScope = z.infer<typeof RoleScopeSchema>;

const RoleNameSchema = z
  .string()
  .trim()
  .min(1, 'name is required')
  .max(64, 'name must be 64 characters or fewer')
  .refine(
    n => !['owner', 'admin', 'developer', 'read-only', 'read only', 'readonly'].includes(n.toLowerCase()),
    'that name is reserved for a built-in role'
  );

export const CreateCustomRoleRequestSchema = z.object({
  name: RoleNameSchema,
  description: z.string().trim().max(500).nullable().optional(),
  /** `project` roles are assigned on access grants and may only hold project permissions;
   *  `workspace` roles are assigned to members and may hold any permission (project permissions
   *  in a workspace role apply to every project). */
  scope: RoleScopeSchema,
  permissions: z.array(PermissionSchema).min(1, 'pick at least one permission').max(PERMISSIONS.length * 2),
});
export type CreateCustomRoleRequest = z.infer<typeof CreateCustomRoleRequestSchema>;

/** Scope is fixed at creation: changing it would invalidate every assignment. */
export const UpdateCustomRoleRequestSchema = z.object({
  name: RoleNameSchema.optional(),
  description: z.string().trim().max(500).nullable().optional(),
  permissions: z.array(PermissionSchema).min(1, 'pick at least one permission').max(PERMISSIONS.length * 2).optional(),
});
export type UpdateCustomRoleRequest = z.infer<typeof UpdateCustomRoleRequestSchema>;

export const CustomRoleSchema = z.object({
  id: z.string(),
  workspaceId: z.string(),
  name: z.string(),
  description: z.string().nullable(),
  scope: RoleScopeSchema,
  permissions: z.array(PermissionSchema),
  createdById: z.string().nullable(),
  createdAt: z.string(),
  updatedAt: z.string(),
  /** members (workspace roles) or active grants (project roles) using it; list/get only */
  usageCount: z.number().int().optional(),
  /** dependencies the server added to the requested set; create/update only */
  addedDependencies: z.array(PermissionSchema).optional(),
});
export type CustomRole = z.infer<typeof CustomRoleSchema>;

/** 409 body detail when deleting a role that is still assigned. */
export const CustomRoleUsageSchema = z.object({
  members: z.array(z.object({ memberId: z.string(), email: z.string() })),
  grants: z.array(
    z.object({
      grantId: z.string(),
      email: z.string(),
      projectSlug: z.string(),
      environmentSlug: z.string().nullable(),
    })
  ),
});
export type CustomRoleUsage = z.infer<typeof CustomRoleUsageSchema>;

/** GET /:workspaceSlug/permissions */
export const PermissionsCatalogSchema = z.object({
  permissions: z.array(PermissionSchema),
  groups: z.array(
    z.object({
      id: z.string(),
      label: z.string(),
      level: z.enum(['project', 'workspace']),
      permissions: z.array(z.object({ id: PermissionSchema, label: z.string(), description: z.string() })),
    })
  ),
  dependencies: z.record(z.array(PermissionSchema)),
  ownerOnly: z.array(PermissionSchema),
  builtinRoles: z.record(z.array(PermissionSchema)),
  /** the caller's workspace-wide permissions (project permissions here apply to every project);
   *  per-environment permissions come on environment responses as `myPermissions`. Null for
   *  service tokens and agents. */
  myPermissions: z.array(PermissionSchema).nullable(),
  /** the caller's assigned workspace custom role, if any */
  myCustomRole: z.object({ id: z.string(), name: z.string() }).nullable(),
});
export type PermissionsCatalog = z.infer<typeof PermissionsCatalogSchema>;

/** `PATCH /:workspaceSlug/members/:memberId` body. Either field may be sent alone. */
export const UpdateMemberRequestSchema = z
  .object({
    role: z.enum(['owner', 'admin', 'developer', 'read-only']).optional(),
    /** a workspace-scope custom role; null clears it. Only for developer/read-only members. */
    customRoleId: z.string().nullable().optional(),
  })
  .refine(b => b.role !== undefined || b.customRoleId !== undefined, 'send role and/or customRoleId');
export type UpdateMemberRequest = z.infer<typeof UpdateMemberRequestSchema>;

import type { ServiceToken, ServiceTokenCreated } from "../shared/index.js";
import { KmsScopeSchema, parseDurationMs } from "../shared/index.js";
import { ApiClient } from "../lib/api.js";
import { requireProjectConfig } from "../lib/project-config.js";
import { parseFolder, workspaceBase } from "../lib/context.js";

export interface CreateTokenOptions {
  env?: string;
  path?: string;
  readOnly?: boolean;
  expires?: string;
  kms?: string[];
  secrets?: boolean;
}

export async function tokensCreateCommand(name: string, opts: CreateTokenOptions) {
  const kmsScopes = opts.kms ?? [];
  for (const scope of kmsScopes) {
    const parsed = KmsScopeSchema.safeParse(scope);
    if (!parsed.success) throw new Error(`--kms ${scope}: ${parsed.error.issues[0]!.message}`);
  }
  const secretsAccess = kmsScopes.length === 0 || !!opts.secrets;
  if (!secretsAccess && (opts.env || opts.path !== undefined || opts.readOnly)) {
    throw new Error("--env, --path and --read-only are about secrets. A token with --kms has no access to secrets unless you add --secrets.");
  }
  if (opts.path !== undefined && !opts.env) throw new Error("--path needs --env: folders belong to an environment.");
  const cfg = requireProjectConfig();
  const api = new ApiClient();
  const expiresInDays = opts.expires ? parseExpiresDays(opts.expires) : undefined;
  const token = await api.post<ServiceTokenCreated>(`${workspaceBase(cfg.workspace)}/tokens`, {
    name,
    secretsAccess,
    ...(kmsScopes.length > 0 ? { kmsScopes } : {}),
    projectSlug: secretsAccess ? cfg.project : undefined,
    environmentSlug: opts.env,
    folderPath: opts.path === undefined ? undefined : parseFolder(opts.path),
    access: opts.readOnly ? "read" : "write",
    expiresInDays,
  });
  console.log(`Created token "${name}" (${token.access}):`);
  console.log(token.token);
  console.log("\nStore this now — it will not be shown again.");
}

export async function tokensListCommand() {
  const cfg = requireProjectConfig();
  const api = new ApiClient();
  const tokens = await api.get<ServiceToken[]>(`${workspaceBase(cfg.workspace)}/tokens`);
  for (const t of tokens) {
    const status = t.revokedAt ? "revoked" : t.expiresAt && new Date(t.expiresAt) < new Date() ? "expired" : "active";
    console.log(`${t.id}  ${t.name}  ${t.access}${t.folderPath ? ` ${t.folderPath}` : ""}${t.kmsScopes?.length ? ` kms(${t.kmsScopes.join(",")})` : ""}  ${status}`);
  }
}

export async function tokensRevokeCommand(tokenId: string) {
  const cfg = requireProjectConfig();
  const api = new ApiClient();
  await api.post(`${workspaceBase(cfg.workspace)}/tokens/${tokenId}/revoke`);
  console.log(`Revoked token ${tokenId}`);
}

/** `--expires` accepts a bare number of days ("90", for backward compatibility) or any
 *  `parseDurationMs`-style duration ("24h", "30d", ...); the latter is converted to days
 *  since the API's `expiresInDays` field is day-granular. */
function parseExpiresDays(expr: string): number {
  if (/^\d+$/.test(expr)) return Number(expr);
  return Math.max(1, Math.round(parseDurationMs(expr) / 86_400_000));
}

import type {
  WorkloadClaimPredicate,
  WorkloadProvider,
  WorkloadProviderKind,
  WorkloadTrustRule,
} from "../shared/index.js";
import { WORKLOAD_PROVIDER_PRESETS, WorkloadProviderKindSchema } from "../shared/index.js";
import { readFileSync } from "node:fs";
import { ApiClient } from "../lib/api.js";
import { parseFolder, workspaceBase } from "../lib/context.js";
import { requireProjectConfig } from "../lib/project-config.js";
import { loadCredentials, saveCredentials, DEFAULT_SERVER_URL } from "../lib/credentials.js";
import { detectOidcSource, NO_OIDC_SOURCE_MESSAGE } from "../lib/workload-oidc.js";
import { exchangeWorkloadToken, resolveWorkloadLogin, DEFAULT_WORKLOAD_AUDIENCE } from "../lib/workload-session.js";

/**
 * `vaultic workload-identity ...` and `vaultic login --workload` — see
 * docs/features/workload-identity-federation-v1.md.
 *
 * The management subcommands authenticate as a normal admin user (they configure the trust
 * policy). Only `login --workload` and `test` touch the ambient OIDC token.
 */

function providersUrl(workspace: string): string {
  return `${workspaceBase(workspace)}/workload-providers`;
}

/**
 * `vaultic login --workload` — verifies the runtime really can authenticate, then saves the
 * *provider reference* (never the token) so later commands in the same job authenticate with no
 * further setup. In a workflow that sets `$VAULTIC_WORKLOAD_PROVIDER`, this step is optional
 * altogether; running it is worth it anyway, because it fails loudly at the top of the job
 * instead of at whichever command first needed a secret.
 */
export async function workloadLoginCommand(opts: {
  provider?: string;
  workspace?: string;
  audience?: string;
  server?: string;
  profile?: string;
}) {
  const serverUrl = opts.server ?? loadCredentials(opts.profile)?.serverUrl ?? process.env.VAULTIC_API_URL ?? DEFAULT_SERVER_URL;
  const login = resolveWorkloadLogin({
    provider: opts.provider,
    workspace: opts.workspace,
    audience: opts.audience,
  });
  if (!login) {
    throw new Error(
      "Which workload identity provider should this exchange against? Pass --provider <slug> " +
        "(or set $VAULTIC_WORKLOAD_PROVIDER). `vaultic workload-identity list` shows the slugs."
    );
  }

  const source = detectOidcSource();
  if (!source) throw new Error(NO_OIDC_SOURCE_MESSAGE);
  console.log(`Using ${source.description}`);

  const result = await exchangeWorkloadToken(serverUrl, login);

  saveCredentials(
    {
      serverUrl,
      // Deliberately empty: the exchanged token is short-lived and stays in memory only (see
      // lib/workload-session.ts). Everything below is a reference, not a credential.
      token: "",
      workload: { provider: login.provider, workspace: login.workspace, audience: login.audience },
    },
    opts.profile
  );

  console.log(
    `Authenticated as workload → workspace "${result.workspaceSlug}", rule "${result.rule.name}" ` +
      `(${result.rule.access}${scopeSuffix(result.rule)})`
  );
  console.log(`Token expires at ${result.expiresAt} — later commands re-exchange automatically.`);
}

/**
 * `vaultic workload-identity test` — reports which rule *would* match, minting nothing. This is
 * the single most useful command when a trust policy silently doesn't match, because the dry-run
 * response includes the claim *values* the server matched on, which the ordinary 403 withholds.
 */
export async function workloadTestCommand(opts: {
  provider?: string;
  workspace?: string;
  audience?: string;
  server?: string;
  token?: string;
  json?: boolean;
}) {
  const serverUrl = opts.server ?? loadCredentials()?.serverUrl ?? process.env.VAULTIC_API_URL ?? DEFAULT_SERVER_URL;
  const login = resolveWorkloadLogin(
    { provider: opts.provider, workspace: opts.workspace, audience: opts.audience },
    loadCredentials()?.workload
  );
  if (!login) {
    throw new Error("Pass --provider <slug> (or set $VAULTIC_WORKLOAD_PROVIDER).");
  }

  // `--token <file|->` lets an operator test a token captured from a job on their own machine,
  // where there is no ambient source to detect.
  if (opts.token) {
    process.env.VAULTIC_WORKLOAD_TOKEN = readSuppliedToken(opts.token);
  } else {
    const source = detectOidcSource();
    if (!source) throw new Error(NO_OIDC_SOURCE_MESSAGE);
    console.error(`Using ${source.description}`);
  }

  // Exits non-zero on no match: this is meant to be usable as a CI assertion, not just for
  // eyeballing. `exchangeWorkloadToken` throws with the server's advice already formatted.
  const result = await exchangeWorkloadToken(serverUrl, login, { dryRun: true });

  if (opts.json) {
    console.log(JSON.stringify(result, null, 2));
    return;
  }
  console.log(`Would match rule "${result.rule.name}" in workspace "${result.workspaceSlug}"`);
  console.log(`  access: ${result.rule.access}${scopeSuffix(result.rule)}`);
  console.log("  matched on:");
  for (const [claim, value] of Object.entries(result.claims)) {
    console.log(`    ${claim} = ${value}`);
  }
  console.log("\nNothing was minted — this was a dry run.");
}

export async function workloadListCommand(opts: { json?: boolean } = {}) {
  const cfg = requireProjectConfig();
  const api = new ApiClient();
  const providers = await api.get<WorkloadProvider[]>(providersUrl(cfg.workspace));

  if (opts.json) {
    console.log(JSON.stringify(providers, null, 2));
    return;
  }
  if (providers.length === 0) {
    console.log("No workload identity providers. Create one with `vaultic workload-identity create`.");
    return;
  }
  for (const p of providers) {
    const status = p.disabledAt ? "disabled" : "active";
    const used = p.lastUsedAt ? `last used ${p.lastUsedAt}` : "never used";
    console.log(`${p.slug}  ${p.kind}  ${status}  ${p.ruleCount} rule(s)  ${used}`);
    console.log(`    id: ${p.id}  issuer: ${p.issuerUrl}  audience: ${p.audience}`);
  }
}

export async function workloadCreateCommand(
  name: string,
  opts: { kind?: string; issuer?: string; audience?: string; jwksUri?: string; jwksFile?: string }
) {
  const cfg = requireProjectConfig();
  const kind = parseKind(opts.kind);
  const api = new ApiClient();

  const provider = await api.post<WorkloadProvider>(providersUrl(cfg.workspace), {
    name,
    kind,
    issuerUrl: opts.issuer,
    audience: opts.audience ?? DEFAULT_WORKLOAD_AUDIENCE,
    jwksUri: opts.jwksUri,
    // The escape hatch for a self-hosted Kubernetes cluster whose OIDC discovery endpoint the
    // Vaultic server can't reach: `kubectl get --raw /openid/v1/jwks > jwks.json`.
    jwksJson: opts.jwksFile ? readFileSync(opts.jwksFile, "utf8") : undefined,
  });

  console.log(`Created workload identity provider "${provider.name}" (${provider.kind})`);
  console.log(`  slug:   ${provider.slug}   <- use this as --provider / $VAULTIC_WORKLOAD_PROVIDER`);
  console.log(`  issuer: ${provider.issuerUrl}`);
  console.log(`  audience: ${provider.audience}`);
  console.log("\nAdd a trust rule next: vaultic workload-identity rules add <provider> <name> --claim ...");
}

export async function workloadDeleteCommand(provider: string) {
  const cfg = requireProjectConfig();
  const api = new ApiClient();
  const id = await resolveProviderId(api, cfg.workspace, provider);
  await api.delete(`${providersUrl(cfg.workspace)}/${id}`);
  console.log(`Deleted workload identity provider ${provider}`);
}

export async function workloadRulesListCommand(provider: string, opts: { json?: boolean } = {}) {
  const cfg = requireProjectConfig();
  const api = new ApiClient();
  const id = await resolveProviderId(api, cfg.workspace, provider);
  const rules = await api.get<WorkloadTrustRule[]>(`${providersUrl(cfg.workspace)}/${id}/rules`);

  if (opts.json) {
    console.log(JSON.stringify(rules, null, 2));
    return;
  }
  if (rules.length === 0) {
    console.log("No trust rules on this provider — it can't authenticate anything yet.");
    return;
  }
  // Listed in evaluation order, which is also the order the server matches in: first match wins.
  rules.forEach((rule, index) => {
    console.log(`${index + 1}. ${rule.name}  ${rule.access}  ttl=${rule.ttlSeconds}s`);
    for (const predicate of rule.claims) {
      console.log(`     ${formatPredicate(predicate)}`);
    }
    if (rule.lastUsedAt) console.log(`     last matched: ${rule.lastUsedAt}`);
  });
}

export async function workloadRulesAddCommand(
  provider: string,
  name: string,
  opts: { claim?: string[]; env?: string; path?: string; readOnly?: boolean; ttl?: string; project?: string }
) {
  if (opts.path !== undefined && !opts.env) throw new Error('--path needs --env: folders belong to an environment.');
  const cfg = requireProjectConfig();
  const api = new ApiClient();
  const id = await resolveProviderId(api, cfg.workspace, provider);

  const claims = (opts.claim ?? []).map(parseClaimFlag);
  if (claims.length === 0) {
    throw new Error(
      'At least one --claim is required. A rule with no predicates would match every token the ' +
        'issuer ever signs.\nFormat: --claim "repository=acme/backend-api" --claim "ref~=refs/heads/*"'
    );
  }

  const rule = await api.post<WorkloadTrustRule>(`${providersUrl(cfg.workspace)}/${id}/rules`, {
    name,
    claims,
    projectSlug: opts.project ?? cfg.project,
    environmentSlug: opts.env,
    folderPath: opts.path === undefined ? undefined : parseFolder(opts.path),
    access: opts.readOnly ? "read" : "write",
    ttlSeconds: opts.ttl ? parseTtlSeconds(opts.ttl) : undefined,
  });

  console.log(`Created trust rule "${rule.name}" (${rule.access}, ttl ${rule.ttlSeconds}s)`);
  for (const predicate of rule.claims) console.log(`  ${formatPredicate(predicate)}`);
}

export async function workloadRulesRemoveCommand(provider: string, ruleName: string) {
  const cfg = requireProjectConfig();
  const api = new ApiClient();
  const id = await resolveProviderId(api, cfg.workspace, provider);
  const rules = await api.get<WorkloadTrustRule[]>(`${providersUrl(cfg.workspace)}/${id}/rules`);
  const rule = rules.find((r) => r.name === ruleName || r.id === ruleName);
  if (!rule) throw new Error(`No trust rule "${ruleName}" on provider ${provider}`);

  await api.delete(`${providersUrl(cfg.workspace)}/${id}/rules/${rule.id}`);
  console.log(`Deleted trust rule "${rule.name}"`);
}

// ---------- helpers ----------

function scopeSuffix(rule: { projectSlug: string | null; environmentSlug: string | null; folderPath?: string | null }): string {
  if (rule.environmentSlug) return `, ${rule.projectSlug}/${rule.environmentSlug}${rule.folderPath ?? ""}`;
  if (rule.projectSlug) return `, project ${rule.projectSlug}`;
  return ", whole workspace";
}

/** Accepts either the provider's slug or its id, so output from `list` can be pasted back in
 *  without the user having to know which column is which. */
async function resolveProviderId(api: ApiClient, workspace: string, ref: string): Promise<string> {
  const providers = await api.get<WorkloadProvider[]>(providersUrl(workspace));
  const match = providers.find((p) => p.slug === ref || p.id === ref || p.name === ref);
  if (!match) throw new Error(`No workload identity provider "${ref}" in workspace ${workspace}`);
  return match.id;
}

function parseKind(raw: string | undefined): WorkloadProviderKind {
  const parsed = WorkloadProviderKindSchema.safeParse((raw ?? "github_actions").replace(/-/g, "_"));
  if (!parsed.success) {
    const kinds = Object.keys(WORKLOAD_PROVIDER_PRESETS).join(", ");
    throw new Error(`Unknown provider kind "${raw}". One of: ${kinds}`);
  }
  return parsed.data;
}

/**
 * `--claim` syntax, chosen so the three operators are distinguishable at a glance in a shell:
 *
 *   repository=acme/backend-api      eq
 *   ref~=refs/heads/*                glob
 *   ref@=refs/heads/main,refs/heads/release   in
 */
function parseClaimFlag(raw: string): WorkloadClaimPredicate {
  const glob = raw.match(/^([^=~@]+)~=(.+)$/);
  if (glob) return { claim: glob[1], op: "glob", value: glob[2] };

  const oneOf = raw.match(/^([^=~@]+)@=(.+)$/);
  if (oneOf) {
    return { claim: oneOf[1], op: "in", value: oneOf[2].split(",").map((v) => v.trim()).filter(Boolean) };
  }

  const eq = raw.match(/^([^=~@]+)=(.+)$/);
  if (eq) return { claim: eq[1], op: "eq", value: eq[2] };

  throw new Error(
    `Could not parse --claim "${raw}".\n` +
      '  exact:  --claim "repository=acme/backend-api"\n' +
      '  glob:   --claim "ref~=refs/heads/*"\n' +
      '  one of: --claim "ref@=refs/heads/main,refs/heads/release"'
  );
}

function formatPredicate(predicate: WorkloadClaimPredicate): string {
  switch (predicate.op) {
    case "eq":
      return `${predicate.claim} == ${predicate.value}`;
    case "glob":
      return `${predicate.claim} matches ${predicate.value}`;
    case "in":
      return `${predicate.claim} in [${predicate.value.join(", ")}]`;
  }
}

/** `--ttl` accepts a bare number of seconds or a `15m`/`1h` duration. */
function parseTtlSeconds(raw: string): number {
  const match = raw.match(/^(\d+)([smh]?)$/);
  if (!match) throw new Error(`Could not parse --ttl "${raw}". Use seconds ("900") or a duration ("15m", "1h").`);
  const value = Number(match[1]);
  return value * ({ "": 1, s: 1, m: 60, h: 3600 }[match[2]] ?? 1);
}

function readSuppliedToken(source: string): string {
  const raw = source === "-" ? readFileSync(0, "utf8") : readFileSync(source, "utf8");
  const token = raw.trim();
  if (!token) throw new Error("The supplied token is empty.");
  return token;
}

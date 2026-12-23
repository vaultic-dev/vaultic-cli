import fs from "node:fs";
import yaml from "js-yaml";
import prompts from "prompts";
import type { Policy, PolicyRule, PolicyEffect } from "../shared/index.js";
import { ApiClient } from "../lib/api.js";
import { requireProjectConfig } from "../lib/project-config.js";
import { workspaceBase } from "../lib/context.js";

/** `vaultic policy ...` — see docs/features/Implemented/policy-as-code.md. Workspace-scoped
 *  (not project-scoped), same posture as `vaultic access-review`/`vaultic tokens`: still run from
 *  inside a `.vaultic.yaml` directory so the workspace is implicit, but the API calls never touch
 *  `cfg.project` (except as a default for `--project`/`--environment` on `test`/`apply`). */

function base(cfg: { workspace: string }): string {
  return `${workspaceBase(cfg.workspace)}/policies`;
}

function scopeLabel(p: Pick<Policy, "projectId" | "environmentId">): string {
  return p.environmentId ? "environment" : p.projectId ? "project" : "workspace";
}

export async function policyListCommand() {
  const cfg = requireProjectConfig();
  const api = new ApiClient();
  const policies = await api.get<Policy[]>(base(cfg));
  if (policies.length === 0) {
    console.log("No policies.");
    return;
  }
  for (const p of policies) {
    console.log(
      `${p.id}  ${p.name}  [${p.effect}]  ${scopeLabel(p)}  ${p.enabled ? "enabled" : "disabled"}  ${p.violationCount ?? 0} violation(s)`
    );
  }
}

export async function policyShowCommand(idOrName: string) {
  const cfg = requireProjectConfig();
  const api = new ApiClient();
  const policies = await api.get<Policy[]>(base(cfg));
  const policy = policies.find((p) => p.id === idOrName || p.name === idOrName);
  if (!policy) {
    console.error(`Policy "${idOrName}" not found.`);
    process.exit(1);
  }
  console.log(
    yaml.dump({
      name: policy.name,
      description: policy.description ?? undefined,
      effect: policy.effect,
      enabled: policy.enabled,
      scope: scopeLabel(policy),
      rules: policy.rules,
    })
  );
}

interface DryRunViolation {
  projectSlug: string;
  environmentSlug: string;
  secretKey: string;
  ruleType: string;
  message: string;
  policyName?: string;
}

function printViolations(violations: DryRunViolation[]) {
  if (violations.length === 0) {
    console.log("No violations.");
    return;
  }
  for (const v of violations) {
    console.log(`${v.projectSlug}/${v.environmentSlug}  ${v.secretKey}  [${v.ruleType}]${v.policyName ? ` (${v.policyName})` : ""}  ${v.message}`);
  }
  console.log(`${violations.length} violation(s).`);
}

export interface PolicyTestOptions {
  policy?: string;
  project?: string;
  environment?: string;
  path?: string;
}

/** With `--policy <file>`, dry-runs that not-yet-created policy against the current workspace
 *  (`POST .../policies/evaluate`). With no `--policy`, reports every violation of every
 *  already-enabled policy (`POST .../policies/test`) — the "known baseline" a team adopting
 *  Policy-as-Code for the first time needs before turning anything to BLOCK. */
export async function policyTestCommand(opts: PolicyTestOptions) {
  const cfg = requireProjectConfig();
  const api = new ApiClient();

  if (opts.policy) {
    const doc = yaml.load(fs.readFileSync(opts.policy, "utf8")) as {
      projectSlug?: string;
      environmentSlug?: string;
      folderPath?: string;
      effect?: PolicyEffect;
      rules: PolicyRule[];
    };
    const result = await api.post<{ violations: DryRunViolation[] }>(`${base(cfg)}/evaluate`, {
      projectSlug: opts.project ?? doc.projectSlug,
      environmentSlug: opts.environment ?? doc.environmentSlug,
      folderPath: opts.path ?? doc.folderPath,
      effect: doc.effect ?? "block",
      rules: doc.rules,
    });
    printViolations(result.violations);
    return;
  }

  const result = await api.post<{ violations: DryRunViolation[] }>(`${base(cfg)}/test`);
  printViolations(result.violations);
}

interface PolicyFileEntry {
  name: string;
  description?: string;
  projectSlug?: string;
  environmentSlug?: string;
  folderPath?: string;
  effect?: PolicyEffect;
  enabled?: boolean;
  rules: PolicyRule[];
}

export interface PolicyApplyOptions {
  yes?: boolean;
}

/** `vaultic policy apply ./policies.yaml` — reconciles a declarative policy set the same
 *  plan/confirm/apply shape as `vaultic push`: diff by name against what already exists, print
 *  the plan, confirm (unless `--yes`), then create/update. Never deletes a policy left off the
 *  file — same "additive, explicit removal only" posture as every other `apply` in this CLI, so a
 *  typo'd or truncated file can't silently wipe out guardrails. */
export async function policyApplyCommand(file: string, opts: PolicyApplyOptions) {
  const cfg = requireProjectConfig();
  const api = new ApiClient();

  const doc = yaml.load(fs.readFileSync(file, "utf8")) as { policies?: PolicyFileEntry[] };
  if (!doc?.policies || !Array.isArray(doc.policies)) {
    console.error(`${file} must have a top-level "policies:" list.`);
    process.exit(1);
  }

  const existing = await api.get<Policy[]>(base(cfg));
  const byName = new Map(existing.map((p) => [p.name, p]));

  const toCreate = doc.policies.filter((p) => !byName.has(p.name));
  const toUpdate = doc.policies.filter((p) => byName.has(p.name));

  if (toCreate.length === 0 && toUpdate.length === 0) {
    console.log("Nothing to do.");
    return;
  }

  console.log(`Plan: ${toCreate.length} to create, ${toUpdate.length} to update.`);
  for (const p of toCreate) console.log(`  + ${p.name}`);
  for (const p of toUpdate) console.log(`  ~ ${p.name}`);

  if (!opts.yes) {
    const { proceed } = await prompts({
      type: "confirm",
      name: "proceed",
      message: `Apply ${doc.policies.length} polic${doc.policies.length === 1 ? "y" : "ies"}?`,
      initial: false,
    });
    if (!proceed) {
      console.log("Aborted.");
      return;
    }
  }

  for (const p of toCreate) {
    await api.post(base(cfg), {
      name: p.name,
      description: p.description,
      projectSlug: p.projectSlug,
      environmentSlug: p.environmentSlug,
      folderPath: p.folderPath,
      effect: p.effect ?? "block",
      enabled: p.enabled ?? true,
      rules: p.rules,
    });
  }
  for (const p of toUpdate) {
    const target = byName.get(p.name)!;
    await api.patch(`${base(cfg)}/${target.id}`, {
      description: p.description ?? null,
      effect: p.effect ?? "block",
      enabled: p.enabled ?? true,
      rules: p.rules,
    });
  }

  console.log(`Applied ${doc.policies.length} polic${doc.policies.length === 1 ? "y" : "ies"}.`);
}

export async function policyDeleteCommand(idOrName: string) {
  const cfg = requireProjectConfig();
  const api = new ApiClient();
  const policies = await api.get<Policy[]>(base(cfg));
  const policy = policies.find((p) => p.id === idOrName || p.name === idOrName);
  if (!policy) {
    console.error(`Policy "${idOrName}" not found.`);
    process.exit(1);
  }
  await api.delete(`${base(cfg)}/${policy.id}`);
  console.log(`Deleted policy "${policy.name}".`);
}

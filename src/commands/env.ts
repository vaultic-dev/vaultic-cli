import prompts from "prompts";
import { SlugSchema, slugify, type Environment, type EnvironmentDiff, type PromoteEnvironmentResult } from "../shared/index.js";
import { ApiClient } from "../lib/api.js";
import { requireProjectConfig } from "../lib/project-config.js";
import { projectBase } from "../lib/context.js";

export async function envListCommand() {
  const cfg = requireProjectConfig();
  const api = new ApiClient();
  const envs = await api.get<Environment[]>(`${projectBase(cfg)}/environments`);
  for (const e of envs) {
    const marker = e.slug === cfg.default_environment ? "*" : " ";
    const tags: string[] = [];
    if (e.parentSlug) tags.push(`inherits ${e.parentSlug}`);
    if (e.lockedAt) tags.push("locked");
    if (e.isEphemeral) tags.push(`ephemeral, expires ${e.expiresAt ?? "?"}`);
    console.log(`${marker} ${e.slug}${tags.length ? `  (${tags.join(", ")})` : ""}`);
  }
}

export async function envCreateCommand(
  arg: string,
  opts: { inherits?: string; ephemeral?: boolean; ttlDays?: string; expiresAt?: string } = {}
) {
  const cfg = requireProjectConfig();
  const api = new ApiClient();

  // The positional arg doubles as both slug and display name — if it isn't already a valid
  // slug (e.g. "dev_ghazi" or "Dev Ghazi 🚀"), derive one and either confirm it interactively
  // or fail with the suggestion so scripts/CI get a clear, actionable error instead of a bare
  // 400 from the server.
  let slug = arg;
  if (!SlugSchema.safeParse(arg).success) {
    const suggestion = slugify(arg);
    if (!suggestion) {
      throw new Error(`"${arg}" isn't a valid slug and doesn't contain any letters or digits to derive one from.`);
    }
    if (process.stdout.isTTY) {
      const { useSuggestion } = await prompts({
        type: "confirm",
        name: "useSuggestion",
        message: `"${arg}" isn't a valid slug — use "${suggestion}"?`,
        initial: true,
      });
      if (!useSuggestion) {
        console.log("Aborted.");
        return;
      }
      slug = suggestion;
    } else {
      throw new Error(`"${arg}" isn't a valid slug — use "${suggestion}" instead.`);
    }
  }

  await api.post(`${projectBase(cfg)}/environments`, {
    slug,
    name: arg,
    inherits: opts.inherits,
    ephemeral: opts.ephemeral,
    ttlDays: opts.ttlDays ? Number(opts.ttlDays) : undefined,
    expiresAt: opts.expiresAt,
  });
  const tags: string[] = [];
  if (opts.inherits) tags.push(`inherits from "${opts.inherits}"`);
  if (opts.ephemeral) tags.push(`ephemeral, ttl ${opts.ttlDays ?? "?"}d`);
  console.log(`Created environment "${slug}"${tags.length ? ` (${tags.join(", ")})` : ""}`);
}

export async function envDuplicateCommand(
  source: string,
  target: string,
  opts: { keysOnly?: boolean; link?: boolean }
) {
  const cfg = requireProjectConfig();
  const api = new ApiClient();
  const mode = opts.link ? "link" : opts.keysOnly ? "keys-only" : "values";
  await api.post(`${projectBase(cfg)}/environments/${source}/duplicate`, {
    targetSlug: target,
    mode,
  });
  console.log(`Duplicated "${source}" -> "${target}" (${mode})`);
}

export async function envDiffCommand(from: string, to: string, opts: { reveal?: boolean }) {
  const cfg = requireProjectConfig();
  const api = new ApiClient();
  const diff = await api.get<EnvironmentDiff>(
    `${projectBase(cfg)}/diff?from=${from}&to=${to}${opts.reveal ? "&reveal=true" : ""}`
  );
  console.log(`Diff ${from} -> ${to}`);
  console.log(`  added:     ${diff.added.join(", ") || "(none)"}`);
  console.log(`  removed:   ${diff.removed.join(", ") || "(none)"}`);
  console.log(`  changed:   ${diff.changed.join(", ") || "(none)"}`);
  console.log(`  unchanged: ${diff.unchanged.join(", ") || "(none)"}`);
}

export async function envPromoteCommand(from: string, to: string, opts: { yes?: boolean }) {
  const cfg = requireProjectConfig();
  const api = new ApiClient();
  const base = projectBase(cfg);
  const diff = await api.get<EnvironmentDiff>(`${base}/diff?from=${from}&to=${to}`);

  const toCreate = diff.removed; // present in `from`, missing in `to`
  const toUpdate = diff.changed;
  if (toCreate.length === 0 && toUpdate.length === 0) {
    console.log(`"${to}" is already up to date with "${from}" — nothing to promote.`);
    return;
  }

  console.log(`Promoting ${from} -> ${to}:`);
  console.log(`  create: ${toCreate.join(", ") || "(none)"}`);
  console.log(`  update: ${toUpdate.join(", ") || "(none)"}`);
  console.log(`(values masked; ${diff.added.length} key(s) only in "${to}" are left untouched)`);

  if (!opts.yes) {
    const { proceed } = await prompts({
      type: "confirm",
      name: "proceed",
      message: `Apply these ${toCreate.length + toUpdate.length} change(s) to "${to}"?`,
      initial: false,
    });
    if (!proceed) {
      console.log("Aborted.");
      return;
    }
  }

  const result = await api.post<PromoteEnvironmentResult>(`${base}/environments/${from}/promote`, { to });
  console.log(`Promoted ${result.promoted.length} key(s) to "${to}".`);
}

export async function envRmCommand(slug: string, opts: { yes?: boolean } = {}) {
  const cfg = requireProjectConfig();
  const api = new ApiClient();

  if (!opts.yes) {
    const { proceed } = await prompts({
      type: "confirm",
      name: "proceed",
      message: `Delete environment "${slug}"? A base environment can't be deleted; a sandbox with children can't either.`,
      initial: false,
    });
    if (!proceed) {
      console.log("Aborted.");
      return;
    }
  }

  await api.delete(`${projectBase(cfg)}/environments/${slug}`);
  console.log(`Deleted environment "${slug}".`);
}

export async function envLockCommand(slug: string) {
  const cfg = requireProjectConfig();
  const api = new ApiClient();
  await api.post(`${projectBase(cfg)}/environments/${slug}/lock`);
  console.log(`Locked "${slug}" — direct writes now require approval (see \`vaultic env proposals ${slug}\`).`);
}

export async function envUnlockCommand(slug: string) {
  const cfg = requireProjectConfig();
  const api = new ApiClient();
  await api.post(`${projectBase(cfg)}/environments/${slug}/unlock`);
  console.log(`Unlocked "${slug}" — direct writes are allowed again.`);
}

interface ChangeProposalSummary {
  id: string;
  key: string;
  type: string;
  status: string;
  createdAt: string;
}

export async function envProposalsCommand(slug: string, opts: { status?: string } = {}) {
  const cfg = requireProjectConfig();
  const api = new ApiClient();
  const status = opts.status ?? "pending";
  const proposals = await api.get<ChangeProposalSummary[]>(
    `${projectBase(cfg)}/environments/${slug}/proposals?status=${status}`
  );
  if (proposals.length === 0) {
    console.log(`No ${status} proposals for "${slug}".`);
    return;
  }
  for (const p of proposals) {
    console.log(`${p.id}  ${p.type.padEnd(6)} ${p.key.padEnd(30)} ${p.status}  ${p.createdAt}`);
  }
}

export async function envApproveCommand(slug: string, proposalId: string) {
  const cfg = requireProjectConfig();
  const api = new ApiClient();
  await api.post(
    `${projectBase(cfg)}/environments/${slug}/proposals/${proposalId}/approve`
  );
  console.log(`Approved proposal ${proposalId} — change applied to "${slug}".`);
}

export async function envRejectCommand(slug: string, proposalId: string) {
  const cfg = requireProjectConfig();
  const api = new ApiClient();
  await api.post(
    `${projectBase(cfg)}/environments/${slug}/proposals/${proposalId}/reject`
  );
  console.log(`Rejected proposal ${proposalId}.`);
}

import prompts from "prompts";
import {
  SlugSchema,
  slugify,
  parseDurationMs,
  type Environment,
  type EnvironmentDiff,
  type EnvironmentHistoryResponse,
  type EnvironmentSnapshot,
  type PromoteEnvironmentResult,
  type RestoreEnvironmentResult,
  type RestorePlanItem,
  type RestorePreview,
} from "../shared/index.js";
import { ApiClient } from "../lib/api.js";
import { requireProjectConfig } from "../lib/project-config.js";
import { parseFolder, projectBase, query } from "../lib/context.js";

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

/** Without --path a diff or promote covers every folder, whatever `path:` .vaultic.yaml sets. */
function diffQuery(from: string, to: string, opts: { path?: string; reveal?: boolean }): string {
  const base = query({ from, to, reveal: opts.reveal });
  // Not left to query(), which drops "/": here the root folder and no folder are different requests.
  return opts.path === undefined ? base : `${base}&path=${encodeURIComponent(parseFolder(opts.path))}`;
}

export async function envDiffCommand(from: string, to: string, opts: { reveal?: boolean; path?: string }) {
  const cfg = requireProjectConfig();
  const api = new ApiClient();
  const diff = await api.get<EnvironmentDiff>(
    `${projectBase(cfg)}/diff${diffQuery(from, to, opts)}`
  );
  console.log(`Diff ${from} -> ${to}${opts.path ? ` (${opts.path})` : ""}`);
  console.log(`  added:     ${diff.added.join(", ") || "(none)"}`);
  console.log(`  removed:   ${diff.removed.join(", ") || "(none)"}`);
  console.log(`  changed:   ${diff.changed.join(", ") || "(none)"}`);
  console.log(`  unchanged: ${diff.unchanged.join(", ") || "(none)"}`);
}

export async function envPromoteCommand(from: string, to: string, opts: { yes?: boolean; path?: string }) {
  const cfg = requireProjectConfig();
  const api = new ApiClient();
  const base = projectBase(cfg);
  const diff = await api.get<EnvironmentDiff>(`${base}/diff${diffQuery(from, to, { path: opts.path })}`);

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

  const result = await api.post<PromoteEnvironmentResult>(`${base}/environments/${from}/promote`, {
    to,
    path: opts.path === undefined ? undefined : parseFolder(opts.path),
  });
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

// ---------- history, snapshots & point-in-time restore (docs/feature/06-environment-snapshots.md) ----------

/** "24h" / "7d" -> ISO time that long ago; an ISO timestamp passes through. */
export function sinceToIso(since: string, now = new Date()): string {
  if (/^\d{4}-\d{2}-\d{2}/.test(since)) {
    const d = new Date(since);
    if (Number.isNaN(d.getTime())) throw new Error(`Invalid time: "${since}"`);
    return d.toISOString();
  }
  return new Date(now.getTime() - parseDurationMs(since)).toISOString();
}

/** Accepts an ISO timestamp ("2026-12-01T14:02Z") or a relative "2h" (that long ago). */
export function atToIso(at: string, now = new Date()): string {
  return sinceToIso(at, now);
}

function targetQuery(opts: { at?: string; snapshot?: string }): URLSearchParams {
  if ((opts.at ? 1 : 0) + (opts.snapshot ? 1 : 0) !== 1) {
    throw new Error("Give exactly one of --at <time> or --snapshot <id>.");
  }
  const q = new URLSearchParams();
  if (opts.at) q.set("at", atToIso(opts.at));
  if (opts.snapshot) q.set("snapshot", opts.snapshot);
  return q;
}

export async function envHistoryCommand(slug: string, opts: { since?: string; limit?: string; recursive?: boolean } = {}) {
  const cfg = requireProjectConfig();
  const api = new ApiClient();
  const q = new URLSearchParams();
  if (opts.since) q.set("from", sinceToIso(opts.since));
  if (opts.limit) q.set("limit", opts.limit);
  if (opts.recursive) q.set("recursive", "true");
  const res = await api.get<EnvironmentHistoryResponse>(`${projectBase(cfg)}/environments/${slug}/history?${q}`);
  if (res.windowStart) console.log(`(your plan shows changes since ${res.windowStart})`);
  if (res.approximateBefore) console.log(`(before ${res.approximateBefore}, deletes/renames/metadata were not recorded)`);
  if (res.entries.length === 0) {
    console.log(`No changes in "${slug}" for this period.`);
    return;
  }
  for (const e of res.entries) {
    const what = e.changeType === "metadata" && e.fields?.length ? `metadata (${e.fields.join(", ")})` : e.changeType;
    const version = e.version !== null ? `v${e.version}` : "";
    const key = opts.recursive ? `${e.environmentSlug}/${e.key}` : e.key;
    console.log(`${e.at}  ${key.padEnd(32)} ${what.padEnd(12)} ${version.padEnd(5)} ${e.actorLabel ?? "token/system"}`);
  }
  if (res.nextBefore) console.log(`… more: older than ${res.nextBefore} (use --limit)`);
}

export async function envSnapshotCreateCommand(slug: string, opts: { name?: string; includeChildren?: boolean } = {}) {
  const cfg = requireProjectConfig();
  const api = new ApiClient();
  const snap = await api.post<EnvironmentSnapshot>(`${projectBase(cfg)}/environments/${slug}/snapshots`, {
    name: opts.name,
    includeChildren: opts.includeChildren,
  });
  console.log(`Snapshot ${snap.id}${snap.name ? ` "${snap.name}"` : ""}: ${snap.itemCount} key(s) in ${snap.includedEnvironments.join(", ")}`);
}

export async function envSnapshotListCommand(slug: string) {
  const cfg = requireProjectConfig();
  const api = new ApiClient();
  const snaps = await api.get<EnvironmentSnapshot[]>(`${projectBase(cfg)}/environments/${slug}/snapshots`);
  if (snaps.length === 0) {
    console.log(`No snapshots for "${slug}".`);
    return;
  }
  for (const s of snaps) {
    const label = s.name ? `"${s.name}"` : `(${s.reason})`;
    const extra = s.includedEnvironments.length > 1 ? `  +${s.includedEnvironments.length - 1} sandbox(es)` : "";
    console.log(`${s.id}  ${s.takenAt}  ${label.padEnd(28)} ${String(s.itemCount).padStart(4)} key(s)${extra}`);
  }
}

export async function envSnapshotRmCommand(slug: string, id: string) {
  const cfg = requireProjectConfig();
  const api = new ApiClient();
  await api.delete(`${projectBase(cfg)}/environments/${slug}/snapshots/${id}`);
  console.log(`Deleted snapshot ${id}.`);
}

/** Prints a restore preview; returns how many changes a restore would make. */
export function printRestorePreview(p: RestorePreview): number {
  const multi = p.environments.length > 1;
  const name = (i: RestorePlanItem) => (multi ? `${i.environmentSlug}/${i.key}` : i.key);
  const line = (label: string, items: RestorePlanItem[], fmt: (i: RestorePlanItem) => string = name) =>
    console.log(`  ${label.padEnd(15)}${items.length ? items.map(fmt).join(", ") : "(none)"}`);
  console.log(`Target: ${p.target.at}${p.target.snapshotId ? ` (snapshot ${p.target.snapshotName ?? p.target.snapshotId})` : ""}${multi ? `  [${p.environments.join(", ")}]` : ""}`);
  line("changed:", p.changed, (i) => `${name(i)}${i.preRotation ? " [pre-rotation]" : ""}${i.metadataChanged.length ? ` (${i.metadataChanged.join("/")})` : ""}`);
  line("deleted since:", p.removed);
  line("renamed since:", p.renamed, (i) => `${i.currentKey} -> ${name(i)}`);
  line(p.removeAddedKeys ? "added (trash):" : "added (kept):", p.added);
  if (p.conflicts.length) line("conflicts:", p.conflicts, (i) => `${name(i)} (${i.reason})`);
  if (p.unrecoverable.length) line("unrecoverable:", p.unrecoverable);
  console.log(`  ${"unchanged:".padEnd(15)}${p.unchanged.length} key(s)`);
  for (const w of p.warnings) console.log(`! ${w}`);
  return p.changed.length + p.removed.length + p.renamed.length + (p.removeAddedKeys ? p.added.length : 0);
}

export async function envDiffAtCommand(slug: string, opts: { at?: string; snapshot?: string; recursive?: boolean }) {
  const cfg = requireProjectConfig();
  const api = new ApiClient();
  const q = targetQuery(opts);
  if (opts.recursive) q.set("recursive", "true");
  const preview = await api.get<RestorePreview>(`${projectBase(cfg)}/environments/${slug}/restore-preview?${q}`);
  console.log(`Diff "${slug}" now vs then (values masked):`);
  printRestorePreview(preview);
}

export async function envRestoreCommand(
  slug: string,
  opts: {
    at?: string;
    snapshot?: string;
    keys?: string;
    removeAdded?: boolean;
    recursive?: boolean;
    allowPreRotation?: boolean;
    dryRun?: boolean;
    yes?: boolean;
  }
) {
  const cfg = requireProjectConfig();
  const api = new ApiClient();
  const base = `${projectBase(cfg)}/environments/${slug}`;
  const q = targetQuery(opts);
  const keys = opts.keys ? opts.keys.split(",").map((k) => k.trim()).filter(Boolean) : undefined;
  if (keys?.length) q.set("keys", keys.join(","));
  if (opts.removeAdded) q.set("removeAddedKeys", "true");
  if (opts.recursive) q.set("recursive", "true");

  const preview = await api.get<RestorePreview>(`${base}/restore-preview?${q}`);
  const changes = printRestorePreview(preview);
  if (opts.dryRun) return;
  if (changes === 0) {
    console.log(`"${slug}" already matches this point — nothing to restore.`);
    return;
  }
  const preRotation = [...preview.changed, ...preview.removed, ...preview.renamed].filter((i) => i.preRotation);
  if (preRotation.length > 0 && !opts.allowPreRotation) {
    throw new Error(
      `${preRotation.map((i) => i.key).join(", ")} would get back a value a later rotation replaced. ` +
        `Re-run with --allow-pre-rotation, or leave them out with --keys.`
    );
  }
  if (!opts.yes) {
    const { proceed } = await prompts({
      type: "confirm",
      name: "proceed",
      message: `Restore ${changes} change(s) in "${slug}"? (a pre-restore snapshot is taken first)`,
      initial: false,
    });
    if (!proceed) {
      console.log("Aborted.");
      return;
    }
  }
  const result = await api.post<RestoreEnvironmentResult>(`${base}/restore`, {
    ...(q.get("at") ? { at: q.get("at") } : { snapshotId: opts.snapshot }),
    keys,
    removeAddedKeys: Boolean(opts.removeAdded),
    recursive: Boolean(opts.recursive),
    allowPreRotation: Boolean(opts.allowPreRotation),
  });
  if (result.status === "pending-approval") {
    console.log(`"${slug}" is locked — change request ${result.proposalId} raised (see \`vaultic env proposals ${slug}\`).`);
    return;
  }
  console.log(`Restored ${result.restoredKeys.length} key(s), removed ${result.removedKeys.length}.`);
  for (const s of result.skipped) console.log(`  skipped ${s.environmentSlug}/${s.key}: ${s.reason}`);
  for (const w of result.warnings) console.log(`! ${w}`);
  console.log(`Undo: vaultic env restore ${slug} --snapshot ${result.preRestoreSnapshotId} --remove-added`);
}

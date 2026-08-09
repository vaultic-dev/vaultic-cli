import type { AccessReviewCampaign, AccessReviewItem } from "../shared/index.js";
import { ApiClient } from "../lib/api.js";
import { requireProjectConfig } from "../lib/project-config.js";
import { workspaceBase } from "../lib/context.js";

/**
 * `vaultic access-review ...` — see docs/features/access-review-campaigns.md. Workspace-scoped
 * (not project-scoped), same posture as `vaultic tokens`/`vaultic workload-identity`: still run
 * from inside a `.vaultic.yaml` directory so the workspace is implicit, but the API calls never
 * touch `cfg.project`.
 */

function base(cfg: { workspace: string }): string {
  return `${workspaceBase(cfg.workspace)}/access-reviews`;
}

export async function accessReviewListCommand() {
  const cfg = requireProjectConfig();
  const api = new ApiClient();
  const campaigns = await api.get<AccessReviewCampaign[]>(base(cfg));
  if (campaigns.length === 0) {
    console.log("No access review campaigns.");
    return;
  }
  for (const c of campaigns) {
    const counts = c.itemCounts;
    console.log(
      `${c.id}  ${c.name}  ${c.status}  ${counts.total - counts.pending}/${counts.total} reviewed` +
        (c.dueAt ? `  due ${c.dueAt.slice(0, 10)}` : "")
    );
  }
}

export async function accessReviewCreateCommand(
  opts: { name?: string; project?: string[]; due?: string; recurrence?: "quarterly" | "annually" }
) {
  const cfg = requireProjectConfig();
  const api = new ApiClient();
  if (!opts.name) throw new Error('--name is required, e.g. --name "Q3 2026"');
  const campaign = await api.post<AccessReviewCampaign>(base(cfg), {
    name: opts.name,
    projectSlugs: opts.project ?? [],
    dueAt: opts.due ? new Date(opts.due).toISOString() : undefined,
    recurrence: opts.recurrence,
  });
  console.log(`Created campaign ${campaign.id} "${campaign.name}" (${campaign.itemCounts.total} item(s), DRAFT).`);
  console.log(`Run \`vaultic access-review start ${campaign.id}\` to notify reviewers.`);
}

export async function accessReviewStartCommand(campaignId: string) {
  const cfg = requireProjectConfig();
  const api = new ApiClient();
  const campaign = await api.post<AccessReviewCampaign>(`${base(cfg)}/${campaignId}/start`);
  console.log(`Started campaign "${campaign.name}" — ${campaign.itemCounts.total} item(s) assigned.`);
}

export async function accessReviewCompleteCommand(campaignId: string) {
  const cfg = requireProjectConfig();
  const api = new ApiClient();
  const campaign = await api.post<AccessReviewCampaign>(`${base(cfg)}/${campaignId}/complete`);
  console.log(
    `Force-completed campaign "${campaign.name}" (${campaign.itemCounts.pending} item(s) left PENDING).`
  );
}

export async function accessReviewItemsCommand(campaignId: string, opts: { mine?: boolean }) {
  const cfg = requireProjectConfig();
  const api = new ApiClient();
  const query = opts.mine ? "?mine=true" : "";
  const items = await api.get<AccessReviewItem[]>(`${base(cfg)}/${campaignId}/items${query}`);
  if (items.length === 0) {
    console.log("No items.");
    return;
  }
  for (const item of items) {
    const snap = item.snapshot as Record<string, unknown>;
    const label = describeSnapshot(item.subjectType, snap);
    const status =
      item.decision === "PENDING"
        ? "pending"
        : `${item.decision.toLowerCase()}${item.executeError ? ` (execute failed: ${item.executeError})` : ""}`;
    console.log(`${item.id}  [${item.subjectType}]  ${label}  ${status}`);
  }
}

function describeSnapshot(subjectType: string, snap: Record<string, unknown>): string {
  if (subjectType === "MEMBER") return `${snap.email} (${snap.role}) — last login ${snap.lastLoginAt ?? "never recorded"}`;
  if (subjectType === "ACCESS_GRANT") {
    return `${snap.memberEmail} → ${snap.projectName}${snap.environmentName ? `/${snap.environmentName}` : ""} (${snap.role})`;
  }
  return `${snap.name} — ${snap.scope}, last used ${snap.lastUsedAt ?? "never"}`;
}

export async function accessReviewCertifyCommand(campaignId: string, itemId: string, opts: { note?: string }) {
  const cfg = requireProjectConfig();
  const api = new ApiClient();
  await api.post(`${base(cfg)}/${campaignId}/items/${itemId}`, { decision: "CERTIFIED", note: opts.note });
  console.log(`Certified item ${itemId}.`);
}

export async function accessReviewRevokeCommand(campaignId: string, itemId: string, opts: { note?: string }) {
  const cfg = requireProjectConfig();
  const api = new ApiClient();
  const item = await api.post<AccessReviewItem>(`${base(cfg)}/${campaignId}/items/${itemId}`, {
    decision: "REVOKED",
    note: opts.note,
  });
  if (item.executeError) {
    console.log(`Decision recorded, but revocation FAILED to execute: ${item.executeError}`);
  } else {
    console.log(`Revoked item ${itemId} — access removed.`);
  }
}

export async function accessReviewExportCommand(campaignId: string, opts: { format?: "csv" | "json" }) {
  const cfg = requireProjectConfig();
  const api = new ApiClient();
  const format = opts.format ?? "csv";
  if (format === "csv") {
    console.log(await api.getRaw(`${base(cfg)}/${campaignId}/export?format=csv`));
  } else {
    const body = await api.get<object>(`${base(cfg)}/${campaignId}/export?format=json`);
    console.log(JSON.stringify(body, null, 2));
  }
}

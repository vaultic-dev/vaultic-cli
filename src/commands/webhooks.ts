import type { Webhook, WebhookCreated, WebhookDelivery, WebhookEvent } from "../shared/index.js";
import { ApiClient } from "../lib/api.js";
import { requireProjectConfig } from "../lib/project-config.js";
import { workspaceBase } from "../lib/context.js";

export async function webhooksCreateCommand(
  url: string,
  opts: { events: string; slack?: boolean }
) {
  const cfg = requireProjectConfig();
  const api = new ApiClient();
  const events = opts.events.split(",").map((e) => e.trim()) as WebhookEvent[];
  const result = await api.post<WebhookCreated>(`${workspaceBase(cfg.workspace)}/webhooks`, {
    url,
    events,
    kind: opts.slack ? "slack" : "generic",
  });
  console.log(`Created webhook ${result.id} (${result.kind})`);
  if (result.secret) {
    console.log(`Signing secret (shown once — save it): ${result.secret}`);
  }
}

export async function webhooksListCommand() {
  const cfg = requireProjectConfig();
  const api = new ApiClient();
  const webhooks = await api.get<Webhook[]>(`${workspaceBase(cfg.workspace)}/webhooks`);
  for (const w of webhooks) {
    console.log(`${w.id}  ${w.kind.padEnd(7)} ${w.url}  [${w.events.join(", ")}]${w.disabledAt ? "  (disabled)" : ""}`);
  }
}

export async function webhooksDeleteCommand(id: string) {
  const cfg = requireProjectConfig();
  const api = new ApiClient();
  await api.delete(`${workspaceBase(cfg.workspace)}/webhooks/${id}`);
  console.log(`Deleted webhook ${id}`);
}

export async function webhooksDeliveriesCommand(id: string) {
  const cfg = requireProjectConfig();
  const api = new ApiClient();
  const deliveries = await api.get<WebhookDelivery[]>(`${workspaceBase(cfg.workspace)}/webhooks/${id}/deliveries`);
  if (deliveries.length === 0) {
    console.log("No deliveries yet.");
    return;
  }
  for (const d of deliveries) {
    console.log(
      `${d.createdAt}  ${d.event.padEnd(24)} ${d.success ? "ok" : "FAILED"}  status=${d.statusCode ?? "-"}  ${d.durationMs}ms${d.error ? `  ${d.error}` : ""}`
    );
  }
}

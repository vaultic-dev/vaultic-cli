import type { Agent, AgentSession, AgentSessionCreated } from "../shared/index.js";
import { parseDurationMs } from "../shared/index.js";
import { ApiClient } from "../lib/api.js";
import { requireProjectConfig } from "../lib/project-config.js";
import { workspaceBase } from "../lib/context.js";

function agentsBase(workspace: string): string {
  return `${workspaceBase(workspace)}/agents`;
}

export async function agentCreateCommand(
  name: string,
  opts: {
    owner: string;
    project?: string;
    env?: string;
    write?: boolean;
    keys?: string[];
    maxSession?: string;
    maxActions?: string;
    requireApproval?: boolean;
    secretless?: boolean;
  }
) {
  const cfg = requireProjectConfig();
  const api = new ApiClient();
  const agent = await api.post<Agent>(agentsBase(cfg.workspace), {
    name,
    ownerEmail: opts.owner,
    projectSlug: opts.project ?? cfg.project,
    environmentSlug: opts.env,
    access: opts.write ? "write" : "read",
    keyPatterns: opts.keys ?? [],
    maxSessionMinutes: opts.maxSession ? Math.round(parseDurationMs(opts.maxSession) / 60_000) : undefined,
    maxSessionActions: opts.maxActions ? Number(opts.maxActions) : undefined,
    ...(opts.secretless ? { revealAllowed: false } : {}),
    ...(opts.requireApproval ? { requireApproval: true } : {}),
  });
  console.log(`Created agent "${agent.name}" (owner: ${agent.ownerEmail}, access: ${agent.access}${agent.revealAllowed ? "" : ", secretless-only"}${agent.requireApproval ? ", requires approval" : ""})`);
}

export async function agentListCommand() {
  const cfg = requireProjectConfig();
  const api = new ApiClient();
  const agents = await api.get<Agent[]>(agentsBase(cfg.workspace));
  for (const a of agents) {
    const scope = a.environmentId ? "env-scoped" : a.projectId ? "project-scoped" : "workspace-wide";
    const status = a.disabledAt ? "disabled" : "active";
    console.log(
      `${a.id}  ${a.name}  owner:${a.ownerEmail}  ${scope}  ${a.access}  sessions:${a.activeSessionCount}  ${status}`
    );
  }
}

export async function agentDisableCommand(name: string) {
  const cfg = requireProjectConfig();
  const api = new ApiClient();
  await api.post<Agent>(`${agentsBase(cfg.workspace)}/${name}/disable`);
  console.log(`Disabled agent "${name}" — its active sessions stop working immediately.`);
}

export async function agentSessionStartCommand(
  agentName: string,
  opts: { purpose?: string; duration?: string; project?: string; env?: string; keys?: string[]; services?: string[]; secretless?: boolean }
) {
  const cfg = requireProjectConfig();
  const api = new ApiClient();
  const hasTaskScope =
    opts.project || opts.env || (opts.keys && opts.keys.length > 0) || opts.services || opts.secretless;
  const session = await api.post<AgentSessionCreated>(`${agentsBase(cfg.workspace)}/${agentName}/sessions`, {
    purpose: opts.purpose,
    durationMinutes: opts.duration ? Math.round(parseDurationMs(opts.duration) / 60_000) : undefined,
    ...(hasTaskScope
      ? {
          taskScope: {
            projectSlug: opts.project,
            environmentSlug: opts.env,
            keyPatterns: opts.keys,
            proxiedServices: opts.services,
            ...(opts.secretless ? { revealAllowed: false } : {}),
          },
        }
      : {}),
  });
  console.log(`Started session ${session.id} for "${agentName}" (expires ${session.expiresAt}):`);
  console.log(session.token);
  console.log("\nStore this now — it will not be shown again. Set VAULTIC_TOKEN to it for manual use.");
}

export async function agentSessionEndCommand(agentName: string, sessionId: string) {
  const cfg = requireProjectConfig();
  const api = new ApiClient();
  await api.delete(`${agentsBase(cfg.workspace)}/${agentName}/sessions/${sessionId}`);
  console.log(`Ended session ${sessionId} for "${agentName}"`);
}

export async function agentSessionsListCommand(agentName: string) {
  const cfg = requireProjectConfig();
  const api = new ApiClient();
  const sessions = await api.get<AgentSession[]>(`${agentsBase(cfg.workspace)}/${agentName}/sessions`);
  for (const s of sessions) {
    console.log(
      `${s.id}  ${s.status}  by:${s.authorisedByEmail}  actions:${s.actionCount}/${s.maxSessionActions}  ` +
        `started:${s.startedAt}  expires:${s.expiresAt}${s.purpose ? `  "${s.purpose}"` : ""}`
    );
  }
}

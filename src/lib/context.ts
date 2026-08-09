import type { ProjectConfig } from "../shared/index.js";

export function workspaceBase(workspace: string): string {
  return `/workspaces/${workspace}`;
}

export function projectBase(cfg: Pick<ProjectConfig, "workspace" | "project">): string {
  return `${workspaceBase(cfg.workspace)}/projects/${cfg.project}`;
}

export function envBase(cfg: ProjectConfig, env: string): string {
  return `${projectBase(cfg)}/environments/${env}`;
}

/** Certificate Manager is workspace-scoped, not nested under a project — see
 *  docs/certificate-manager-plan.md's "Cert scoping" addendum. */
export function certManagerBase(cfg: Pick<ProjectConfig, "workspace">): string {
  return `${workspaceBase(cfg.workspace)}/certificate-manager`;
}

export function appBase(cfg: Pick<ProjectConfig, "workspace">, appSlug: string): string {
  return `${certManagerBase(cfg)}/applications/${appSlug}`;
}

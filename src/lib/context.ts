import {
  ROOT_FOLDER,
  normalizeSecretFolderPath,
  secretName,
  splitSecretName,
  type FlattenMode,
  type ProjectConfig,
} from "../shared/index.js";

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

// ---------- folders inside environments (docs/features/14-folders.md in the server repo) ----------

/** A folder path in its one canonical spelling, or an error naming what's wrong with it. */
export function parseFolder(raw: string): string {
  const result = normalizeSecretFolderPath(raw);
  if ("error" in result) throw new Error(`Invalid folder "${raw}": ${result.error}.`);
  return result.path;
}

/** The flag > `path:` in .vaultic.yaml > the root folder. */
export function resolveFolder(cfg: Pick<ProjectConfig, "path">, flag?: string): string {
  return flag === undefined ? (cfg.path ?? ROOT_FOLDER) : parseFolder(flag);
}

/** Which folders of an environment to export. Omitted fields keep the root-folder default. */
export interface FolderSelection {
  path?: string;
  recursive?: boolean;
  flatten?: FlattenMode;
}

export function folderSelection(
  cfg: Pick<ProjectConfig, "path">,
  opts: { path?: string; recursive?: boolean; flatten?: boolean }
): FolderSelection {
  return {
    path: resolveFolder(cfg, opts.path),
    recursive: opts.recursive,
    flatten: opts.flatten ? "prefix" : undefined,
  };
}

/** "?a=b" from the parameters that are set, or "". The root folder is left out, so a request that
 *  doesn't use folders is the same one older servers know. */
export function query(params: Record<string, string | boolean | undefined>): string {
  const q = new URLSearchParams();
  for (const [name, value] of Object.entries(params)) {
    if (value === undefined || value === false || (name === "path" && value === ROOT_FOLDER)) continue;
    q.set(name, String(value));
  }
  const text = q.toString();
  return text && `?${text}`;
}

export interface SecretRef {
  key: string;
  path: string;
  /** how the server and this CLI print it: "HOST", or "/db/HOST" */
  name: string;
  /** e.g. `url("/reveal", { previous: true })` */
  url(suffix?: string, params?: Record<string, string | boolean | undefined>): string;
}

/** A secret given as KEY plus an optional folder, or as the full "/db/KEY" that lists print. */
export function secretRef(cfg: ProjectConfig, env: string, arg: string, folder?: string): SecretRef {
  let key = arg;
  let path: string;
  if (arg.includes("/")) {
    if (folder !== undefined) throw new Error(`Give either "${arg}" or --path, not both.`);
    const split = splitSecretName(arg);
    key = split.key;
    path = parseFolder(split.path);
  } else path = resolveFolder(cfg, folder);
  if (!key) throw new Error(`"${arg}" is a folder, not a secret.`);
  return {
    key,
    path,
    name: secretName(path, key),
    url: (suffix = "", params = {}) => `${envBase(cfg, env)}/secrets/${key}${suffix}${query({ ...params, path })}`,
  };
}

/** The printable name of a secret in a response; servers without folders send no `folderPath`. */
export function nameOf(secret: { key: string; folderPath?: string }): string {
  return secretName(secret.folderPath ?? ROOT_FOLDER, secret.key);
}

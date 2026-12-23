import prompts from "prompts";
import type { SecretFolder, SecretImport } from "../shared/index.js";
import { ApiClient } from "../lib/api.js";
import { envBase, parseFolder, query, resolveFolder } from "../lib/context.js";
import { requireProjectConfig, resolveEnvironment } from "../lib/project-config.js";

// Folders inside an environment (docs/features/14-folders.md in the server repo). Not to be
// confused with `vaultic projects --folder`, which only groups projects in the dashboard.

function context(envFlag: string | undefined) {
  const cfg = requireProjectConfig();
  const env = resolveEnvironment(envFlag);
  return { cfg, env, api: new ApiClient(), base: envBase(cfg, env) };
}

export async function foldersListCommand(folder: string | undefined, opts: { env?: string; recursive?: boolean; json?: boolean }) {
  const { cfg, env, api, base } = context(opts.env);
  const path = resolveFolder(cfg, folder);
  const folders = await api.get<SecretFolder[]>(`${base}/folders${query({ path, recursive: opts.recursive })}`);
  if (opts.json) {
    console.log(JSON.stringify(folders, null, 2));
    return;
  }
  if (folders.length === 0) {
    console.log(`No folders in ${path} of "${env}".`);
    return;
  }
  const width = Math.max(...folders.map((f) => f.path.length));
  for (const f of folders) {
    const tags = [
      `${f.secretCount} secret${f.secretCount === 1 ? "" : "s"}`,
      f.inherited && `inherited from ${f.ownerEnvironmentSlug}`,
    ].filter(Boolean);
    console.log(`${f.path.padEnd(width)}  ${tags.join(", ")}${f.description ? `  ${f.description}` : ""}`);
  }
}

export async function foldersCreateCommand(folder: string, opts: { env?: string; description?: string }) {
  const { env, api, base } = context(opts.env);
  const created = await api.post<SecretFolder>(`${base}/folders`, { path: parseFolder(folder), description: opts.description });
  console.log(`Created folder ${created.path} in ${env}`);
}

export async function foldersMoveCommand(from: string, to: string, opts: { env?: string }) {
  const { env, api, base } = context(opts.env);
  const path = parseFolder(from);
  const newPath = parseFolder(to);
  await api.patch(`${base}/folders`, { path, newPath });
  console.log(`Moved folder ${path} -> ${newPath} in ${env}`);
}

export async function foldersDeleteCommand(folder: string, opts: { env?: string; yes?: boolean }) {
  const { env, api, base } = context(opts.env);
  const path = parseFolder(folder);
  if (!opts.yes) {
    const { proceed } = await prompts({
      type: "confirm",
      name: "proceed",
      message: `Delete ${path} from "${env}", with every folder and secret in it? (secrets stay in the trash for 30 days)`,
      initial: false,
    });
    if (!proceed) {
      console.log("Aborted.");
      return;
    }
  }
  const result = await api.delete<{ path: string; deletedSecrets: number }>(`${base}/folders${query({ path })}`);
  console.log(`Deleted folder ${path} from ${env} (${result.deletedSecrets} secret${result.deletedSecrets === 1 ? "" : "s"} moved to trash).`);
}

// ---------- Imports: another folder's secrets, linked into this one ----------

const describeSource = (i: SecretImport) =>
  i.sourceEnvironmentSlug === null ? "(a folder you can't see)" : `${i.sourceEnvironmentSlug}:${i.sourcePath}`;

/** "staging:/db", or "staging" for its root folder. */
export function parseImportSource(raw: string): { sourceEnvironmentSlug: string; sourcePath: string } {
  const colon = raw.indexOf(":");
  if (colon === -1) return { sourceEnvironmentSlug: raw, sourcePath: "/" };
  return { sourceEnvironmentSlug: raw.slice(0, colon), sourcePath: parseFolder(raw.slice(colon + 1)) };
}

export async function folderImportsListCommand(folder: string | undefined, opts: { env?: string; json?: boolean }) {
  const { cfg, env, api, base } = context(opts.env);
  const path = resolveFolder(cfg, folder);
  const imports = await api.get<SecretImport[]>(`${base}/folder-imports${query({ path })}`);
  if (opts.json) {
    console.log(JSON.stringify(imports, null, 2));
    return;
  }
  if (imports.length === 0) {
    console.log(`${path} of "${env}" imports nothing.`);
    return;
  }
  for (const i of imports) console.log(`${i.id}  ${describeSource(i)}`);
  if (imports.length > 1) console.log("(for a key in several imports, the lowest one wins)");
}

export async function folderImportsAddCommand(folder: string, source: string, opts: { env?: string }) {
  const { env, api, base } = context(opts.env);
  const created = await api.post<SecretImport>(`${base}/folder-imports`, { path: parseFolder(folder), ...parseImportSource(source) });
  console.log(`${created.path} in ${env} now imports ${describeSource(created)} (${created.id})`);
}

export async function folderImportsRemoveCommand(id: string, opts: { env?: string }) {
  const { env, api, base } = context(opts.env);
  await api.delete(`${base}/folder-imports/${id}`);
  console.log(`Removed import ${id} from ${env}`);
}

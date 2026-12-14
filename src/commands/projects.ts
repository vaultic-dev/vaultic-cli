import { SlugSchema, slugify, type Project } from "../shared/index.js";
import { ApiClient } from "../lib/api.js";
import { loadProjectConfig } from "../lib/project-config.js";
import { workspaceBase } from "../lib/context.js";

function resolveWorkspace(opts: { workspace?: string }): string {
  const workspace = opts.workspace ?? loadProjectConfig()?.workspace;
  if (!workspace) {
    throw new Error("Pass --workspace <slug>, or run this from inside a directory with a .vaultic.yaml project config.");
  }
  return workspace;
}

export async function projectsListCommand(opts: { folder?: string; workspace?: string; json?: boolean }) {
  const workspace = resolveWorkspace(opts);
  const api = new ApiClient();
  const query = opts.folder !== undefined ? `?folder=${encodeURIComponent(opts.folder)}` : "";
  const projects = await api.get<Project[]>(`${workspaceBase(workspace)}/projects${query}`);
  if (opts.json) {
    console.log(JSON.stringify(projects, null, 2));
    return;
  }
  if (projects.length === 0) {
    console.log("No projects.");
    return;
  }
  const sorted = [...projects].sort(
    (a, b) => (a.folder ?? "").localeCompare(b.folder ?? "") || a.slug.localeCompare(b.slug)
  );
  const width = Math.max(...sorted.map((p) => p.slug.length));
  for (const p of sorted) {
    console.log(`${p.slug.padEnd(width)}  ${p.folder ?? "-"}  ${p.name}`);
  }
}

export async function projectsCreateCommand(
  slug: string,
  opts: { name?: string; folder?: string; workspace?: string }
) {
  const workspace = resolveWorkspace(opts);
  if (!SlugSchema.safeParse(slug).success) {
    throw new Error(`"${slug}" isn't a valid slug — use "${slugify(slug) || "a-valid-slug"}" instead.`);
  }
  const api = new ApiClient();
  const project = await api.post<Project>(`${workspaceBase(workspace)}/projects`, {
    slug,
    name: opts.name ?? slug,
    ...(opts.folder !== undefined ? { folder: opts.folder } : {}),
  });
  console.log(`Created project "${project.slug}"${project.folder ? ` in folder "${project.folder}"` : ""}`);
}

export async function projectsUpdateCommand(
  slug: string,
  opts: { name?: string; folder?: string; workspace?: string }
) {
  const workspace = resolveWorkspace(opts);
  if (opts.name === undefined && opts.folder === undefined) {
    throw new Error("Nothing to update: pass --name and/or --folder.");
  }
  const api = new ApiClient();
  const project = await api.patch<Project>(`${workspaceBase(workspace)}/projects/${slug}`, {
    ...(opts.name !== undefined ? { name: opts.name } : {}),
    ...(opts.folder !== undefined ? { folder: opts.folder } : {}),
  });
  console.log(`Updated project "${project.slug}" (folder: ${project.folder ?? "none"})`);
}

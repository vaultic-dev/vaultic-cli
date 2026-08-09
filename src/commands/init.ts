import prompts from "prompts";
import { slugify, type Workspace, type Project, type Environment } from "../shared/index.js";
import { ApiClient } from "../lib/api.js";
import { requireCredentials } from "../lib/credentials.js";
import { writeProjectConfig, ensureGitignoreEntries, configPath } from "../lib/project-config.js";
import { existsSync } from "node:fs";

export async function initCommand(): Promise<void> {
  requireCredentials();
  const api = new ApiClient();

  if (existsSync(configPath())) {
    const { overwrite } = await prompts({
      type: "confirm",
      name: "overwrite",
      message: `${configPath()} already exists. Overwrite?`,
      initial: false,
    });
    if (!overwrite) {
      console.log("Aborted.");
      process.exit(1);
    }
  }

  const workspaces = await api.get<Workspace[]>("/workspaces");
  let workspaceSlug: string;
  if (workspaces.length > 0) {
    const { choice } = await prompts({
      type: "select",
      name: "choice",
      message: "Pick a workspace",
      choices: [
        ...workspaces.map((w) => ({ title: `${w.name} (${w.slug})`, value: w.slug })),
        { title: "+ Create new workspace", value: "__new__" },
      ],
    });
    if (choice === undefined) return exitCancelled();
    if (choice === "__new__") {
      workspaceSlug = await createWorkspace(api);
    } else {
      workspaceSlug = choice;
    }
  } else {
    console.log("No workspaces yet — let's create your first one.");
    workspaceSlug = await createWorkspace(api);
  }

  const projects = await api.get<Project[]>(`/workspaces/${workspaceSlug}/projects`);
  let projectSlug: string;
  if (projects.length > 0) {
    const { choice } = await prompts({
      type: "select",
      name: "choice",
      message: "Pick a project",
      choices: [
        ...projects.map((p) => ({ title: `${p.name} (${p.slug})`, value: p.slug })),
        { title: "+ Create new project", value: "__new__" },
      ],
    });
    if (choice === undefined) return exitCancelled();
    if (choice === "__new__") {
      projectSlug = await createProject(api, workspaceSlug);
    } else {
      projectSlug = choice;
    }
  } else {
    console.log("No projects yet in this workspace — let's create one.");
    projectSlug = await createProject(api, workspaceSlug);
  }

  const environments = await api.get<Environment[]>(
    `/workspaces/${workspaceSlug}/projects/${projectSlug}/environments`
  );
  const { defaultEnv } = await prompts({
    type: "select",
    name: "defaultEnv",
    message: "Pick your default environment",
    choices: environments.map((e) => ({ title: e.slug, value: e.slug })),
  });
  if (defaultEnv === undefined) return exitCancelled();

  writeProjectConfig({
    version: 1,
    workspace: workspaceSlug,
    project: projectSlug,
    default_environment: defaultEnv,
    export: { format: "dotenv", path: ".env", include: ["*"], exclude: [] },
  });
  console.log(`Wrote ${configPath()}`);

  const { addGitignore } = await prompts({
    type: "confirm",
    name: "addGitignore",
    message: "Add .env, .env.*, and .vaultic.local.yaml to .gitignore?",
    initial: true,
  });
  if (addGitignore) {
    ensureGitignoreEntries([".env", ".env.*", ".vaultic.local.yaml"]);
    console.log("Updated .gitignore");
  }

  console.log("\nAll set! Try:");
  console.log("  vaultic secrets set FOO bar");
  console.log("  vaultic run -- printenv FOO");
}

async function createWorkspace(api: ApiClient): Promise<string> {
  const { name, slug } = await prompts([
    { type: "text", name: "name", message: "Workspace name" },
    { type: "text", name: "slug", message: "Workspace slug", initial: (prev: string) => slugify(prev) },
  ]);
  if (name === undefined || slug === undefined) return exitCancelled();
  await api.post("/workspaces", { slug, name });
  return slug;
}

async function createProject(api: ApiClient, workspaceSlug: string): Promise<string> {
  const { name, slug } = await prompts([
    { type: "text", name: "name", message: "Project name" },
    { type: "text", name: "slug", message: "Project slug", initial: (prev: string) => slugify(prev) },
  ]);
  if (name === undefined || slug === undefined) return exitCancelled();
  await api.post(`/workspaces/${workspaceSlug}/projects`, { slug, name });
  return slug;
}

function exitCancelled(): never {
  console.log("Cancelled.");
  process.exit(130);
}

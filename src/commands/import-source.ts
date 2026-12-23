import { readFileSync, existsSync } from "node:fs";
import prompts from "prompts";
import { IMPORT_SOURCE_KINDS, type ImportSourceKind, type Project, type Environment } from "../shared/index.js";
import { ApiClient, ApiError } from "../lib/api.js";
import { loadProjectConfig } from "../lib/project-config.js";
import { parseFolder, workspaceBase, projectBase } from "../lib/context.js";
import { normalizeImportKey, pooledMap, type ImportSource, type SourceNode } from "../lib/import-source.js";
import { DopplerSource } from "../integrations/import-sources/doppler.js";
import { VaultSource } from "../integrations/import-sources/vault.js";
import { AwsSecretsManagerSource } from "../integrations/import-sources/aws-secrets-manager.js";
import { AwsSsmSource } from "../integrations/import-sources/aws-ssm.js";
import { GcpSource } from "../integrations/import-sources/gcp.js";
import { AzureKeyVaultSource } from "../integrations/import-sources/azure-keyvault.js";
import { OnePasswordSource } from "../integrations/import-sources/onepassword.js";
import { InfisicalSource } from "../integrations/import-sources/infisical.js";
import { EnvFilesSource } from "../integrations/import-sources/env-files.js";

export function isImportSourceKind(value: string): value is ImportSourceKind {
  return (IMPORT_SOURCE_KINDS as readonly string[]).includes(value);
}

export interface ImportSourceOptions {
  workspace?: string;
  apply?: boolean;
  map?: string;
  project?: string;
  env?: string;
  /** destination folder, in every destination environment */
  path?: string;
  prefix?: string;
  stripPrefix?: string;
  overwrite?: boolean;
  json?: boolean;
  concurrency?: string;
  // vault-specific
  vaultMount?: string;
  vaultPath?: string;
  kvVersion?: string;
  // aws-ssm-specific
  ssmPath?: string;
  region?: string;
  // gcp/azure-specific
  gcpProject?: string;
  vault?: string;
  // env-files-specific
  dir?: string;
}

type MapFile = Record<string, { project: string; environment: string } | null>;

function buildSource(kind: ImportSourceKind, opts: ImportSourceOptions): ImportSource {
  const concurrency = opts.concurrency ? Number(opts.concurrency) : undefined;
  switch (kind) {
    case "doppler":
      return new DopplerSource();
    case "vault": {
      if (!opts.vaultMount) throw new Error('vault import requires --vault-mount (e.g. "secret")');
      if (opts.kvVersion !== "1" && opts.kvVersion !== "2") {
        throw new Error("vault import requires --kv-version 1 or --kv-version 2 (not auto-detected, see docs)");
      }
      return new VaultSource({
        mount: opts.vaultMount,
        basePath: opts.vaultPath,
        kvVersion: opts.kvVersion === "1" ? 1 : 2,
      });
    }
    case "aws-secrets-manager":
      return new AwsSecretsManagerSource({ region: opts.region, concurrency });
    case "aws-ssm":
      return new AwsSsmSource({ region: opts.region, rootPath: opts.ssmPath });
    case "gcp":
      if (!opts.gcpProject) throw new Error("gcp import requires --gcp-project <id>");
      return new GcpSource({ gcpProject: opts.gcpProject, concurrency });
    case "azure-keyvault": {
      if (!opts.vault) throw new Error("azure-keyvault import requires --vault <name-or-url>");
      const vaultUrl = opts.vault.startsWith("https://") ? opts.vault : `https://${opts.vault}.vault.azure.net`;
      return new AzureKeyVaultSource({ vaultUrl, concurrency });
    }
    case "1password":
      return new OnePasswordSource();
    case "infisical":
      return new InfisicalSource();
    case "env-files": {
      const cfg = loadProjectConfig();
      const project = opts.project ?? cfg?.project;
      if (!project) throw new Error("env-files import requires --project <slug> (or run inside a `.vaultic.yaml` project)");
      return new EnvFilesSource({ dir: opts.dir ?? "./env", project });
    }
  }
}

export interface MappedNode {
  node: SourceNode;
  project: string;
  environment: string;
}

export function applyMapping(source: ImportSource, nodes: SourceNode[], opts: ImportSourceOptions): MappedNode[] {
  let mapFile: MapFile | null = null;
  if (opts.map) {
    if (!existsSync(opts.map)) throw new Error(`--map file not found: ${opts.map}`);
    mapFile = JSON.parse(readFileSync(opts.map, "utf8")) as MapFile;
  }

  const mapped: MappedNode[] = [];
  for (const node of nodes) {
    const key = node.path.join("/");
    const override = mapFile && key in mapFile ? mapFile[key] : undefined;
    if (override === null) continue; // explicitly skipped via --map
    const target = { ...(override ?? source.defaultMap(node)) };
    if (opts.project) target.project = opts.project;
    if (opts.env) target.environment = opts.env;
    mapped.push({ node, project: target.project, environment: target.environment });
  }
  return mapped;
}

function envPath(workspace: string, project: string, environment: string): string {
  return `${projectBase({ workspace, project })}/environments/${environment}`;
}

export interface DestinationPlan {
  project: string;
  environment: string;
  sourcePaths: string[][];
  projectExists: boolean;
  environmentExists: boolean;
  toCreate: Record<string, string>;
  toUpdate: Record<string, string>;
  skippedExisting: string[];
  unchanged: number;
  renames: Array<{ from: string; to: string }>;
  collisions: string[];
}

async function loadExistingProjects(api: ApiClient, workspace: string): Promise<Map<string, Project>> {
  const projects = await api.get<Project[]>(`${workspaceBase(workspace)}/projects`);
  return new Map(projects.map((p) => [p.slug, p]));
}

async function loadExistingEnvironments(api: ApiClient, workspace: string, projectSlug: string): Promise<Set<string>> {
  try {
    const envs = await api.get<Environment[]>(`${projectBase({ workspace, project: projectSlug })}/environments`);
    return new Set(envs.map((e) => e.slug));
  } catch {
    return new Set();
  }
}

/** Groups mapped nodes by (project, environment) destination, fetches each node's values,
 *  normalizes/prefixes/renames keys, diffs against whatever's already live in that destination
 *  (fetched via the same `/export` endpoint `push` commands use), and flags any post-
 *  normalization key collision as a hard error before anything is written — never a silent
 *  last-write-wins, per docs/features/migration-importers.md. */
export async function buildPlan(
  api: ApiClient,
  workspace: string,
  source: ImportSource,
  mapped: MappedNode[],
  opts: ImportSourceOptions
): Promise<DestinationPlan[]> {
  const concurrency = opts.concurrency ? Number(opts.concurrency) : 4;
  const existingProjects = await loadExistingProjects(api, workspace);

  const byDestination = new Map<string, MappedNode[]>();
  for (const m of mapped) {
    const key = `${m.project}/${m.environment}`;
    const list = byDestination.get(key) ?? [];
    list.push(m);
    byDestination.set(key, list);
  }

  const folder = opts.path === undefined ? undefined : parseFolder(opts.path);
  const environmentCache = new Map<string, Set<string>>();

  return pooledMap(Array.from(byDestination.entries()), concurrency, async ([, group]) => {
    const { project, environment } = group[0];
    const projectExists = existingProjects.has(project);
    let environmentExists = false;
    if (projectExists) {
      if (!environmentCache.has(project)) {
        environmentCache.set(project, await loadExistingEnvironments(api, workspace, project));
      }
      environmentExists = environmentCache.get(project)!.has(environment);
    }

    const existingValues: Record<string, string> = projectExists && environmentExists
      ? await api.exportEnvironment(envPath(workspace, project, environment), "import", { path: folder }).catch((err) => {
          // Importing into a new folder creates it.
          if (folder !== undefined && err instanceof ApiError && err.status === 404) return {};
          throw err;
        })
      : {};

    const renames: Array<{ from: string; to: string }> = [];
    const collisionSources = new Map<string, string[]>();
    const finalValues = new Map<string, string>();

    for (const { node } of group) {
      const raw = await source.fetch(node);
      for (const [rawKey, value] of Object.entries(raw)) {
        let key = rawKey;
        if (opts.stripPrefix && key.startsWith(opts.stripPrefix)) key = key.slice(opts.stripPrefix.length);
        if (opts.prefix) key = `${opts.prefix}${key}`;
        const finalKey = normalizeImportKey(key);
        if (finalKey !== rawKey) renames.push({ from: rawKey, to: finalKey });

        const origins = collisionSources.get(finalKey) ?? [];
        origins.push(rawKey);
        collisionSources.set(finalKey, origins);
        finalValues.set(finalKey, value);
      }
    }

    const collisions = Array.from(collisionSources.entries())
      .filter(([, origins]) => new Set(origins).size > 1)
      .map(([finalKey, origins]) => `${finalKey} <- ${Array.from(new Set(origins)).join(", ")}`);

    const toCreate: Record<string, string> = {};
    const toUpdate: Record<string, string> = {};
    const skippedExisting: string[] = [];
    let unchanged = 0;

    if (collisions.length === 0) {
      for (const [key, value] of finalValues) {
        if (!(key in existingValues)) {
          toCreate[key] = value;
        } else if (existingValues[key] !== value) {
          if (opts.overwrite) toUpdate[key] = value;
          else skippedExisting.push(key);
        } else {
          unchanged++;
        }
      }
    }

    return {
      project,
      environment,
      sourcePaths: group.map((g) => g.node.path),
      projectExists,
      environmentExists,
      toCreate,
      toUpdate,
      skippedExisting,
      unchanged,
      renames,
      collisions,
    };
  });
}

function printPlan(kind: ImportSourceKind, identity: string, workspace: string, plans: DestinationPlan[], skipped: Array<{ path: string[]; reason: string }>): void {
  console.log(`\nSource: ${kind} (authenticated as ${identity})\n`);
  for (const p of plans) {
    if (p.collisions.length > 0) continue;
    const created = Object.keys(p.toCreate).length;
    const updated = Object.keys(p.toUpdate).length;
    const skippedCount = p.skippedExisting.length;
    const bits = [`${created} new`];
    if (updated > 0) bits.push(`${updated} updated`);
    if (skippedCount > 0) bits.push(`${skippedCount} skipped (differ, rerun with --overwrite)`);
    if (p.unchanged > 0) bits.push(`${p.unchanged} unchanged`);
    const total = created + updated + skippedCount + p.unchanged;
    const flags: string[] = [];
    if (!p.projectExists) flags.push("new project");
    else if (!p.environmentExists) flags.push("new environment");
    console.log(
      `  ${p.sourcePaths.map((s) => s.join("/")).join(", ").padEnd(30)} ->  ${p.project} / ${p.environment}` +
        `${flags.length ? ` [${flags.join(", ")}]` : ""}  ${total} secrets   (${bits.join(", ")})`
    );
  }

  const allRenames = plans.flatMap((p) => p.renames);
  if (allRenames.length > 0) {
    console.log(`\n  ${allRenames.length} key(s) renamed to satisfy Vaultic key rules:`);
    for (const r of allRenames.slice(0, 20)) console.log(`    ${r.from}  ->  ${r.to}`);
    if (allRenames.length > 20) console.log(`    ... and ${allRenames.length - 20} more`);
  }

  const withCollisions = plans.filter((p) => p.collisions.length > 0);
  if (withCollisions.length > 0) {
    console.log(`\n  Key collisions after normalization — nothing will be written for these destinations until resolved:`);
    for (const p of withCollisions) {
      console.log(`    ${p.project} / ${p.environment}:`);
      for (const c of p.collisions) console.log(`      ${c}`);
    }
  }

  if (skipped.length > 0) {
    console.log(`\n  ${skipped.length} item(s) skipped by the adapter:`);
    for (const s of skipped.slice(0, 20)) console.log(`    ${s.path.join("/")}: ${s.reason}`);
    if (skipped.length > 20) console.log(`    ... and ${skipped.length - 20} more`);
  }
}

async function ensureDestination(api: ApiClient, workspace: string, plan: DestinationPlan): Promise<void> {
  if (!plan.projectExists) {
    await api.post(`${workspaceBase(workspace)}/projects`, {
      slug: plan.project,
      name: plan.project,
      environments: [plan.environment],
    });
    return;
  }
  if (!plan.environmentExists) {
    await api.post(`${projectBase({ workspace, project: plan.project })}/environments`, {
      slug: plan.environment,
      name: plan.environment,
    });
  }
}

async function writeDestination(
  api: ApiClient,
  workspace: string,
  kind: ImportSourceKind,
  plan: DestinationPlan,
  folder?: string
): Promise<{ created: string[]; updated: string[]; skipped: string[] }> {
  return api.post(`${envPath(workspace, plan.project, plan.environment)}/secrets/import`, {
    secrets: { ...plan.toCreate, ...plan.toUpdate },
    overwrite: true,
    path: folder,
    source: `import:${kind}`,
  });
}

export async function importSourceCommand(kindArg: string, opts: ImportSourceOptions): Promise<void> {
  if (!isImportSourceKind(kindArg)) {
    throw new Error(`Unknown import source "${kindArg}". Supported: ${IMPORT_SOURCE_KINDS.join(", ")}, or a file path.`);
  }
  const kind = kindArg;
  const cfg = loadProjectConfig();
  const workspace = opts.workspace ?? cfg?.workspace;
  if (!workspace) {
    throw new Error("Pass --workspace <slug>, or run this from inside a directory with a .vaultic.yaml project config.");
  }

  const source = buildSource(kind, opts);
  const api = new ApiClient();

  const { identity } = await source.authenticate();
  const nodes = await source.discover();
  if (nodes.length === 0) {
    console.log(`${kind}: nothing found to import.`);
    return;
  }

  const mapped = applyMapping(source, nodes, opts);

  if (process.stdout.isTTY && !opts.json) {
    console.log(`\nSource: ${kind} (authenticated as ${identity})`);
    console.log(
      `Discovered ${nodes.length} location(s), mapping to ${new Set(mapped.map((m) => `${m.project}/${m.environment}`)).size} Vaultic environment(s):\n`
    );
    for (const m of mapped) console.log(`  ${m.node.path.join("/").padEnd(30)} ->  ${m.project} / ${m.environment}`);
    const { proceed } = await prompts({
      type: "confirm",
      name: "proceed",
      message: `Pull secret values from ${nodes.length} location(s) in workspace "${workspace}" to build the full plan?`,
      initial: true,
    });
    if (!proceed) {
      console.log("Aborted.");
      return;
    }
  }

  const plans = await buildPlan(api, workspace, source, mapped, opts);

  if (opts.json) {
    console.log(
      JSON.stringify(
        {
          kind,
          identity,
          workspace,
          plans: plans.map((p) => ({
            sourcePaths: p.sourcePaths,
            project: p.project,
            environment: p.environment,
            projectExists: p.projectExists,
            environmentExists: p.environmentExists,
            toCreate: Object.keys(p.toCreate),
            toUpdate: Object.keys(p.toUpdate),
            skippedExisting: p.skippedExisting,
            unchanged: p.unchanged,
            renames: p.renames,
            collisions: p.collisions,
          })),
          skipped: source.skipped ?? [],
          applied: Boolean(opts.apply),
        },
        null,
        2
      )
    );
  } else {
    printPlan(kind, identity, workspace, plans, source.skipped ?? []);
  }

  const withCollisions = plans.filter((p) => p.collisions.length > 0);
  if (withCollisions.length > 0) {
    throw new Error(
      `Key collisions after normalization in ${withCollisions.length} destination(s) — resolve them (e.g. with --map or --prefix) before importing.`
    );
  }

  if (!opts.apply) {
    if (!opts.json) console.log("\nDry run — nothing written. Re-run with --apply.");
    return;
  }

  const toWrite = plans.filter((p) => Object.keys(p.toCreate).length + Object.keys(p.toUpdate).length > 0);
  if (toWrite.length === 0) {
    if (!opts.json) console.log("\nEverything is already up to date — nothing to write.");
    return;
  }

  const toBeCreated = toWrite.filter((p) => !p.projectExists || !p.environmentExists);
  if (toBeCreated.length > 0 && !opts.json) {
    console.log(`\nWill create ${toBeCreated.length} resource(s):`);
    for (const p of toBeCreated) {
      console.log(`  ${!p.projectExists ? "project" : "environment"}: ${p.project} / ${p.environment}`);
    }
  }

  const succeeded: string[] = [];
  const failed: Array<{ destination: string; error: string }> = [];

  for (const plan of toWrite) {
    const label = `${plan.project}/${plan.environment}`;
    try {
      await ensureDestination(api, workspace, plan);
      const result = await writeDestination(api, workspace, kind, plan, opts.path === undefined ? undefined : parseFolder(opts.path));
      succeeded.push(label);
      if (!opts.json) {
        console.log(`  ${label}: ${result.created.length} created, ${result.updated.length} updated`);
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      failed.push({ destination: label, error: message });
      if (!opts.json) console.error(`  ${label}: FAILED — ${message}`);
    }
  }

  if (opts.json) {
    console.log(JSON.stringify({ succeeded, failed }, null, 2));
  } else {
    console.log(
      `\nImported into ${succeeded.length}/${toWrite.length} destination(s)${failed.length > 0 ? `; ${failed.length} failed (see above) — already-written destinations are untouched, rerun to retry the rest` : ""}.`
    );
  }

  if (failed.length > 0) process.exitCode = 1;
}

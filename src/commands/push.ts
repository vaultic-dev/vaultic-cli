import { ApiClient } from "../lib/api.js";
import { requireProjectConfig, resolveEnvironment } from "../lib/project-config.js";
import { envBase, folderSelection } from "../lib/context.js";
import { GithubClient, encryptForGithub } from "../integrations/github.js";
import { VercelClient } from "../integrations/vercel.js";
import {
  planSync,
  planManagedSync,
  type ManagedSyncPlan,
  sourceTagValue,
  toAzureSecretName,
  cloudSecretNames,
  type CloudSyncTarget,
  type ProjectConfig,
} from "../shared/index.js";
import { AwsSecretsManagerClient } from "../integrations/aws-secrets-manager.js";
import { AwsSsmClient } from "../integrations/aws-ssm.js";
import { GcpSecretManagerClient } from "../integrations/gcp-secret-manager.js";
import { AzureKeyVaultClient } from "../integrations/azure-keyvault.js";

export interface PushGithubOptions {
  env?: string;
  folder?: string;
  recursive?: boolean;
  /** these targets have no folders: name /db/HOST DB__HOST */
  flatten?: boolean;
  owner: string;
  repo: string;
  /** name of a GitHub *Environment* to push into instead of repo-level secrets */
  ghEnvironment?: string;
  token?: string;
}

export async function pushGithubCommand(opts: PushGithubOptions) {
  const cfg = requireProjectConfig();
  const env = resolveEnvironment(opts.env);
  const api = new ApiClient();
  const secrets = await api.exportEnvironment(envBase(cfg, env), "push", folderSelection(cfg, { ...opts, path: opts.folder }));

  const token = opts.token ?? process.env.GITHUB_TOKEN;
  if (!token) {
    console.error("Provide a GitHub PAT via GITHUB_TOKEN or --token (needs `secrets` write scope).");
    process.exit(1);
  }

  const client = new GithubClient({ token, owner: opts.owner, repo: opts.repo, environment: opts.ghEnvironment });
  const publicKey = await client.getPublicKey();
  const existing = await client.listSecretNames();
  const plan = planSync(existing, Object.keys(secrets));

  for (const key of [...plan.toCreate, ...plan.toUpdate]) {
    const encrypted = await encryptForGithub(publicKey.key, secrets[key]);
    await client.putSecret(key, encrypted, publicKey.key_id);
  }

  const target = opts.ghEnvironment
    ? `${opts.owner}/${opts.repo} (GitHub environment: ${opts.ghEnvironment})`
    : `${opts.owner}/${opts.repo}`;
  console.log(`Pushed to GitHub ${target}: ${plan.toCreate.length} new, ${plan.toUpdate.length} updated.`);
}

export interface PushVercelOptions {
  env?: string;
  folder?: string;
  recursive?: boolean;
  /** these targets have no folders: name /db/HOST DB__HOST */
  flatten?: boolean;
  project: string;
  team?: string;
  target?: string;
  token?: string;
}

export async function pushVercelCommand(opts: PushVercelOptions) {
  const cfg = requireProjectConfig();
  const env = resolveEnvironment(opts.env);
  const api = new ApiClient();
  const secrets = await api.exportEnvironment(envBase(cfg, env), "push", folderSelection(cfg, { ...opts, path: opts.folder }));

  const token = opts.token ?? process.env.VERCEL_TOKEN;
  if (!token) {
    console.error("Provide a Vercel token via VERCEL_TOKEN or --token.");
    process.exit(1);
  }

  const client = new VercelClient({
    token,
    projectId: opts.project,
    teamId: opts.team,
    target: opts.target ? [opts.target] : undefined,
  });
  const existingVars = await client.listEnvVars();
  const existingByKey = new Map(existingVars.map((v) => [v.key, v]));
  const plan = planSync(existingVars.map((v) => v.key), Object.keys(secrets));

  for (const key of plan.toCreate) await client.createEnvVar(key, secrets[key]);
  for (const key of plan.toUpdate) await client.updateEnvVar(existingByKey.get(key)!.id, secrets[key]);

  console.log(`Pushed to Vercel project ${opts.project}: ${plan.toCreate.length} new, ${plan.toUpdate.length} updated.`);
}

/** Shared summary line for cloud targets, which (unlike GitHub/Vercel) can prune stale entries. */
function summarizeManagedPush(target: string, plan: ManagedSyncPlan, pruned: boolean): string {
  let summary = `Pushed to ${target}: ${plan.toCreate.length} new, ${plan.toUpdate.length} updated`;
  if (plan.toDelete.length === 0) return `${summary}.`;
  if (pruned) return `${summary}, ${plan.toDelete.length} deleted.`;
  const noun = plan.toDelete.length === 1 ? "entry" : "entries";
  return `${summary}. ${plan.toDelete.length} stale ${noun} not in this environment — rerun with --prune to remove.`;
}

/** The values to push, under the names the target gives them. With --recursive a folder becomes part
 *  of the name the way cloud sync writes it (AWS "db/HOST", GCP "db__HOST", Azure "db--HOST"). */
async function exportForCloud(
  api: ApiClient,
  cfg: ProjectConfig,
  env: string,
  target: CloudSyncTarget,
  opts: { folder?: string; recursive?: boolean }
): Promise<Record<string, string>> {
  const folder = folderSelection(cfg, { path: opts.folder, recursive: opts.recursive });
  const secrets = await api.exportEnvironment(envBase(cfg, env), "push", {
    ...folder,
    flatten: folder.recursive ? "none" : undefined,
  });
  const names = cloudSecretNames(target, Object.keys(secrets));
  return Object.fromEntries(Object.entries(secrets).map(([name, value]) => [names.get(name)!, value]));
}

export interface PushAwsSecretsManagerOptions {
  env?: string;
  folder?: string;
  recursive?: boolean;
  prefix?: string;
  region?: string;
  prune?: boolean;
}

export async function pushAwsSecretsManagerCommand(opts: PushAwsSecretsManagerOptions) {
  const cfg = requireProjectConfig();
  const env = resolveEnvironment(opts.env);
  const api = new ApiClient();
  const secrets = await exportForCloud(api, cfg, env, "aws-secrets-manager", opts);

  const client = new AwsSecretsManagerClient({
    region: opts.region,
    prefix: opts.prefix,
    source: sourceTagValue(cfg.workspace, cfg.project, env),
  });
  const managed = await client.listManaged();
  const plan = planManagedSync(managed, Object.keys(secrets));

  for (const key of plan.toCreate) await client.create(key, secrets[key]);
  for (const key of plan.toUpdate) await client.update(key, secrets[key]);
  if (opts.prune) for (const key of plan.toDelete) await client.remove(key);

  const target = `AWS Secrets Manager${opts.prefix ? ` (${opts.prefix})` : ""}`;
  console.log(summarizeManagedPush(target, plan, Boolean(opts.prune)));
}

export interface PushAwsSsmOptions {
  env?: string;
  folder?: string;
  recursive?: boolean;
  path: string;
  region?: string;
  prune?: boolean;
}

export async function pushAwsSsmCommand(opts: PushAwsSsmOptions) {
  const cfg = requireProjectConfig();
  const env = resolveEnvironment(opts.env);
  const api = new ApiClient();
  const secrets = await exportForCloud(api, cfg, env, "aws-ssm", opts);

  const client = new AwsSsmClient({
    region: opts.region,
    path: opts.path,
    source: sourceTagValue(cfg.workspace, cfg.project, env),
  });
  const managed = await client.listManaged();
  const plan = planManagedSync(managed, Object.keys(secrets));

  for (const key of plan.toCreate) await client.create(key, secrets[key]);
  for (const key of plan.toUpdate) await client.update(key, secrets[key]);
  if (opts.prune) for (const key of plan.toDelete) await client.remove(key);

  console.log(summarizeManagedPush(`AWS SSM Parameter Store (${opts.path})`, plan, Boolean(opts.prune)));
}

export interface PushGcpOptions {
  env?: string;
  folder?: string;
  recursive?: boolean;
  project: string;
  prefix?: string;
  prune?: boolean;
}

export async function pushGcpCommand(opts: PushGcpOptions) {
  const cfg = requireProjectConfig();
  const env = resolveEnvironment(opts.env);
  const api = new ApiClient();
  const secrets = await exportForCloud(api, cfg, env, "gcp", opts);

  const client = new GcpSecretManagerClient({
    project: opts.project,
    prefix: opts.prefix,
    source: sourceTagValue(cfg.workspace, cfg.project, env),
  });
  const managed = await client.listManaged();
  const plan = planManagedSync(managed, Object.keys(secrets));

  for (const key of plan.toCreate) await client.create(key, secrets[key]);
  for (const key of plan.toUpdate) await client.update(key, secrets[key]);
  if (opts.prune) for (const key of plan.toDelete) await client.remove(key);

  console.log(summarizeManagedPush(`GCP Secret Manager (project ${opts.project})`, plan, Boolean(opts.prune)));
}

export interface PushAzureKeyvaultOptions {
  env?: string;
  folder?: string;
  recursive?: boolean;
  vault: string;
  prune?: boolean;
}

export async function pushAzureKeyvaultCommand(opts: PushAzureKeyvaultOptions) {
  const cfg = requireProjectConfig();
  const env = resolveEnvironment(opts.env);
  const api = new ApiClient();
  const secrets = await exportForCloud(api, cfg, env, "azure-keyvault", opts);

  const byAzureName = new Map<string, string>();
  for (const key of Object.keys(secrets)) {
    const azureName = toAzureSecretName(key);
    const collidesWith = byAzureName.get(azureName);
    if (collidesWith) {
      console.error(
        `Keys "${collidesWith}" and "${key}" both sanitize to the Key Vault secret name "${azureName}" ` +
          `(Key Vault names allow only letters, digits, and hyphens). Rename one of them before pushing.`
      );
      process.exit(1);
    }
    byAzureName.set(azureName, key);
  }

  const vaultUrl = opts.vault.startsWith("https://") ? opts.vault : `https://${opts.vault}.vault.azure.net`;
  const client = new AzureKeyVaultClient({ vaultUrl, source: sourceTagValue(cfg.workspace, cfg.project, env) });
  const managed = await client.listManaged();
  const plan = planManagedSync(managed, Object.keys(secrets));

  for (const key of [...plan.toCreate, ...plan.toUpdate]) await client.upsert(key, secrets[key]);
  if (opts.prune) for (const key of plan.toDelete) await client.remove(key);

  console.log(summarizeManagedPush(`Azure Key Vault (${opts.vault})`, plan, Boolean(opts.prune)));
}

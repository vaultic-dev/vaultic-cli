import type { GitIntegration, GitIntegrationCreated } from "../shared/index.js";
import { ApiClient } from "../lib/api.js";
import { requireProjectConfig } from "../lib/project-config.js";
import { projectBase } from "../lib/context.js";

function gitIntegrationBase(cfg: { workspace: string; project: string }): string {
  return `${projectBase(cfg)}/git-integration`;
}

export async function gitIntegrationSetupCommand(opts: {
  owner: string;
  repo: string;
  branchPattern?: string;
  template?: string;
  ttlDays?: string;
}) {
  const cfg = requireProjectConfig();
  const api = new ApiClient();
  const integration = await api.post<GitIntegrationCreated>(gitIntegrationBase(cfg), {
    owner: opts.owner,
    repo: opts.repo,
    branchPattern: opts.branchPattern,
    previewEnvironmentTemplate: opts.template,
    defaultTtlDays: opts.ttlDays ? Number(opts.ttlDays) : undefined,
  });
  console.log(`Git integration configured for ${integration.owner}/${integration.repo}.`);
  console.log(``);
  console.log(`On GitHub: Settings -> Webhooks -> Add webhook`);
  console.log(`  Payload URL:  ${integration.webhookUrl}`);
  console.log(`  Content type: application/json`);
  console.log(`  Secret:       ${integration.webhookSecret}`);
  console.log(`  Events:       "Branches or tags" (push) and "Branch or tag deletion" (delete)`);
  console.log(``);
  console.log(
    `Pushes to branches matching "${integration.branchPattern}" will spawn/renew a preview environment ` +
      `(auto-expires after ${integration.defaultTtlDays}d of inactivity); deleting the branch tears it down immediately.`
  );
}

export async function gitIntegrationShowCommand() {
  const cfg = requireProjectConfig();
  const api = new ApiClient();
  const integration = await api.get<GitIntegration>(gitIntegrationBase(cfg));
  console.log(JSON.stringify(integration, null, 2));
}

export async function gitIntegrationRemoveCommand() {
  const cfg = requireProjectConfig();
  const api = new ApiClient();
  await api.delete(gitIntegrationBase(cfg));
  console.log("Git integration removed.");
}

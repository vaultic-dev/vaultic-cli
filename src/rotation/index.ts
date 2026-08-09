import { postgresRotationPlugin } from "./postgres.js";
import { mysqlRotationPlugin } from "./mysql.js";
import { redisRotationPlugin } from "./redis.js";
import { awsIamRotationPlugin } from "./aws-iam.js";
import { genericWebhookRotationPlugin } from "./webhook.js";
import { cloudflareRotationPlugin } from "./cloudflare.js";
import { gitlabRotationPlugin } from "./gitlab.js";
import type { RotationPlugin } from "./types.js";

export * from "./types.js";

const PLUGINS: RotationPlugin[] = [
  postgresRotationPlugin,
  mysqlRotationPlugin,
  redisRotationPlugin,
  awsIamRotationPlugin,
  genericWebhookRotationPlugin,
  cloudflareRotationPlugin,
  gitlabRotationPlugin,
];

export function getRotationPlugin(name: string): RotationPlugin {
  const plugin = PLUGINS.find((p) => p.name === name);
  if (!plugin) {
    throw new Error(
      `Unknown rotation provider "${name}". Available: ${PLUGINS.map((p) => p.name).join(", ")}.`
    );
  }
  return plugin;
}

export function listRotationPlugins(): RotationPlugin[] {
  return PLUGINS;
}

import { execSync } from "node:child_process";
import { requireProjectConfig } from "../lib/project-config.js";
import { exportCommand } from "./export.js";

export async function syncCommand(opts: { env?: string }) {
  const cfg = requireProjectConfig();
  await exportCommand({ env: opts.env });

  const hook = cfg.hooks?.post_sync;
  if (hook) {
    console.log(`Running post_sync hook: ${hook}`);
    execSync(hook, { stdio: "inherit" });
  }
}

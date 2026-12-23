import { execSync } from "node:child_process";
import { requireProjectConfig } from "../lib/project-config.js";
import { exportCommand } from "./export.js";

export async function syncCommand(opts: { env?: string; folder?: string; recursive?: boolean; flatten?: boolean }) {
  const cfg = requireProjectConfig();
  await exportCommand({ env: opts.env, folder: opts.folder, recursive: opts.recursive, flatten: opts.flatten });

  const hook = cfg.hooks?.post_sync;
  if (hook) {
    console.log(`Running post_sync hook: ${hook}`);
    execSync(hook, { stdio: "inherit" });
  }
}

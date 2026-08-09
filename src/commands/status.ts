import { existsSync, readFileSync } from "node:fs";
import type { SecretSummary } from "../shared/index.js";
import { ApiClient } from "../lib/api.js";
import { requireProjectConfig, resolveEnvironment } from "../lib/project-config.js";
import { envBase } from "../lib/context.js";
import { parseDotenv } from "../lib/formats.js";
import { secretLifecycleStatus } from "../lib/secret-lifecycle.js";

/** Nags for secrets that are expiring soon, already expired, or overdue for rotation — the
 *  spec's "Rotation reminders per secret ... nags in ... CLI (`shub status`)". Kept to a short
 *  section; stays silent entirely when nothing needs attention. */
function lifecycleWarnings(secrets: SecretSummary[]): string[] {
  const lines: string[] = [];
  for (const s of secrets) {
    const { expiry, rotationDue } = secretLifecycleStatus(s);
    if (expiry === "expired") lines.push(`  [expired]        ${s.key} — expired ${s.expiresAt}`);
    else if (expiry === "expiring") lines.push(`  [expiring soon]  ${s.key} — expires ${s.expiresAt}`);
    if (rotationDue) {
      lines.push(`  [rotation due]   ${s.key} — overdue for rotation (every ${s.rotationReminderIntervalDays}d)`);
    }
  }
  return lines;
}

export async function statusCommand(opts: { env?: string }) {
  const cfg = requireProjectConfig();
  const env = resolveEnvironment(opts.env);
  const outPath = cfg.export?.path ?? ".env";

  console.log(`On environment "${env}" (${cfg.workspace}/${cfg.project})`);

  const api = new ApiClient();
  const server = await api.get<Record<string, string>>(`${envBase(cfg, env)}/export`);
  const secrets = await api.get<SecretSummary[]>(`${envBase(cfg, env)}/secrets`);
  const warnings = lifecycleWarnings(secrets);

  function printWarnings() {
    if (warnings.length === 0) return;
    console.log("");
    console.log("Attention needed:");
    for (const line of warnings) console.log(line);
  }

  if (!existsSync(outPath)) {
    console.log(`No local ${outPath} — run \`vaultic sync\` or \`vaultic export\` to generate one.`);
    console.log(`Server has ${Object.keys(server).length} keys.`);
    printWarnings();
    return;
  }

  const local = parseDotenv(readFileSync(outPath, "utf8"));
  const localKeys = new Set(Object.keys(local));
  const serverKeys = new Set(Object.keys(server));

  const added: string[] = [];
  const removed: string[] = [];
  const changed: string[] = [];

  for (const k of serverKeys) if (!localKeys.has(k)) added.push(k);
  for (const k of localKeys) if (!serverKeys.has(k)) removed.push(k);
  for (const k of serverKeys) if (localKeys.has(k) && local[k] !== server[k]) changed.push(k);

  if (added.length === 0 && removed.length === 0 && changed.length === 0) {
    console.log(`${outPath} is up to date with the server.`);
    printWarnings();
    return;
  }

  console.log(`${outPath} differs from the server:`);
  if (added.length) console.log(`  new on server: ${added.join(", ")}`);
  if (removed.length) console.log(`  only local:    ${removed.join(", ")}`);
  if (changed.length) console.log(`  changed:       ${changed.join(", ")}`);
  console.log("Run `vaultic sync` to pull the latest values.");
  printWarnings();
}

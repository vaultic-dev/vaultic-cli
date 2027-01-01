#!/usr/bin/env node
// The CLI vendors the few @vaultic/shared modules it needs under src/shared/. This keeps the
// ones that must match the server's wire schemas in step.
//
//   node scripts/sync-shared.mjs          copy them from the sibling Vaultic checkout
//   node scripts/sync-shared.mjs --check  exit 1 if any differ (used by `npm run release`)
//
// Only the listed files are managed: src/shared/index.ts and a few others intentionally differ
// from the server's copies. Override the checkout location with VAULTIC_SERVER_REPO.
import { copyFileSync, existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const serverShared = path.resolve(root, process.env.VAULTIC_SERVER_REPO ?? "../Vaultic", "packages/shared/src");
const MANAGED = ["agent-proxy.ts", "agent-approvals.ts", "agents.ts", "entitlements.ts", "access-requests.ts", "environment-snapshots.ts", "permissions.ts", "audit-streams.ts", "rotation-configs.ts", "secret-folders.ts", "cloud-sync.ts", "policy.ts", "workload-identity.ts", "workspace-encryption.ts", "kms.ts", "generator.ts"];
const check = process.argv.includes("--check");

if (!existsSync(serverShared)) {
  if (check) {
    console.warn(`sync-shared: ${serverShared} not found — skipping drift check.`);
    process.exit(0);
  }
  console.error(`sync-shared: ${serverShared} not found (set VAULTIC_SERVER_REPO).`);
  process.exit(1);
}

const drifted = [];
for (const file of MANAGED) {
  const from = path.join(serverShared, file);
  const to = path.join(root, "src/shared", file);
  const same = existsSync(to) && readFileSync(from, "utf8") === readFileSync(to, "utf8");
  if (same) continue;
  drifted.push(file);
  if (!check) copyFileSync(from, to);
}

if (check && drifted.length) {
  console.error(`src/shared is out of date with the server: ${drifted.join(", ")}\nRun: npm run sync-shared`);
  process.exit(1);
}
console.log(drifted.length ? `${check ? "Drifted" : "Synced"}: ${drifted.join(", ")}` : "src/shared is in sync.");

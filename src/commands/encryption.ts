import { readFileSync } from "node:fs";
import {
  CUSTOMER_KEY_PROVIDER_LABELS,
  CUSTOMER_KEY_PROVIDERS,
  WorkspaceKeyInputSchema,
  type CustomerKeyProvider,
  type WorkspaceEncryption,
  type WorkspaceKeyInput,
  type WorkspaceKeyUse,
} from "../shared/index.js";
import { ApiClient } from "../lib/api.js";
import { workspaceBase } from "../lib/context.js";
import { requireProjectConfig } from "../lib/project-config.js";

/** The workspace's encryption key, and using your own (docs/feature/15-per-workspace-byok.md).
 *  Workspace owners only: the server refuses tokens. */

export interface KeyOptions {
  provider: string;
  key: string;
  set?: string[];
}

const SHORT: Record<string, CustomerKeyProvider> = {
  aws: "aws_kms",
  gcp: "gcp_kms",
  google: "gcp_kms",
  azure: "azure_key_vault",
  vault: "hashicorp_vault",
  openbao: "hashicorp_vault",
};

export function parseKeyProvider(value: string): CustomerKeyProvider {
  const name = value.toLowerCase().replace(/-/g, "_");
  const found = SHORT[name] ?? CUSTOMER_KEY_PROVIDERS.find((p) => p === name);
  if (!found) throw new Error(`Unknown provider "${value}". Use one of: aws, gcp, azure, vault, https, kmip.`);
  return found;
}

/** `--set name=value`, or `--set name=@file` for certificates. */
export function buildKeyInput(opts: KeyOptions): WorkspaceKeyInput {
  const provider = parseKeyProvider(opts.provider);
  const settings: Record<string, string> = {};
  for (const entry of opts.set ?? []) {
    const at = entry.indexOf("=");
    if (at < 1) throw new Error(`--set needs name=value, got "${entry}".`);
    const value = entry.slice(at + 1);
    settings[entry.slice(0, at)] = value.startsWith("@") ? readFileSync(value.slice(1), "utf8") : value;
  }
  const parsed = WorkspaceKeyInputSchema.safeParse({ provider, externalKeyId: opts.key, settings });
  if (parsed.success) return parsed.data;
  const problems = parsed.error.issues.map((i) => {
    const field = i.path[0] === "externalKeyId" ? "--key" : i.path[1] ? `--set ${String(i.path[1])}` : "--set";
    return `  ${field}: ${i.message}`;
  });
  throw new Error(`${CUSTOMER_KEY_PROVIDER_LABELS[provider]} needs other settings:\n${problems.join("\n")}`);
}

function connect() {
  const cfg = requireProjectConfig();
  return { api: new ApiClient(), base: `${workspaceBase(cfg.workspace)}/encryption` };
}

function print(e: WorkspaceEncryption): void {
  const rows: Array<[string, string | null]> = [
    ["Key", e.provider === "vaultic" ? "managed by Vaultic" : CUSTOMER_KEY_PROVIDER_LABELS[e.provider]],
    ["Status", e.status],
    ["Key ID", e.externalKeyId],
    ...Object.entries(e.settings ?? {}).map(([k, v]): [string, string] => [k, v.includes("\n") ? "(certificate)" : v]),
    ["Last checked", e.lastCheckedAt],
    ["Last rotated", e.rotatedAt],
    ["Error", e.lastError],
  ];
  for (const [label, value] of rows) if (value) console.log(`${label.padEnd(14)}${value}`);
}

export async function encryptionStatusCommand(opts: { json?: boolean }) {
  const { api, base } = connect();
  const e = await api.get<WorkspaceEncryption>(base);
  if (opts.json) console.log(JSON.stringify(e, null, 2));
  else print(e);
}

export async function encryptionSetupCommand(opts: { json?: boolean }) {
  const { api, base } = connect();
  const e = await api.post<WorkspaceEncryption>(`${base}/setup`);
  if (opts.json) {
    console.log(JSON.stringify({ availableProviders: e.availableProviders, ...e.identity }, null, 2));
    return;
  }
  const { identity: id, availableProviders } = e;
  console.log("What your side must trust. Nothing changes until you run `enable`.\n");
  if (availableProviders.includes("aws_kms")) {
    console.log(`AWS\n  Principal    ${id.awsPrincipalArn}\n  External ID  ${id.externalId}\n`);
  }
  if (id.issuer) console.log(`Google Cloud, Azure, Vault, HTTPS\n  Issuer       ${id.issuer}\n  Subject      ${id.subject}\n`);
  console.log(`KMIP client certificate\n${id.kmipClientCert}`);
  console.log("The certificate signing request for the same key is in `--json` (kmipClientCsr).");
}

export async function encryptionVerifyCommand(opts: KeyOptions) {
  const input = buildKeyInput(opts);
  const { api, base } = connect();
  await api.post(`${base}/verify`, input);
  console.log("Vaultic can use this key. Nothing was changed.");
}

export async function encryptionEnableCommand(opts: KeyOptions & { acknowledgeKeyLoss?: boolean }) {
  const input = buildKeyInput(opts);
  if (!opts.acknowledgeKeyLoss) {
    throw new Error(
      "If this key is deleted, the workspace's secrets are lost for good and Vaultic can't recover them.\n" +
        "Add --acknowledge-key-loss to confirm that you understand."
    );
  }
  const { api, base } = connect();
  print(await api.put<WorkspaceEncryption>(base, { ...input, acknowledgeKeyLoss: true }));
}

export async function encryptionDisableCommand(opts: { yes?: boolean }) {
  if (!opts.yes) throw new Error("Vaultic will hold the encryption key again, and disabling your key will no longer lock the secrets. Add --yes to confirm.");
  const { api, base } = connect();
  print(await api.delete<WorkspaceEncryption>(base));
}

export async function encryptionCheckCommand() {
  const { api, base } = connect();
  const e = await api.post<WorkspaceEncryption>(`${base}/check`);
  print(e);
  if (e.lastError) process.exitCode = 1;
}

export async function encryptionRotateCommand() {
  const { api, base } = connect();
  print(await api.post<WorkspaceEncryption>(`${base}/rotate`));
}

export async function encryptionLogCommand(opts: { limit?: string; json?: boolean }) {
  const limit = Number(opts.limit ?? 50);
  if (!Number.isInteger(limit) || limit < 1) throw new Error("--limit must be a positive number.");
  const { api, base } = connect();
  const uses: WorkspaceKeyUse[] = [];
  let cursor: string | null = null;
  do {
    const page: { uses: WorkspaceKeyUse[]; nextCursor: string | null } = await api.get(
      `${base}/uses?limit=${Math.min(200, limit - uses.length)}${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`
    );
    uses.push(...page.uses);
    cursor = page.nextCursor;
  } while (cursor && uses.length < limit);
  if (opts.json) {
    console.log(JSON.stringify(uses, null, 2));
    return;
  }
  if (uses.length === 0) console.log("No calls to your key yet.");
  for (const u of uses) {
    console.log(`${u.at}  ${u.operation.padEnd(7)}  ${u.purpose.padEnd(6)}  ${u.outcome.padEnd(9)}  ${u.durationMs} ms${u.error ? `  ${u.error}` : ""}`);
  }
}

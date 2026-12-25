import { readFileSync, writeFileSync } from "node:fs";
import {
  KMS_KEY_TYPES,
  KMS_MAX_MESSAGE_BYTES,
  type KmsCiphertextResponse,
  type KmsDataKeyResponse,
  type KmsKey,
  type KmsKeyDetail,
  type KmsKeyUsage,
  type KmsPlaintextResponse,
  type KmsSignResponse,
  type KmsVerifyResponse,
} from "../shared/index.js";
import { ApiClient } from "../lib/api.js";
import { workspaceBase } from "../lib/context.js";
import { requireProjectConfig } from "../lib/project-config.js";

/** KMS keys (docs/feature/21-kms.md): the server encrypts and signs, the key never comes here. */

interface Json {
  json?: boolean;
}
interface Io {
  in?: string;
  out?: string;
}
interface WithContext {
  context?: string[];
}

function connect(key?: string) {
  const cfg = requireProjectConfig();
  const base = `${workspaceBase(cfg.workspace)}/kms/keys`;
  return { api: new ApiClient(), url: key === undefined ? base : `${base}/${encodeURIComponent(key)}` };
}

export function parseContext(entries: string[] = []): Record<string, string> {
  const context: Record<string, string> = {};
  for (const entry of entries) {
    const at = entry.indexOf("=");
    if (at < 1) throw new Error(`--context needs name=value, got "${entry}".`);
    context[entry.slice(0, at)] = entry.slice(at + 1);
  }
  return context;
}

export function parseCount(flag: string, value: string): number {
  const n = Number(value);
  if (!Number.isInteger(n) || n < 1) throw new Error(`${flag} must be a positive whole number.`);
  return n;
}

function readInput(file: string | undefined): Buffer {
  if (!file && process.stdin.isTTY) throw new Error("Nothing to read. Pipe the data in, or use --in <file>.");
  return readFileSync(file ?? 0);
}

function readMessage(file: string | undefined): string {
  const data = readInput(file);
  if (data.length > KMS_MAX_MESSAGE_BYTES) {
    throw new Error("The limit is 64 KiB. For more, encrypt locally with a key from `vaultic kms data-key`, or sign a hash of the data.");
  }
  return data.toString("base64");
}

function write(out: string | undefined, data: Buffer | string): void {
  if (out) writeFileSync(out, data, { mode: 0o600 });
  else process.stdout.write(data);
}

function print(k: KmsKeyDetail, opts: Json = {}): void {
  if (opts.json) {
    console.log(JSON.stringify(k, null, 2));
    return;
  }
  const rows: Array<[string, string | null]> = [
    ["Key", k.name],
    ["Type", k.type],
    ["Description", k.description],
    ["State", k.state.replace("_", " ")],
    ["Destroyed on", k.deletionAt],
    ["Version", String(k.currentVersion)],
    ["Min version", k.minVersion > 1 ? String(k.minVersion) : null],
    ["Rotation", k.rotationDays ? `every ${k.rotationDays} days, next ${k.nextRotationAt}` : "by hand"],
    ["Log uses", k.logUses ? "yes" : null],
  ];
  for (const [label, value] of rows) if (value) console.log(`${label.padEnd(14)}${value}`);
  const current = k.versions[0];
  if (current?.publicKeyPem) console.log(`\nPublic key, version ${current.version}\n${current.publicKeyPem.trimEnd()}`);
}

export async function kmsListCommand(opts: Json) {
  const { api, url } = connect();
  const keys = await api.get<KmsKey[]>(url);
  if (opts.json) console.log(JSON.stringify(keys, null, 2));
  else if (keys.length === 0) console.log("No keys yet.");
  else for (const k of keys) console.log(`${k.name.padEnd(24)}  ${k.type.padEnd(12)}  v${String(k.currentVersion).padEnd(4)}  ${k.state.replace("_", " ")}`);
}

export async function kmsCreateCommand(name: string, opts: Json & { type: string; description?: string; rotateEvery?: string; logUses?: boolean }) {
  if (!(KMS_KEY_TYPES as readonly string[]).includes(opts.type)) throw new Error(`Unknown type "${opts.type}". Use one of: ${KMS_KEY_TYPES.join(", ")}.`);
  const rotationDays = opts.rotateEvery ? parseCount("--rotate-every", opts.rotateEvery) : null;
  const { api, url } = connect();
  print(await api.post<KmsKeyDetail>(url, { name, type: opts.type, description: opts.description ?? null, rotationDays, logUses: !!opts.logUses }), opts);
}

export async function kmsShowCommand(key: string, opts: Json) {
  const { api, url } = connect(key);
  print(await api.get<KmsKeyDetail>(url), opts);
}

export interface KmsUpdateOptions extends Json {
  description?: string;
  rotateEvery?: string;
  logUses?: string;
  minVersion?: string;
  enabled?: boolean;
}

export function buildKmsUpdate(opts: KmsUpdateOptions): Record<string, unknown> {
  const body: Record<string, unknown> = {};
  if (opts.description !== undefined) body.description = opts.description || null;
  if (opts.rotateEvery !== undefined) body.rotationDays = opts.rotateEvery === "never" ? null : parseCount("--rotate-every", opts.rotateEvery);
  if (opts.logUses !== undefined) {
    if (opts.logUses !== "on" && opts.logUses !== "off") throw new Error('--log-uses must be "on" or "off".');
    body.logUses = opts.logUses === "on";
  }
  if (opts.minVersion !== undefined) body.minVersion = parseCount("--min-version", opts.minVersion);
  if (opts.enabled !== undefined) body.enabled = opts.enabled;
  if (Object.keys(body).length === 0) throw new Error("Nothing to change. See `vaultic kms update --help`.");
  return body;
}

export async function kmsUpdateCommand(key: string, opts: KmsUpdateOptions) {
  const body = buildKmsUpdate(opts);
  const { api, url } = connect(key);
  print(await api.patch<KmsKeyDetail>(url, body), opts);
}

export async function kmsRotateCommand(key: string, opts: Json) {
  const { api, url } = connect(key);
  print(await api.post<KmsKeyDetail>(`${url}/rotate`), opts);
}

export async function kmsDeleteCommand(key: string, opts: { days: string; yes?: boolean }) {
  const days = parseCount("--days", opts.days);
  if (!opts.yes) {
    throw new Error(
      `"${key}" stops working now, and is destroyed in ${days} days. Whatever is still encrypted with it is then lost for good.\nAdd --yes to confirm.`
    );
  }
  const { api, url } = connect(key);
  print(await api.post<KmsKeyDetail>(`${url}/schedule-deletion`, { days }));
}

export async function kmsCancelDeletionCommand(key: string) {
  const { api, url } = connect(key);
  print(await api.post<KmsKeyDetail>(`${url}/cancel-deletion`));
  console.log("\nThe key is disabled. Run `vaultic kms enable` to use it again.");
}

export async function kmsUsageCommand(key: string, opts: Json & { days: string }) {
  const days = parseCount("--days", opts.days);
  const { api, url } = connect(key);
  const usage = await api.get<KmsKeyUsage[]>(`${url}/usage?days=${days}`);
  if (opts.json) console.log(JSON.stringify(usage, null, 2));
  else if (usage.length === 0) console.log("No calls in this period.");
  else for (const u of usage) console.log(`${u.hour}  ${u.operation.padEnd(8)}  ${String(u.count).padStart(8)}  ${u.actor}${u.failures ? `  (${u.failures} failed)` : ""}`);
}

export async function kmsEncryptCommand(key: string, opts: Io & WithContext) {
  const context = parseContext(opts.context);
  const plaintext = readMessage(opts.in);
  const { api, url } = connect(key);
  const { ciphertext } = await api.post<KmsCiphertextResponse>(`${url}/encrypt`, { plaintext, context });
  write(opts.out, `${ciphertext}\n`);
}

export async function kmsDecryptCommand(key: string, opts: Io & WithContext) {
  const context = parseContext(opts.context);
  const ciphertext = readInput(opts.in).toString("utf8").trim();
  const { api, url } = connect(key);
  const { plaintext } = await api.post<KmsPlaintextResponse>(`${url}/decrypt`, { ciphertext, context });
  write(opts.out, Buffer.from(plaintext, "base64"));
}

export async function kmsRewrapCommand(key: string, opts: Io & WithContext) {
  const context = parseContext(opts.context);
  const ciphertext = readInput(opts.in).toString("utf8").trim();
  const { api, url } = connect(key);
  const moved = await api.post<KmsCiphertextResponse>(`${url}/rewrap`, { ciphertext, context });
  write(opts.out, `${moved.ciphertext}\n`);
}

export async function kmsDataKeyCommand(key: string, opts: WithContext) {
  const context = parseContext(opts.context);
  const { api, url } = connect(key);
  console.log(JSON.stringify(await api.post<KmsDataKeyResponse>(`${url}/data-key`, { context }), null, 2));
}

export async function kmsSignCommand(key: string, opts: Io & { algorithm?: string }) {
  const message = readMessage(opts.in);
  const { api, url } = connect(key);
  const { signature } = await api.post<KmsSignResponse>(`${url}/sign`, { message, algorithm: opts.algorithm });
  write(opts.out, `${signature}\n`);
}

export async function kmsVerifyCommand(key: string, opts: { signature: string; in?: string; algorithm?: string; keyVersion?: string }) {
  const version = opts.keyVersion ? parseCount("--key-version", opts.keyVersion) : undefined;
  const message = readMessage(opts.in);
  const { api, url } = connect(key);
  const r = await api.post<KmsVerifyResponse>(`${url}/verify`, { message, signature: opts.signature.trim(), algorithm: opts.algorithm, version });
  console.log(r.valid ? `Valid (version ${r.version}).` : "Not valid.");
  if (!r.valid) process.exitCode = 1;
}

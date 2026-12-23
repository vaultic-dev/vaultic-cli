import { randomBytes } from "node:crypto";
import { deleteKey, storeKey } from "../lib/keychain.js";
import { expiresAt, formatDuration, listEntries, removeEntries } from "../lib/offline-cache.js";
import { requireProjectConfig } from "../lib/project-config.js";

/** `vaultic cache list`: what is saved for offline use. Never shows values. */
export function cacheListCommand(): void {
  const entries = listEntries();
  if (entries.length === 0) {
    console.log("No offline copies saved.");
    const problem = keychainProblem();
    console.log(
      problem
        ? `None can be saved on this machine: ${problem}.`
        : "They are saved by `vaultic run`, `export` and `secrets substitute` when the workspace allows it (Settings → Security)."
    );
    return;
  }
  const now = Date.now();
  for (const { id, header } of entries) {
    if (!header) {
      console.log(`${id.slice(0, 12)}  unreadable, remove it with \`vaultic cache clear --all\``);
      continue;
    }
    const left = expiresAt(header) - now;
    console.log(
      `${header.workspace}/${header.project}/${header.environment}${folderLabel(header.folder)}  ${header.keyCount} ${header.keyCount === 1 ? "key" : "keys"}  ` +
        `saved ${formatDuration(now - header.createdAt)} ago  ${left > 0 ? `expires in ${formatDuration(left)}` : "expired"}  ` +
        `(profile: ${header.profile}, ${header.serverUrl})`
    );
  }
}

/** " (/db, recursive)" for a copy that isn't just the root folder */
function folderLabel(folder: string | undefined): string {
  if (!folder) return "";
  const q = new URLSearchParams(folder);
  const parts = [q.get("path") ?? "/", q.get("recursive") && "recursive", q.get("flatten") && `flatten=${q.get("flatten")}`];
  return ` (${parts.filter(Boolean).join(", ")})`;
}

function keychainProblem(): string | null {
  const probe = `probe-${randomBytes(8).toString("hex")}`;
  try {
    storeKey(probe, randomBytes(32));
    return null;
  } catch (err) {
    return err instanceof Error ? err.message : String(err);
  } finally {
    deleteKey(probe);
  }
}

/** `vaultic cache clear`: this project's copies, one environment's, or every copy. */
export function cacheClearCommand(opts: { all?: boolean; env?: string }): void {
  if (opts.all && opts.env) throw new Error("Pass either --all or --env, not both.");
  let removed: number;
  if (opts.all) removed = removeEntries();
  else {
    const { workspace, project } = requireProjectConfig();
    removed = removeEntries(
      (h) => h.workspace === workspace && h.project === project && (!opts.env || h.environment === opts.env)
    );
  }
  console.log(`Removed ${removed} offline ${removed === 1 ? "copy" : "copies"}.`);
}

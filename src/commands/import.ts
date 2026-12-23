import { readFileSync, unlinkSync, existsSync } from "node:fs";
import prompts from "prompts";
import { ApiClient } from "../lib/api.js";
import { requireProjectConfig, resolveEnvironment } from "../lib/project-config.js";
import { envBase, resolveFolder } from "../lib/context.js";
import { parseDotenv, flattenAppsettings } from "../lib/formats.js";

export type ImportFormat = "dotenv" | "json" | "appsettings";

export interface ImportOptions {
  env?: string;
  path?: string;
  prefix?: string;
  dryRun?: boolean;
  format?: ImportFormat;
  /** @deprecated use --format json */
  fromJson?: boolean;
  overwrite?: boolean;
  section?: string;
  delimiter?: string;
}

function resolveImportFormat(file: string, opts: ImportOptions): ImportFormat {
  if (opts.format) return opts.format;
  if (opts.fromJson) return "json";
  if (/appsettings(\..+)?\.json$/i.test(file)) return "appsettings";
  if (file.endsWith(".json")) return "json";
  return "dotenv";
}

export async function importCommand(file: string, opts: ImportOptions) {
  const cfg = requireProjectConfig();
  const env = resolveEnvironment(opts.env);
  const folder = resolveFolder(cfg, opts.path);
  const raw = readFileSync(file, "utf8");
  const format = resolveImportFormat(file, opts);
  const secrets =
    format === "dotenv"
      ? parseDotenv(raw)
      : format === "appsettings"
        ? flattenAppsettings(JSON.parse(raw), { section: opts.section, delimiter: opts.delimiter })
        : (JSON.parse(raw) as Record<string, string>);
  const useJson = format !== "dotenv";

  if (Object.keys(secrets).length === 0) {
    console.log("No key/value pairs found to import.");
    return;
  }

  if (opts.dryRun) {
    console.log(`Would import ${Object.keys(secrets).length} keys into "${env}"${folder === "/" ? "" : ` ${folder}`}:`);
    for (const key of Object.keys(secrets)) {
      const finalKey = (opts.prefix ? `${opts.prefix}${key}` : key).toUpperCase();
      console.log(`  ${finalKey}`);
    }
    return;
  }

  const api = new ApiClient();
  const result = await api.post<{ created: string[]; updated: string[]; skipped: string[] }>(
    `${envBase(cfg, env)}/secrets/import`,
    { secrets, prefix: opts.prefix, overwrite: opts.overwrite ?? false, path: folder }
  );

  console.log(`Created: ${result.created.length}, Updated: ${result.updated.length}, Skipped: ${result.skipped.length}`);
  if (result.skipped.length > 0) {
    console.log(`Skipped (already exist, rerun with --overwrite to replace): ${result.skipped.join(", ")}`);
  }

  if (!useJson && existsSync(file) && process.stdout.isTTY) {
    const { del } = await prompts({
      type: "confirm",
      name: "del",
      message: `Delete local ${file} and switch to \`vaultic run\`?`,
      initial: false,
    });
    if (del) {
      unlinkSync(file);
      console.log(`Deleted ${file}. Use \`vaultic run -- <cmd>\` from now on.`);
    }
  }
}

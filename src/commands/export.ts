import { existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import type { ProjectConfig } from "../shared/index.js";
import { ApiClient } from "../lib/api.js";
import { requireProjectConfig, resolveEnvironment } from "../lib/project-config.js";
import { envBase, folderSelection } from "../lib/context.js";
import { EnvironmentSource, parseOfflineMode, type OfflineOptions } from "../lib/environment-source.js";
import {
  renderFile,
  checksum,
  extractChecksum,
  extractAppsettingsChecksum,
  deepMergeAppsettings,
  type ExportFormat,
} from "../lib/formats.js";
import { filterKeys } from "../lib/glob.js";
import { assertNotMounted } from "../lib/mount/state.js";

export interface ExportOptions extends OfflineOptions {
  env?: string;
  format?: ExportFormat;
  /** the output file; the secret folder is `folder` */
  path?: string;
  folder?: string;
  recursive?: boolean;
  flatten?: boolean;
  /** false with `--no-header` */
  header?: boolean;
  check?: boolean;
  /** appsettings format only: namespace every exported secret under one top-level key */
  section?: string;
  /** appsettings format only: section-separator for nested keys (default "__") */
  delimiter?: string;
}

/** ASP.NET Core's own convention for layering `appsettings.{Environment}.json` — only the first
 *  letter is capitalized (matches "development" -> "Development", "production" -> "Production"). */
function pascalCaseEnvironment(env: string): string {
  return env.length > 0 ? env[0].toUpperCase() + env.slice(1) : env;
}

export async function exportCommand(opts: ExportOptions) {
  const cfg = requireProjectConfig();
  const env = resolveEnvironment(opts.env);
  const api = new ApiClient();
  if (opts.check && parseOfflineMode(opts.offline) === "only") throw new Error("--check compares with the server, so it can't be used with --offline=only.");
  const folder = folderSelection(cfg, { ...opts, path: opts.folder });
  const all = opts.check
    ? await api.exportEnvironment(envBase(cfg, env), "status", folder)
    : (await new EnvironmentSource(api, cfg, env, "export", opts, folder).load()).values;

  const exportCfg = cfg.export ?? {};
  const format: ExportFormat = opts.format ?? exportCfg.format ?? "dotenv";
  const include = exportCfg.include ?? ["*"];
  const exclude = exportCfg.exclude ?? [];

  const keys = filterKeys(Object.keys(all), include, exclude);
  const values = Object.fromEntries(keys.map((k) => [k, all[k]]));

  if (format === "appsettings") {
    return exportAppsettings({ opts, exportCfg, env, values, keys });
  }

  const outPath = opts.path ?? exportCfg.path ?? ".env";

  if (opts.check) {
    if (!existsSync(outPath)) {
      throw new Error(`${outPath} does not exist locally. Run \`vaultic export\` or \`vaultic sync\`.`);
    }
    const local = readFileSync(outPath, "utf8");
    const localChecksum = extractChecksum(local);
    const serverChecksum = checksum(values);
    if (localChecksum !== serverChecksum) {
      throw new Error(`${outPath} is stale vs server for environment "${env}". Run \`vaultic sync\`.`);
    }
    console.log(`${outPath} is up to date.`);
    return;
  }

  const content = renderFile(values, format, opts.header !== false);

  // If the caller explicitly asked for a format but didn't give a path, print to
  // stdout so `vaultic export --format json > secrets.json` works as documented.
  if (opts.format && !opts.path) {
    process.stdout.write(content);
    return;
  }

  assertNotMounted(outPath);
  writeFileSync(path.resolve(outPath), content);
  console.error(`Wrote ${keys.length} secrets to ${outPath} (${format}) for environment "${env}"`);
}

interface AppsettingsExportArgs {
  opts: ExportOptions;
  exportCfg: NonNullable<ProjectConfig["export"]>;
  env: string;
  values: Record<string, string>;
  keys: string[];
}

/**
 * `appsettings.json` differs from the other four export formats in two ways that don't fit the
 * generic path above: the default output path is derived from the environment name (not a fixed
 * `.env`), and — because the file is normally a checked-in file the team already partly owns —
 * writing to an existing file means deep-merging into it rather than overwriting it whole. See
 * docs/features/dotnet-appsettings-export.md for the full design.
 */
async function exportAppsettings({ opts, exportCfg, env, values, keys }: AppsettingsExportArgs) {
  const delimiter = opts.delimiter ?? exportCfg.delimiter ?? "__";
  const section = opts.section ?? exportCfg.section;
  const defaultPath = `appsettings.${pascalCaseEnvironment(env)}.json`;
  // exportCfg.path is paired with exportCfg.format in .vaultic.yaml (e.g. `format: dotenv` +
  // `path: .env`) — it's only a valid default here if the config's own format is (or defaults
  // to) appsettings too. Otherwise it's some other format's path (typically ".env"), and reusing
  // it would try to JSON-merge appsettings output into a non-JSON file.
  const configuredPathApplies = exportCfg.format === undefined || exportCfg.format === "appsettings";
  const outPath = opts.path ?? (configuredPathApplies ? exportCfg.path : undefined) ?? defaultPath;

  if (opts.check) {
    if (!existsSync(outPath)) {
      throw new Error(`${outPath} does not exist locally. Run \`vaultic export\` or \`vaultic sync\`.`);
    }
    const local = readFileSync(outPath, "utf8");
    const localChecksum = extractAppsettingsChecksum(local, section);
    const serverChecksum = checksum(values);
    if (localChecksum !== serverChecksum) {
      throw new Error(`${outPath} is stale vs server for environment "${env}". Run \`vaultic sync\`.`);
    }
    console.log(`${outPath} is up to date.`);
    return;
  }

  const content = renderFile(values, "appsettings", opts.header !== false, { delimiter, section });

  // Unlike the generic export path, appsettings always has a sensible default file to write to
  // (appsettings.{Environment}.json, computed above) — there's no bare ".env"-style fallback
  // that only makes sense when the user hasn't asked for a different format. So --format alone
  // (without --path) still writes/merges into that default path rather than printing to stdout.
  const resolvedPath = path.resolve(outPath);
  let merged = false;

  if (existsSync(resolvedPath)) {
    const existingRaw = readFileSync(resolvedPath, "utf8");
    let existing: unknown;
    try {
      existing = JSON.parse(existingRaw);
    } catch (err) {
      throw new Error(
        `${outPath} is not valid JSON, refusing to merge into it: ${err instanceof Error ? err.message : String(err)}`
      );
    }
    if (typeof existing !== "object" || existing === null || Array.isArray(existing)) {
      throw new Error(`${outPath} does not contain a JSON object at its root, refusing to merge into it.`);
    }
    const generated = JSON.parse(content) as Record<string, unknown>;
    const mergedObj = deepMergeAppsettings(existing as Record<string, unknown>, generated);
    writeFileSync(resolvedPath, JSON.stringify(mergedObj, null, 2) + "\n");
    merged = true;
  } else {
    writeFileSync(resolvedPath, content);
  }

  console.error(
    `Wrote ${keys.length} secrets to ${outPath} (appsettings) for environment "${env}"` +
      (merged
        ? " — merged into the existing file (any comments in it were not preserved)"
        : "")
  );
}

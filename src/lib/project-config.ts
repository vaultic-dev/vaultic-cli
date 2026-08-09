import { existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import yaml from "js-yaml";
import { ProjectConfigSchema, type ProjectConfig } from "../shared/index.js";

const CONFIG_FILE = ".vaultic.yaml";
const LOCAL_CONFIG_FILE = ".vaultic.local.yaml";

export function configPath(cwd = process.cwd()): string {
  return path.join(cwd, CONFIG_FILE);
}

export function loadProjectConfig(cwd = process.cwd()): ProjectConfig | null {
  const p = configPath(cwd);
  if (!existsSync(p)) return null;
  const raw = yaml.load(readFileSync(p, "utf8"));
  return ProjectConfigSchema.parse(raw);
}

export function requireProjectConfig(cwd = process.cwd()): ProjectConfig {
  const cfg = loadProjectConfig(cwd);
  if (!cfg) {
    throw new Error(`No ${CONFIG_FILE} found in this directory. Run \`vaultic init\` first.`);
  }
  return cfg;
}

export function writeProjectConfig(config: ProjectConfig, cwd = process.cwd()): void {
  const header = "# .vaultic.yaml — safe to commit, contains no secrets\n";
  writeFileSync(configPath(cwd), header + yaml.dump(config, { noRefs: true }));
}

/** Personal, uncommitted overrides (e.g. preferred default environment). */
export function loadLocalOverrides(cwd = process.cwd()): { default_environment?: string } {
  const p = path.join(cwd, LOCAL_CONFIG_FILE);
  if (!existsSync(p)) return {};
  return (yaml.load(readFileSync(p, "utf8")) as { default_environment?: string }) ?? {};
}

export function resolveEnvironment(cliFlag: string | undefined, cwd = process.cwd()): string {
  if (cliFlag) return cliFlag;
  const local = loadLocalOverrides(cwd);
  if (local.default_environment) return local.default_environment;
  const cfg = requireProjectConfig(cwd);
  return cfg.default_environment;
}

export function ensureGitignoreEntries(entries: string[], cwd = process.cwd()): void {
  const gitignorePath = path.join(cwd, ".gitignore");
  let content = existsSync(gitignorePath) ? readFileSync(gitignorePath, "utf8") : "";
  const existingLines = new Set(content.split("\n").map((l) => l.trim()));
  const toAdd = entries.filter((e) => !existingLines.has(e));
  if (toAdd.length === 0) return;
  if (content.length > 0 && !content.endsWith("\n")) content += "\n";
  content += toAdd.join("\n") + "\n";
  writeFileSync(gitignorePath, content);
}

import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { slugify } from "../../shared/index.js";
import { parseDotenv } from "../../lib/formats.js";
import type { ImportSource, SourceNode } from "../../lib/import-source.js";

export interface EnvFilesSourceOptions {
  /** directory to scan for `.env.*` files, e.g. "./env" */
  dir: string;
  /** every node maps into this Vaultic project (env-files has no native project hierarchy) */
  project: string;
}

/** `.env.production`, `.env.staging.local`, `env/.env.prod` -> environment name is the first
 *  dot-suffix after the base "env" stem. `.env` itself (no suffix) maps to "development", matching
 *  `vaultic init`'s own default. */
function environmentNameFromFilename(filename: string): string | null {
  const match = filename.match(/^\.env(?:\.([A-Za-z0-9_-]+))?(?:\.local)?$/);
  if (!match) return null;
  return match[1] ? match[1] : "development";
}

/** Reads a directory of `.env.*` files — the one source with no network calls and no ambient
 *  credentials to authenticate against, per docs/features/migration-importers.md's source table. */
export class EnvFilesSource implements ImportSource {
  kind = "env-files" as const;
  private dir: string;
  private project: string;

  constructor(opts: EnvFilesSourceOptions) {
    this.dir = opts.dir;
    this.project = opts.project;
  }

  async authenticate(): Promise<{ identity: string }> {
    if (!statSync(this.dir, { throwIfNoEntry: false })?.isDirectory()) {
      throw new Error(`"${this.dir}" is not a directory.`);
    }
    return { identity: `local filesystem (${path.resolve(this.dir)})` };
  }

  async discover(): Promise<SourceNode[]> {
    const nodes: SourceNode[] = [];
    for (const filename of readdirSync(this.dir)) {
      const envName = environmentNameFromFilename(filename);
      if (!envName) continue;
      const filePath = path.join(this.dir, filename);
      if (!statSync(filePath).isFile()) continue;
      const secretCount = Object.keys(parseDotenv(readFileSync(filePath, "utf8"))).length;
      nodes.push({ path: [envName], secretCount, ref: filePath });
    }
    return nodes;
  }

  async fetch(node: SourceNode): Promise<Record<string, string>> {
    return parseDotenv(readFileSync(node.ref as string, "utf8"));
  }

  defaultMap(node: SourceNode): { project: string; environment: string } {
    return { project: this.project, environment: slugify(node.path[0]) };
  }
}

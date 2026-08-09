import { SSMClient, DescribeParametersCommand, GetParametersByPathCommand } from "@aws-sdk/client-ssm";
import { slugify } from "../../shared/index.js";
import { ImportSourceAuthError, withRetry, type ImportSource, type SourceNode } from "../../lib/import-source.js";

export interface AwsSsmSourceOptions {
  region?: string;
  /** root path to scan under, e.g. "/app/" (defaults to "/") */
  rootPath?: string;
  client?: Pick<SSMClient, "send">;
}

/** SSM Parameter Store paths are `/`-delimited by convention, same split as Secrets Manager:
 *  `<project>/<env>/<key>` under the configured root. `DescribeParametersCommand` — same call
 *  the push adapter (integrations/aws-ssm.ts) uses for `listManaged()` — only ever returns
 *  metadata, never values, so `discover()` stays value-free. */
export class AwsSsmSource implements ImportSource {
  kind = "aws-ssm" as const;
  skipped: Array<{ path: string[]; reason: string }> = [];
  private client: Pick<SSMClient, "send">;
  private rootPath: string;

  constructor(opts: AwsSsmSourceOptions = {}) {
    this.client = opts.client ?? new SSMClient({ region: opts.region });
    const root = opts.rootPath ?? "/";
    this.rootPath = root.endsWith("/") ? root : `${root}/`;
  }

  async authenticate(): Promise<{ identity: string }> {
    try {
      await withRetry(() =>
        this.client.send(new DescribeParametersCommand({ ParameterFilters: [{ Key: "Path", Option: "Recursive", Values: [this.rootPath.slice(0, -1) || "/"] }], MaxResults: 1 }))
      );
    } catch (err) {
      const name = (err as { name?: string })?.name ?? "";
      if (/Credential|UnrecognizedClient|AccessDenied|ExpiredToken/i.test(name)) {
        throw new ImportSourceAuthError(
          `AWS rejected the request (${name}). Set AWS_ACCESS_KEY_ID/AWS_SECRET_ACCESS_KEY (or another entry in the SDK's default credential chain) with read access to SSM Parameter Store.`
        );
      }
      throw err;
    }
    return { identity: `AWS SSM Parameter Store (SDK default credential chain, root "${this.rootPath}")` };
  }

  async discover(): Promise<SourceNode[]> {
    const groups = new Map<string, number>();
    let nextToken: string | undefined;
    do {
      const res = await withRetry(() =>
        this.client.send(
          new DescribeParametersCommand({
            NextToken: nextToken,
            ParameterFilters: [{ Key: "Path", Option: "Recursive", Values: [this.rootPath.slice(0, -1) || "/"] }],
          })
        )
      );
      for (const param of res.Parameters ?? []) {
        const name = param.Name;
        if (!name || !name.startsWith(this.rootPath)) continue;
        const segments = name.slice(this.rootPath.length).split("/").filter(Boolean);
        if (segments.length < 3) {
          this.skipped.push({ path: [name], reason: `doesn't match the "<project>/<env>/<key>" naming convention` });
          continue;
        }
        const groupKey = `${segments[0]}/${segments[1]}`;
        groups.set(groupKey, (groups.get(groupKey) ?? 0) + 1);
      }
      nextToken = res.NextToken;
    } while (nextToken);

    return Array.from(groups.entries()).map(([groupKey, count]) => ({ path: groupKey.split("/"), secretCount: count }));
  }

  async fetch(node: SourceNode): Promise<Record<string, string>> {
    const [project, env] = node.path;
    const path = `${this.rootPath}${project}/${env}/`;
    const values: Record<string, string> = {};
    let nextToken: string | undefined;
    do {
      const res = await withRetry(() =>
        this.client.send(
          new GetParametersByPathCommand({ Path: path, Recursive: true, WithDecryption: true, NextToken: nextToken })
        )
      );
      for (const param of res.Parameters ?? []) {
        if (!param.Name) continue;
        const key = param.Name.slice(path.length);
        values[key] = param.Value ?? "";
      }
      nextToken = res.NextToken;
    } while (nextToken);
    return values;
  }

  defaultMap(node: SourceNode): { project: string; environment: string } {
    const [project, env] = node.path;
    return { project: slugify(project), environment: slugify(env) };
  }
}

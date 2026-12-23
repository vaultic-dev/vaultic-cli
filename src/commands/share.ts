import type { ShareLinkCreated } from "../shared/index.js";
import { ApiClient } from "../lib/api.js";
import { requireProjectConfig, resolveEnvironment } from "../lib/project-config.js";
import { envBase, secretRef } from "../lib/context.js";
import { webUrl } from "../lib/web-url.js";

export async function shareCommand(
  keys: string[],
  opts: { env?: string; path?: string; expires?: string; maxViews?: string }
) {
  const cfg = requireProjectConfig();
  const env = resolveEnvironment(opts.env);
  const api = new ApiClient();

  const result = await api.post<ShareLinkCreated>(`${envBase(cfg, env)}/share`, {
    keys: keys.map((key) => secretRef(cfg, env, key, opts.path).name),
    expiresIn: opts.expires,
    maxViews: opts.maxViews ? Number(opts.maxViews) : undefined,
  });

  console.log(`${await webUrl(api)}/share/${result.token}`);
  console.log(`(${result.keys.join(", ")})`);
  const limits: string[] = [];
  if (result.expiresAt) limits.push(`expires ${result.expiresAt}`);
  if (result.maxViews !== null) limits.push(`max ${result.maxViews} view(s)`);
  console.log(limits.length ? `(${limits.join(", ")})` : "");
}

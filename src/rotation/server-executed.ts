import type { ExecuteRotationResponse } from '../shared/index.js';
import type { RotationContext, RotationPlugin, RotationResult } from './types.js';

/**
 * Every rotation provider executes server-side (see types.ts) — the CLI plugin for each one is
 * just a thin POST to `/secrets/:key/rotate/execute` with the provider name and whatever
 * options were passed, relaying back whatever the server returns. This factory is that
 * boilerplate, shared across postgres/mysql/redis/aws-iam/generic-webhook so each provider file
 * only needs to supply its name and `describe()` text.
 */
export function serverExecutedPlugin(
  name: string,
  describe: () => string
): RotationPlugin {
  return {
    name,
    describe,
    async rotate(ctx: RotationContext): Promise<RotationResult> {
      const response = await ctx.api.post<ExecuteRotationResponse>(
        `${ctx.envBase}/secrets/${ctx.key}/rotate/execute`,
        { provider: name, options: ctx.options }
      );
      return { newValue: response.newValue, summary: response.summary };
    },
  };
}

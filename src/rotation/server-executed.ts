import type {
  ExecuteRotationResponse,
  RetireRotationResponse,
} from '../shared/index.js';
import type {
  RetirementResult,
  RotationContext,
  RotationPlugin,
  RotationResult,
} from './types.js';

/**
 * Every rotation provider executes server-side (see types.ts) — the CLI plugin for each one is
 * just a thin POST to `/secrets/:key/rotate/execute` with the provider name and whatever
 * options were passed, relaying back whatever the server returns. This factory is that
 * boilerplate, shared across postgres/mysql/redis/aws-iam/generic-webhook so each provider file
 * only needs to supply its name and `describe()` text.
 *
 * `retire` is the second phase (`vaultic secrets retire`), relayed the same way. It's defined
 * for every provider rather than only the ones that can honour it: which providers those are is
 * the server's knowledge, not something to duplicate in a client that may be older or newer
 * than it, and the server refuses the call with an explanatory 400 for cutover providers.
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
      return {
        newValue: response.newValue,
        summary: response.summary,
        previousCredential: response.previousCredential,
        supportsRetire: response.supportsRetire,
      };
    },
    async retire(ctx: RotationContext): Promise<RetirementResult> {
      const response = await ctx.api.post<RetireRotationResponse>(
        `${ctx.envBase}/secrets/${ctx.key}/rotate/retire`,
        { provider: name, options: ctx.options }
      );
      return { summary: response.summary };
    },
  };
}

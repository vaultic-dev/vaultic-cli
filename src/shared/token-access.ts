import { z } from 'zod';

/** Read/write capability of a machine credential — a `ServiceToken`, or the short-lived token a
 *  workload-identity trust rule mints. Lives in its own module (rather than index.ts alongside
 *  the other enums) purely so `workload-identity.ts` can import it without a circular import
 *  back through index.ts's `export *`. Re-exported from index.ts, so every existing
 *  `import { TokenAccessSchema } from './index.js'` is unaffected. */
export const TokenAccessSchema = z.enum(['read', 'write']);
export type TokenAccess = z.infer<typeof TokenAccessSchema>;

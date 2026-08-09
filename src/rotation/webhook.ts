import { serverExecutedPlugin } from './server-executed.js';

/**
 * The escape hatch for services with no rotation API — executed server-side. See
 * packages/server/src/rotation/webhook.ts.
 */
export const genericWebhookRotationPlugin = serverExecutedPlugin(
  'generic-webhook',
  () =>
    'For services with no rotation API: the server generates a new value (or uses one you ' +
    'supply), HMAC-signs it with the same scheme as outbound webhook deliveries, and POSTs ' +
    '{ secretKey, newValue } to your endpoint, which applies the swap and responds 2xx. ' +
    'Retries with backoff (up to 3 attempts) on failure. ' +
    'Options: --option endpoint=<url> (required), --option secret=<hmac-secret> (recommended), ' +
    '--option newValue=<value> (override the generated value).'
);

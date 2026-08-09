import { serverExecutedPlugin } from './server-executed.js';

/**
 * Cloudflare API token rotation (roll-in-place, `PUT /user/tokens/:id/value`) — executed
 * server-side. See packages/server/src/rotation/cloudflare.ts.
 */
export const cloudflareRotationPlugin = serverExecutedPlugin(
  'cloudflare',
  () =>
    'Rolls a Cloudflare API token to a new value in place (scopes/resources/policies stay the ' +
    "same), executed server-side, self-service (the token authenticates its own roll). Treats " +
    "the secret's current value as JSON: {\"tokenId\":\"...\",\"value\":\"...\"}."
);

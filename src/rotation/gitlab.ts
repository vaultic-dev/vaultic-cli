import { serverExecutedPlugin } from './server-executed.js';

/**
 * GitLab personal access token rotation (`POST /personal_access_tokens/self/rotate`) —
 * executed server-side. See packages/server/src/rotation/gitlab.ts.
 */
export const gitlabRotationPlugin = serverExecutedPlugin(
  'gitlab',
  () =>
    'Rotates a GitLab personal access token, executed server-side, self-service (the token ' +
    "authenticates its own rotate call and gets back a fresh value with the same scopes). " +
    "Treats the secret's current value as the raw PAT. " +
    'Options: --option gitlabUrl=<url> (default https://gitlab.com, for self-hosted instances), ' +
    '--option expiresAt=<YYYY-MM-DD> (optional new expiry).'
);

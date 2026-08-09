/**
 * Provider-assisted rotation plugin interface (spec: "Rotation" -> "Later: provider-assisted
 * rotation plugins"). A plugin knows how to get a *new* credential for a specific external
 * system (a database, a payment provider, a cloud IAM service, ...) and hands back the new
 * secret value for `vaultic secrets rotate` to store.
 *
 * The CLI itself never connects directly to the target external system — every plugin calls
 * the Vaultic API's `/secrets/:key/rotate/execute` endpoint, which performs the rotation
 * server-side (see packages/server/src/rotation/ and this dir's server-executed.ts). That keeps
 * "rotate the credential" and "store the new value" as two separate, independently-testable
 * concerns, and means only the server ever needs network access or credentials to reach the
 * target system — not every machine running the CLI.
 *
 * GitHub fine-grained/classic PAT rotation was considered and deliberately left out: GitHub's
 * API has no endpoint to create a new PAT (only list/revoke), so there's no real "new value" a
 * plugin could produce — see docs/integrations/rotation-providers.mdx.
 */

export interface RotationContext {
  /** the Vaultic secret key being rotated, for error messages */
  key: string;
  /** provider-specific flags passed through from the CLI (e.g. --role, --admin-conn-string) */
  options: Record<string, string | undefined>;
  /** API client for plugins that execute rotation server-side, e.g. postgres */
  api: import('../lib/api.js').ApiClient;
  /** `/workspaces/:ws/projects/:project/environments/:env` base path for the current context */
  envBase: string;
}

export interface RotationResult {
  /** the new value to store as the secret's next version */
  newValue: string;
  /** one-line human-readable description of what was rotated, printed by the CLI */
  summary: string;
}

export interface RotationPlugin {
  /** provider id, as passed to `--provider <name>` */
  name: string;
  /** human-readable description of what this plugin does and what options it accepts */
  describe(): string;
  /** performs the rotation against the external system and returns the new value */
  rotate(ctx: RotationContext): Promise<RotationResult>;
}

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
  /**
   * Whether the pre-rotation credential still authenticates against the target system.
   *
   * `retained` means the grace window is real — consumers that haven't re-read the secret keep
   * working until `vaultic secrets retire` runs. `cutover` means the old credential died with
   * the rotation, so `--grace` only keeps serving something the target already rejects.
   * `undefined` when talking to a server predating two-phase rotation: that's "unknown", not
   * "cutover", so the CLI stays quiet rather than warning wrongly.
   */
  previousCredential?: 'retained' | 'cutover';
  /** whether the server-side provider implements retirement at all */
  supportsRetire?: boolean;
}

export interface RetirementResult {
  /** one-line human-readable description of what was retired, printed by the CLI */
  summary: string;
}

export interface RotationPlugin {
  /** provider id, as passed to `--provider <name>` */
  name: string;
  /** human-readable description of what this plugin does and what options it accepts */
  describe(): string;
  /** performs the rotation against the external system and returns the new value */
  rotate(ctx: RotationContext): Promise<RotationResult>;
  /**
   * Invalidates the credential the pre-rotation value names, once consumers have picked up the
   * new one. Every server-executed plugin can relay this call; whether the provider behind it
   * can actually retire is reported per rotation via `RotationResult.supportsRetire`, and
   * refused server-side otherwise.
   */
  retire?(ctx: RotationContext): Promise<RetirementResult>;
}

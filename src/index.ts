#!/usr/bin/env node
import { createRequire } from 'node:module';
import { Command } from 'commander';
import { initCommand } from './commands/init.js';
import {
  loginCommand,
  logoutCommand,
  whoamiCommand,
  profileListCommand,
  profileUseCommand,
} from './commands/auth.js';
import { runCommand, type RunOptions } from './commands/run.js';
import { mountCommand, type MountCommandOptions } from './commands/mount.js';
import { exportCommand } from './commands/export.js';
import { cacheClearCommand, cacheListCommand } from './commands/cache.js';
import { importCommand, type ImportOptions } from './commands/import.js';
import {
  importSourceCommand,
  isImportSourceKind,
  type ImportSourceOptions,
} from './commands/import-source.js';
import { IMPORT_SOURCE_KINDS, DEFAULT_UNUSED_SECRET_DAYS } from './shared/index.js';
import { statusCommand } from './commands/status.js';
import {
  folderImportsAddCommand,
  folderImportsListCommand,
  folderImportsRemoveCommand,
  foldersCreateCommand,
  foldersDeleteCommand,
  foldersListCommand,
  foldersMoveCommand,
} from './commands/folders.js';
import { DEFAULT_APPSETTINGS_DELIMITER } from './lib/formats.js';
import { syncCommand } from './commands/sync.js';
import {
  agentCreateCommand,
  agentListCommand,
  agentDisableCommand,
  agentSessionStartCommand,
  agentSessionEndCommand,
  agentSessionsListCommand,
} from './commands/agents.js';
import {
  rotationProvidersCommand,
  secretsRotationSetCommand,
  secretsRotationShowCommand,
  secretsRotationUnsetCommand,
  secretsRotationRunCommand,
} from './commands/rotation.js';
import {
  proxyServiceCreateCommand,
  proxyServiceListCommand,
  proxyServiceSetDisabledCommand,
  proxyServiceDeleteCommand,
  agentGrantCommand,
  agentRevokeCommand,
  agentGrantsListCommand,
} from './commands/agent-proxy.js';
import { agentProxyRunCommand } from './commands/agent-proxy-run.js';
import { approvalsListCommand, approvalDecideCommand } from './commands/agent-approvals.js';
import {
  secretsListCommand,
  secretsGetCommand,
  secretsSetCommand,
  secretsDeleteCommand,
  secretsHistoryCommand,
  secretsRollbackCommand,
  secretsRenameCommand,
  secretsOverrideSetCommand,
  secretsOverrideClearCommand,
  secretsRotateCommand,
  secretsRetireCommand,
  secretsSubstituteCommand,
  type SecretsSubstituteOptions,
  secretsSearchByValueCommand,
  secretsValidateCommand,
  secretsNormalizeCommand,
  secretsConsumersCommand,
  secretsDependentsCommand,
  secretsUnusedCommand,
  type SecretsUnusedOptions,
} from './commands/secrets.js';
import { projectsListCommand, projectsCreateCommand, projectsUpdateCommand } from './commands/projects.js';
import {
  envListCommand,
  envCreateCommand,
  envDuplicateCommand,
  envDiffCommand,
  envPromoteCommand,
  envRmCommand,
  envLockCommand,
  envUnlockCommand,
  envProposalsCommand,
  envApproveCommand,
  envRejectCommand,
  envHistoryCommand,
  envSnapshotCreateCommand,
  envSnapshotListCommand,
  envSnapshotRmCommand,
  envRestoreCommand,
  envDiffAtCommand,
} from './commands/env.js';
import {
  dynamicCreateCommand,
  dynamicListCommand,
  dynamicLeaseCommand,
  dynamicLeasesCommand,
  dynamicRenewCommand,
  dynamicRevokeCommand,
} from './commands/dynamic.js';
import {
  tokensCreateCommand,
  tokensListCommand,
  tokensRevokeCommand,
} from './commands/tokens.js';
import {
  accessReviewListCommand,
  accessReviewCreateCommand,
  accessReviewStartCommand,
  accessReviewCompleteCommand,
  accessReviewItemsCommand,
  accessReviewCertifyCommand,
  accessReviewRevokeCommand,
  accessReviewExportCommand,
} from './commands/access-review.js';
import {
  policyListCommand,
  policyShowCommand,
  policyTestCommand,
  policyApplyCommand,
  policyDeleteCommand,
} from './commands/policy.js';
import {
  workloadLoginCommand,
  workloadTestCommand,
  workloadListCommand,
  workloadCreateCommand,
  workloadDeleteCommand,
  workloadRulesListCommand,
  workloadRulesAddCommand,
  workloadRulesRemoveCommand,
} from './commands/workload.js';
import {
  workspaceInviteCommand,
  workspaceInvitesCommand,
  workspaceRevokeInviteCommand,
  workspaceMembersCommand,
  workspaceSetRoleCommand,
  workspaceRemoveMemberCommand,
  workspaceAcceptInviteCommand,
} from './commands/workspace.js';
import {
  encryptionCheckCommand,
  encryptionDisableCommand,
  encryptionEnableCommand,
  encryptionLogCommand,
  encryptionRotateCommand,
  encryptionSetupCommand,
  encryptionStatusCommand,
  encryptionVerifyCommand,
  type KeyOptions,
} from './commands/encryption.js';
import { GENERATOR_KINDS, generateCommand, secretsKeypairCommand } from './commands/generate.js';
import { KEYPAIR_ALGORITHMS, KEYPAIR_FORMATS, KMS_KEY_TYPES } from './shared/index.js';
import {
  kmsCancelDeletionCommand,
  kmsCreateCommand,
  kmsDataKeyCommand,
  kmsDecryptCommand,
  kmsDeleteCommand,
  kmsEncryptCommand,
  kmsListCommand,
  kmsRewrapCommand,
  kmsRotateCommand,
  kmsShowCommand,
  kmsSignCommand,
  kmsUpdateCommand,
  kmsUsageCommand,
  kmsVerifyCommand,
} from './commands/kms.js';
import {
  rolesListCommand,
  rolesShowCommand,
  rolesPermissionsCommand,
  rolesCreateCommand,
  rolesDeleteCommand,
} from './commands/roles.js';
import {
  accessGrantCommand,
  accessListCommand,
  accessRevokeCommand,
  accessRequestCommand,
  accessRequestsCommand,
  accessApproveCommand,
  accessDecideCommand,
  accessExtendCommand,
  accessReviewBreakGlassCommand,
  accessPolicyListCommand,
  accessPolicySetCommand,
  accessPolicyDeleteCommand,
} from './commands/access.js';
import { shareCommand } from './commands/share.js';
import {
  webhooksCreateCommand,
  webhooksListCommand,
  webhooksDeleteCommand,
  webhooksDeliveriesCommand,
} from './commands/webhooks.js';
import {
  auditStreamsListCommand,
  auditStreamsAddCommand,
  auditStreamsTestCommand,
  auditStreamsReplayCommand,
  auditStreamsPauseCommand,
  auditStreamsDeliveriesCommand,
  auditStreamsRemoveCommand,
  type AddStreamOptions,
} from './commands/audit-streams.js';
import {
  pushGithubCommand,
  pushVercelCommand,
  pushAwsSecretsManagerCommand,
  pushAwsSsmCommand,
  pushGcpCommand,
  pushAzureKeyvaultCommand,
} from './commands/push.js';
import {
  gitIntegrationSetupCommand,
  gitIntegrationShowCommand,
  gitIntegrationRemoveCommand,
} from './commands/git-integration.js';
import {
  appsCreateCommand,
  appsListCommand,
  caInitCommand,
  caListCommand,
  caShowCommand,
  certsAcmeFinalizeCommand,
  certsAcmeListCommand,
  certsAcmeShowCommand,
  certsAcmeStartCommand,
  certsFetchCommand,
  certsGetCommand,
  certsImportCommand,
  certsIssueCommand,
  certsListCommand,
  certsRenewCommand,
  certsRevokeCommand,
  profilesCreateCommand,
  profilesListCommand,
} from './commands/certificates.js';
import { ApiError } from './lib/api.js';
import { checkForUpdates } from './lib/update-check.js';

const pkg = createRequire(import.meta.url)('../package.json') as {
  version: string;
};

const program = new Command();
program
  .name('vaultic')
  .description('Vaultic CLI')
  .version(pkg.version)
  // Without this, `--version` anywhere on the line prints the CLI's version, so
  // `secrets rollback KEY --version 1` never ran.
  .enablePositionalOptions();

program
  .command('init')
  .description(
    'Initialize this directory as a Vaultic project (writes .vaultic.yaml)'
  )
  .action(wrap(initCommand));

program
  .command('login')
  .description(
    'Log in via your browser (default), with email/password, or by pasting a token with --token'
  )
  .option(
    '--token <token>',
    'paste a session or service token instead of logging in interactively'
  )
  .option('--server <url>', 'Vaultic server URL')
  .option('--email <email>', 'email (non-interactive; skips the browser flow)')
  .option(
    '--password <password>',
    'password (non-interactive; skips the browser flow)'
  )
  .option(
    '--no-browser',
    'skip opening a browser; prompt for email/password instead'
  )
  .option(
    '--otp <code>',
    'two-factor code (or recovery code) for --email/--password login on an account with 2FA on'
  )
  .option(
    '--profile <name>',
    'save under a named profile (e.g. separate work/personal accounts) and switch to it'
  )
  .option(
    '--workload',
    "authenticate with the runtime's own OIDC identity (GitHub Actions, Kubernetes, GitLab CI) — no static token"
  )
  .option(
    '--provider <slug>',
    'workload identity provider to exchange against (with --workload; or set $VAULTIC_WORKLOAD_PROVIDER)'
  )
  .option('--workspace <slug>', 'workspace slug (with --workload, when addressing a provider by name)')
  .option('--audience <aud>', 'audience to request from the runtime (with --workload; default "vaultic")')
  .action(
    wrap((opts: Parameters<typeof loginCommand>[0] & Parameters<typeof workloadLoginCommand>[0] & { workload?: boolean }) =>
      // Split here rather than inside loginCommand: the two flows share only --server/--profile,
      // and everything else (browser, email/password, token paste) is meaningless for a workload.
      opts.workload ? workloadLoginCommand(opts) : loginCommand(opts)
    )
  );

program
  .command('logout')
  .description('Clear stored credentials')
  .option(
    '--profile <name>',
    'log out of a specific profile instead of the active one'
  )
  .action(wrap(logoutCommand));
program
  .command('whoami')
  .description('Show the current logged-in user')
  .option(
    '--profile <name>',
    'check a specific profile instead of the active one'
  )
  .action(wrap(whoamiCommand));

const profile = program
  .command('profile')
  .description('Manage saved login profiles (multiple accounts/servers)');
profile
  .command('list')
  .description('List saved profiles')
  .action(wrap(profileListCommand));
profile
  .command('use')
  .argument('<name>', 'profile name to switch to')
  .description('Switch the active profile (no re-login needed)')
  .action(wrap(profileUseCommand));

const OFFLINE_FLAG = [
  '--offline <mode>',
  'auto: use the encrypted offline copy if the server is unreachable (default); never: fail instead; only: never contact the server (or set $VAULTIC_OFFLINE)',
] as const;
const NO_CACHE_WRITE_FLAG = ['--no-cache-write', "don't save or renew the offline copy"] as const;

// docs/features/14-folders.md. `--folder` on the commands where --path already means a file or a
// cloud path (export, push) and those that go with them.
const PATH_FLAG = ['--path <folder>', 'folder inside the environment, e.g. /db (default: `path:` in .vaultic.yaml, or /)'] as const;
const FOLDER_FLAG = ['--folder <folder>', PATH_FLAG[1]] as const;
const RECURSIVE_FLAG = ['--recursive', "include every folder below it; fails if two folders hold the same key"] as const;
const FLATTEN_FLAG = ['--flatten', 'prefix keys with their folder: /db/HOST becomes DB__HOST'] as const;

program
  .command('run')
  .description('Inject secrets as env vars and run a command')
  .option('-e, --env <environment>', 'environment to use')
  .option(...PATH_FLAG)
  .option(...RECURSIVE_FLAG)
  .option(...FLATTEN_FLAG)
  .option(
    '--watch',
    'poll for secret changes and restart the subprocess when they change'
  )
  .option(
    '--poll-interval <ms>',
    'watch poll interval in milliseconds (default 2000)'
  )
  .option(
    '-c, --command <command>',
    'shell command string to run, supports chaining with &&, ||, ; (alternative to `-- <command>`)'
  )
  .option(
    '--mount [path]',
    'also serve the secrets as a file at this path, from memory, never written to disk (repeatable; default: .vaultic.yaml mount.path or .env)',
    // commander stores plain `true` for a bare --mount instead of calling this
    (value: string, previous?: string[] | true) => [...(previous === true ? [''] : (previous ?? [])), value]
  )
  .option('--mount-format <format>', 'dotenv|json|yaml|shell (default: from the file extension)')
  .option('--mount-max-reads <n>', 'remove the mount after this many reads')
  .option('--mount-only', "don't also inject the secrets as env vars")
  .option('--mount-backend <backend>', 'pipe (default) or fuse (needs FUSE and the koffi package; experimental on macOS and Windows)')
  .option('--restart-on-change', 'with --mount and --watch: restart the subprocess too, not just update the mount')
  .option('--replace', 'with --mount: delete a plaintext file already at the path')
  .option(...OFFLINE_FLAG)
  .option(...NO_CACHE_WRITE_FLAG)
  .allowUnknownOption()
  .argument('[command...]', 'command to run, after --')
  .action(
    wrap((commandParts: string[], opts: RunOptions) =>
      runCommand(commandParts, opts)
    )
  );

program
  .command('mount')
  .description('Serve secrets as a file from memory until interrupted; nothing is written to disk')
  .argument('[paths...]', 'files to mount (default: .vaultic.yaml mount.path or .env)')
  .option('-e, --env <environment>', 'environment to use')
  .option(...PATH_FLAG)
  .option(...RECURSIVE_FLAG)
  .option(...FLATTEN_FLAG)
  .option('--format <format>', 'dotenv|json|yaml|shell (default: from the file extension)')
  .option('--max-reads <n>', 'remove the mount after this many reads')
  .option('--ttl <duration>', 'unmount after this long, e.g. 30m or 8h')
  .option('--watch', 'poll for secret changes and update the mounted content')
  .option('--poll-interval <ms>', 'watch poll interval in milliseconds (default 2000)')
  .option('--backend <backend>', 'pipe (default) or fuse (needs FUSE and the koffi package; experimental on macOS and Windows)')
  .option('--replace', 'delete a plaintext file already at the path')
  .option('--status', "list this project's mounts")
  .option('--unmount', 'remove the given mounts, or all of them')
  .action(wrap((paths: string[], opts: MountCommandOptions) => mountCommand(paths, opts)));

program
  .command('export')
  .description('Generate a local secrets file from the server')
  .option('-e, --env <environment>', 'environment to use')
  .option(...FOLDER_FLAG)
  .option(...RECURSIVE_FLAG)
  .option(...FLATTEN_FLAG)
  .option('--format <format>', 'dotenv | json | yaml | shell | appsettings')
  .option('--path <path>', 'output file path')
  .option('--no-header', 'omit the generated-by header/checksum')
  .option('--check', 'fail if the local file is stale vs the server (CI mode)')
  .option(
    '--section <path>',
    'appsettings only: namespace exported secrets under one top-level key'
  )
  .option(
    '--delimiter <sep>',
    `appsettings only: section-separator for nested keys (default "${DEFAULT_APPSETTINGS_DELIMITER}")`
  )
  .option(...OFFLINE_FLAG)
  .option(...NO_CACHE_WRITE_FLAG)
  .action(wrap(exportCommand));

const cache = program
  .command('cache')
  .description('Manage the encrypted copies kept for when the server is unreachable');
cache
  .command('list')
  .description('Show saved copies: scope, key count, age and expiry (never values)')
  .action(wrap(cacheListCommand));
cache
  .command('clear')
  .description("Delete this project's saved copies")
  .option('-e, --env <environment>', "only this environment's")
  .option('--all', 'every copy on this machine')
  .action(wrap(cacheClearCommand));

program
  .command('import')
  .description(
    'Import an existing .env/JSON/appsettings.json file, or migrate in from another secrets manager ' +
      `(${IMPORT_SOURCE_KINDS.join(', ')})`
  )
  .argument('<file-or-source>', 'path to a file, or a source name (see description)')
  .option('-e, --env <environment>', 'environment to import into (file import), or force every location into this environment (source import)')
  .option('--path <folder>', 'folder to import into, created if missing (default: `path:` in .vaultic.yaml, or /)')
  .option('--prefix <prefix>', 'prefix to prepend to every imported key')
  .option('--dry-run', 'file import only: show what would be created/changed without writing')
  .option(
    '--format <format>',
    'file import only: dotenv | json | appsettings (default: inferred from filename)'
  )
  .option('--from-json', 'deprecated, use --format json')
  .option('--overwrite', 'overwrite existing keys instead of skipping them')
  .option(
    '--section <path>',
    'appsettings only: read secrets from under this top-level key'
  )
  .option(
    '--delimiter <sep>',
    `appsettings only: section-separator for nested keys (default "${DEFAULT_APPSETTINGS_DELIMITER}")`
  )
  // ---- source-import only (vaultic import <source>) ----
  .option('--workspace <slug>', 'source import: workspace to import into (defaults to .vaultic.yaml)')
  .option('--apply', 'source import: actually write (default is a dry run)')
  .option('--map <file>', 'source import: JSON file of explicit "path/segments": {project,environment} overrides')
  .option('--project <slug>', 'source import: force every discovered location into this Vaultic project')
  .option('--strip-prefix <prefix>', 'source import: strip this prefix off every source key before renaming')
  .option('--json', 'source import: machine-readable plan/result output')
  .option('--concurrency <n>', 'source import: bounded parallel fetch (default 4)')
  .option('--vault-mount <mount>', 'vault only: the KV mount, e.g. "secret"')
  .option('--vault-path <path>', 'vault only: path prefix within the mount to scan')
  .option('--kv-version <1|2>', 'vault only: KV engine version (required, not auto-detected)')
  .option('--ssm-path <path>', 'aws-ssm only: root path to scan (default "/")')
  .option('--region <region>', 'aws-secrets-manager/aws-ssm only: AWS region')
  .option('--gcp-project <id>', 'gcp only: the GCP project ID to scan')
  .option('--vault <name-or-url>', 'azure-keyvault only: vault name or full vault URL')
  .option('--dir <path>', 'env-files only: directory to scan for .env.* files (default "./env")')
  .action(
    wrap((fileOrSource: string, opts: ImportOptions & ImportSourceOptions) =>
      isImportSourceKind(fileOrSource) ? importSourceCommand(fileOrSource, opts) : importCommand(fileOrSource, opts)
    )
  );

program
  .command('status')
  .description('Compare local secrets file vs the server')
  .option('-e, --env <environment>')
  .option(...FOLDER_FLAG)
  .option(...RECURSIVE_FLAG)
  .option(...FLATTEN_FLAG)
  .action(wrap(statusCommand));
program
  .command('sync')
  .description(
    'Pull server -> regenerate local secrets file (runs post_sync hook)'
  )
  .option('-e, --env <environment>')
  .option(...FOLDER_FLAG)
  .option(...RECURSIVE_FLAG)
  .option(...FLATTEN_FLAG)
  .action(wrap(syncCommand));

const KINDS = GENERATOR_KINDS.join(', ');
const GENERATE_FLAG = ['--generate [kind]', `have the server generate the value, without showing it: ${KINDS} (default: password)`] as const;
const REGENERATE_FLAG = ['--generate [kind]', `have the server generate the new value: ${KINDS} (default: same rules as last time)`] as const;
const LENGTH_FLAG = ['--length <n>', 'with --generate password or alnum: number of characters (default 32)'] as const;
const BYTES_FLAG = ['--bytes <n>', 'with --generate hex, base64 or base64url: number of random bytes (default 32)'] as const;
const EXCLUDE_FLAG = ['--exclude <chars>', 'with --generate password: characters never to use, e.g. "O0Il1"'] as const;
const NO_SYMBOLS_FLAG = ['--no-symbols', 'with --generate password: letters and digits only'] as const;

program
  .command('generate')
  .description('Print a random value made on this machine; nothing is stored or sent')
  .argument('[kind]', KINDS, 'password')
  .option('--length <n>', 'password, alnum: number of characters (default 32)')
  .option('--bytes <n>', 'hex, base64, base64url: number of random bytes (default 32)')
  .option('--exclude <chars>', 'password: characters never to use, e.g. "O0Il1"')
  .option('--no-symbols', 'password: letters and digits only')
  .action(wrap(generateCommand));

const secrets = program.command('secrets').description('Manage secrets');
secrets
  .command('list')
  .option('-e, --env <environment>')
  .option(...PATH_FLAG)
  .option('--recursive', 'include every folder below it')
  .option('--reveal', 'show real values instead of masked')
  .option('--json', 'machine-readable output')
  .action(wrap(secretsListCommand));
secrets
  .command('get')
  .argument('<key>')
  .option('-e, --env <environment>')
  .option(...PATH_FLAG)
  .option('--reveal', 'show the real value instead of masked')
  .option('--json', 'machine-readable output')
  .option(
    '--previous',
    "fetch the pre-rotation value instead of the current one (see 'secrets rotate')"
  )
  .action(wrap(secretsGetCommand));
secrets
  .command('set')
  .argument('<key>')
  .argument(
    '[value]',
    "value, or '-' to read from stdin; omit entirely to prompt interactively in a TTY, read " +
      'piped stdin in a non-TTY, or (with --expires-*/--remind-every) update metadata only'
  )
  .option('-e, --env <environment>')
  .option(...PATH_FLAG)
  .option('--from-file <path>', 'read the value from a file')
  .option(...GENERATE_FLAG)
  .option(...LENGTH_FLAG)
  .option(...BYTES_FLAG)
  .option(...EXCLUDE_FLAG)
  .option(...NO_SYMBOLS_FLAG)
  .option(
    '--expires-in <duration>',
    'set an expiry relative to now, e.g. "90d", "12h"'
  )
  .option(
    '--expires-at <date>',
    'set an absolute expiry date (ISO or any Date-parseable string)'
  )
  .option(
    '--remind-every <duration>',
    'set a rotation-reminder cadence, e.g. "30d"'
  )
  .option('--clear-expiry', "remove this secret's expiry date")
  .option('--clear-remind', "remove this secret's rotation reminder")
  .option(
    '--visibility <tier>',
    'masked (default) | unmasked (always shown, no reveal) | restricted (never revealable by a ' +
      'logged-in session — only service tokens; see docs/features/secret-visibility.md)'
  )
  .option(
    '--type <type>',
    'content validator type (e.g. string, url, database-url, json, jwt, pem-certificate, ' +
      'pem-private-key, ssh-private-key, email, integer, boolean, uuid, hex) — see ' +
      'docs/features/secret-value-validators.md'
  )
  .option('--enforce', 'block writes that fail this type\'s validation instead of only warning')
  .option('--clear-type', 'reset the type back to string (no content validation)')
  .action(wrap(secretsSetCommand));
secrets
  .command('delete')
  .argument('<key>')
  .option('-e, --env <environment>')
  .option(...PATH_FLAG)
  .option('--yes', 'skip the blast-radius confirmation prompt (for CI)')
  .action(wrap(secretsDeleteCommand));
secrets
  .command('history')
  .argument('<key>')
  .option('-e, --env <environment>')
  .option(...PATH_FLAG)
  .option('--reveal')
  .action(wrap(secretsHistoryCommand));
secrets
  .command('rollback')
  .argument('<key>')
  .requiredOption('--version <version>')
  .option('-e, --env <environment>')
  .option(...PATH_FLAG)
  .action(wrap(secretsRollbackCommand));
secrets
  .command('rename')
  .description('Rename a secret, or move it to another folder with --new-path')
  .argument('<oldKey>')
  .argument('[newKey]', 'omit to only move it')
  .option('--new-path <folder>', 'move it to this folder')
  .option('-e, --env <environment>')
  .option(...PATH_FLAG)
  .action(wrap(secretsRenameCommand));
secrets
  .command('rotate')
  .description(
    "Set a new value, keeping the old one fetchable via 'secrets get KEY --previous'"
  )
  .argument('<key>')
  .argument(
    '[value]',
    "new value, or '-' to read from stdin (omit entirely when using --provider)"
  )
  .option('-e, --env <environment>')
  .option(...PATH_FLAG)
  .option('--from-file <path>', 'read the new value from a file')
  .option(...REGENERATE_FLAG)
  .option(...LENGTH_FLAG)
  .option(...BYTES_FLAG)
  .option(...EXCLUDE_FLAG)
  .option(...NO_SYMBOLS_FLAG)
  .option(
    '--grace <duration>',
    'how long the previous value stays fetchable, e.g. "1h", "30m" (omit for no limit)'
  )
  .option(
    '--provider <name>',
    'have a rotation plugin compute the new value (see `rotation-providers`)'
  )
  .option(
    '--role <role>',
    '[postgres/mysql/redis] role/user to rotate (defaults to the connection string\'s user)'
  )
  .option(
    '--admin-conn-string <url>',
    '[postgres/mysql/redis] connect with different credentials than the value being rotated'
  )
  .option(
    '--new-password <password>',
    '[postgres/mysql/redis] use this password instead of a random one'
  )
  .option(
    '--option <key=value>',
    'extra provider-specific option (repeatable), e.g. --option host=% or --option endpoint=https://...',
    (val: string, prev: Record<string, string>) => {
      const idx = val.indexOf('=');
      if (idx === -1) throw new Error(`--option expects key=value, got "${val}"`);
      prev[val.slice(0, idx)] = val.slice(idx + 1);
      return prev;
    },
    {} as Record<string, string>
  )
  .option('--yes', 'skip the blast-radius confirmation prompt (for CI)')
  .action(wrap(secretsRotateCommand));

secrets
  .command('keypair')
  .description('Generate a key pair on the server and store it as two secrets; prints the public key')
  .argument('<privateKey>', 'key to store the private key under')
  .argument('<publicKey>', 'key to store the public key under')
  .option('-e, --env <environment>')
  .option(...PATH_FLAG)
  .option('--algorithm <name>', KEYPAIR_ALGORITHMS.join(' | '), 'ed25519')
  .option('--format <format>', KEYPAIR_FORMATS.join(' | '), 'pem')
  .option('--rotate', 'replace both existing secrets; the previous pair stays fetchable with --previous')
  .option('--grace <duration>', 'with --rotate: how long the previous pair stays fetchable, e.g. "1h"')
  .option('--visibility <tier>', 'of the private key: masked (default) | unmasked | restricted')
  .option('--expires-in <duration>', 'set an expiry relative to now, e.g. "90d"')
  .option('--expires-at <date>', 'set an absolute expiry date')
  .option('--remind-every <duration>', 'set a rotation-reminder cadence, e.g. "30d"')
  .option('--tag <tag>', 'tag both secrets (repeatable)', (t: string, all: string[]) => [...all, t], [] as string[])
  .action(wrap(secretsKeypairCommand));

secrets
  .command('retire')
  .description(
    'Invalidate the pre-rotation credential, once every consumer has the new value'
  )
  .argument('<key>')
  .option('-e, --env <environment>')
  .option(...PATH_FLAG)
  .requiredOption(
    '--provider <name>',
    'the provider the secret was rotated with (must match)'
  )
  .option(
    '--force',
    "retire even though a known consumer hasn't confirmed the new value yet"
  )
  .option(
    '--role <role>',
    '[postgres/mysql/redis] role/user that was rotated (must match the rotation)'
  )
  .option(
    '--admin-conn-string <url>',
    '[postgres/mysql/redis] connect with different credentials than the value being retired'
  )
  .option(
    '--option <key=value>',
    'extra provider-specific option (repeatable), must match the rotation',
    (val: string, prev: Record<string, string>) => {
      const idx = val.indexOf('=');
      if (idx === -1) throw new Error(`--option expects key=value, got "${val}"`);
      prev[val.slice(0, idx)] = val.slice(idx + 1);
      return prev;
    },
    {} as Record<string, string>
  )
  .action(wrap(secretsRetireCommand));

secrets
  .command('consumers')
  .description('Every distinct actor that has read or revealed this secret')
  .argument('<key>')
  .option('-e, --env <environment>')
  .option(...PATH_FLAG)
  .option('--json', 'machine-readable output')
  .action(wrap(secretsConsumersCommand));
secrets
  .command('dependents')
  .description(
    'Every secret elsewhere in the workspace whose value transitively references this one'
  )
  .argument('<key>')
  .option('-e, --env <environment>')
  .option(...PATH_FLAG)
  .option('--json', 'machine-readable output')
  .action(wrap(secretsDependentsCommand));
secrets
  .command('unused')
  .description('Secrets nobody has read in --days (workspace-wide)')
  .option('--days <n>', `default ${DEFAULT_UNUSED_SECRET_DAYS}`)
  .option('--json', 'machine-readable output')
  .option('--delete', 'move every listed secret to trash')
  .option('--yes', 'skip the confirmation prompt when using --delete (for CI)')
  .action(wrap((opts: SecretsUnusedOptions) => secretsUnusedCommand(opts)));

program
  .command('rotation-providers')
  .description("List the server's rotation providers, their value formats and options")
  .option('--json', 'machine-readable output (the full catalog)')
  .action(wrap(rotationProvidersCommand));

const collectOption = (val: string, prev: Record<string, string>) => {
  const idx = val.indexOf('=');
  if (idx === -1) throw new Error(`--option expects key=value, got "${val}"`);
  prev[val.slice(0, idx)] = val.slice(idx + 1);
  return prev;
};

const rotation = secrets
  .command('rotation')
  .description('Store how a secret is rotated: provider, options and schedule');
rotation
  .command('set')
  .description('Create or replace the rotation config of a secret')
  .argument('<key>')
  .option('-e, --env <environment>')
  .option(...PATH_FLAG)
  .requiredOption('--provider <name>', 'rotation provider (see `rotation-providers`)')
  .option(
    '--option <key=value>',
    'provider option (repeatable). Credentials: =@stdin or =@file:<path>. Omitted credentials keep their stored value',
    collectOption,
    {} as Record<string, string>
  )
  .option('--every <interval>', 'rotate on a schedule, e.g. "45m", "12h", "30d" (omit for manual only)')
  .option('--auto-retire', 'retire the previous credential automatically after --grace')
  .option('--grace <duration>', 'wait before the automatic retire, e.g. "1h" (default 1h)')
  .option('--acknowledge-cutover', 'schedule a provider that cuts the old credential over (causes downtime)')
  .option('--json', 'machine-readable output')
  .action(wrap(secretsRotationSetCommand));
rotation
  .command('show')
  .argument('<key>')
  .option('-e, --env <environment>')
  .option(...PATH_FLAG)
  .option('--json', 'machine-readable output')
  .action(wrap(secretsRotationShowCommand));
rotation
  .command('unset')
  .description('Remove the rotation config and its stored credentials')
  .argument('<key>')
  .option('-e, --env <environment>')
  .option(...PATH_FLAG)
  .action(wrap(secretsRotationUnsetCommand));
rotation
  .command('run')
  .description('Rotate now with the stored config (execute, store, schedule retire)')
  .argument('<key>')
  .option('-e, --env <environment>')
  .option(...PATH_FLAG)
  .option('--json', 'machine-readable output')
  .action(wrap(secretsRotationRunCommand));

const override = secrets
  .command('override')
  .description('Manage your personal, server-side value overrides');
override
  .command('set')
  .argument('<key>')
  .argument('[value]', "value, or '-' to read from stdin")
  .option('-e, --env <environment>')
  .option(...PATH_FLAG)
  .option('--from-file <path>', 'read the value from a file')
  .action(wrap(secretsOverrideSetCommand));
override
  .command('clear')
  .argument('<key>')
  .option('-e, --env <environment>')
  .option(...PATH_FLAG)
  .action(wrap(secretsOverrideClearCommand));

secrets
  .command('substitute')
  .description(
    'Render a template file (or stdin), substituting {{.SECRET_NAME}} placeholders with secret values'
  )
  .argument('[template]', 'template file path; omit to read from stdin')
  .option('-e, --env <environment>', 'environment to use')
  .option(...PATH_FLAG)
  .option(...RECURSIVE_FLAG)
  .option(...FLATTEN_FLAG)
  .option(
    '-o, --output <path>',
    'write rendered output to a file instead of stdout'
  )
  .option(...OFFLINE_FLAG)
  .option(...NO_CACHE_WRITE_FLAG)
  .action(
    wrap((template: string | undefined, opts: SecretsSubstituteOptions) =>
      secretsSubstituteCommand(template, opts)
    )
  );
secrets
  .command('search-by-value')
  .description(
    'Find which secrets in this workspace (any project/environment) currently hold an exact value'
  )
  .argument('[value]', "value to search for, or '-' to read from stdin")
  .option('--from-file <path>', 'read the value to search for from a file')
  .option('--json', 'machine-readable output')
  .action(wrap(secretsSearchByValueCommand));
secrets
  .command('validate')
  .description(
    'Report content-validation issues for every secret in an environment against its own declared ' +
      'type — see docs/features/secret-value-validators.md. The adoption entry point: run it ' +
      'against an existing environment to find trailing-whitespace/test-key-in-prod problems ' +
      'already sitting there.'
  )
  .option('-e, --env <environment>')
  .option('--json', 'machine-readable output')
  .action(wrap(secretsValidateCommand));
secrets
  .command('normalize')
  .description("Apply a safe auto-fix to a secret's value and write a new version")
  .argument('<key>')
  .requiredOption('--fix <kind>', 'trim | normalize_newlines | strip_bom')
  .option('-e, --env <environment>')
  .option(...PATH_FLAG)
  .action(wrap((key: string, opts: { env?: string; fix: string }) => secretsNormalizeCommand(key, opts)));

const projects = program
  .command('projects')
  .description('List and manage projects (folders are a display grouping only: the slug never changes)');
projects
  .command('list')
  .description('List projects with their folder')
  .option('--folder <path>', 'only this folder and its sub-folders ("" = ungrouped)')
  .option('--workspace <slug>', 'workspace (defaults to .vaultic.yaml)')
  .option('--json', 'output JSON')
  .action(wrap(projectsListCommand));
projects
  .command('create')
  .argument('<slug>')
  .option('--name <name>', 'display name (defaults to the slug)')
  .option('--folder <path>', 'display folder, e.g. "team/backend" (max 3 levels)')
  .option('--workspace <slug>', 'workspace (defaults to .vaultic.yaml)')
  .action(wrap(projectsCreateCommand));
projects
  .command('update')
  .argument('<slug>')
  .option('--name <name>', 'new display name')
  .option('--folder <path>', 'move to this folder; "" clears it')
  .option('--workspace <slug>', 'workspace (defaults to .vaultic.yaml)')
  .action(wrap(projectsUpdateCommand));

const folders = program.command('folders').description('Manage folders inside an environment');
folders
  .command('list')
  .argument('[folder]', 'list the folders in this one (default: `path:` in .vaultic.yaml, or /)')
  .option('-e, --env <environment>')
  .option('--recursive', 'include every level below')
  .option('--json', 'machine-readable output')
  .action(wrap(foldersListCommand));
folders
  .command('create')
  .argument('<folder>', 'e.g. /services/billing; missing parents are created')
  .option('-e, --env <environment>')
  .option('--description <text>')
  .action(wrap(foldersCreateCommand));
folders
  .command('move')
  .description('Move or rename a folder with everything in it')
  .argument('<folder>')
  .argument('<newFolder>', 'its full new path')
  .option('-e, --env <environment>')
  .action(wrap(foldersMoveCommand));
folders
  .command('delete')
  .description('Delete a folder and move its secrets to the trash')
  .argument('<folder>')
  .option('-e, --env <environment>')
  .option('--yes', 'skip the confirmation prompt')
  .action(wrap(foldersDeleteCommand));
const folderImports = folders
  .command('imports')
  .description("Link another folder's secrets into a folder; its own secrets win over imported ones");
folderImports
  .command('list')
  .argument('[folder]')
  .option('-e, --env <environment>')
  .option('--json', 'machine-readable output')
  .action(wrap(folderImportsListCommand));
folderImports
  .command('add')
  .argument('<folder>', 'the folder that gets the secrets')
  .argument('<source>', 'environment and folder to link, e.g. staging:/db, or staging for its root folder')
  .option('-e, --env <environment>')
  .action(wrap(folderImportsAddCommand));
folderImports
  .command('remove')
  .argument('<id>', 'import id (see `folders imports list`)')
  .option('-e, --env <environment>')
  .action(wrap(folderImportsRemoveCommand));

const env = program.command('env').description('Manage environments');
env.command('list').action(wrap(envListCommand));
env
  .command('create')
  .argument('<slug>')
  .option(
    '--inherits <environment>',
    'inherit unset keys from this environment'
  )
  .option(
    '--ephemeral',
    'flag as an ephemeral/preview environment (needs --ttl-days or --expires-at)'
  )
  .option('--ttl-days <days>', 'auto-expire this many days from now')
  .option('--expires-at <iso>', 'auto-expire at this exact ISO timestamp')
  .action(wrap(envCreateCommand));
env
  .command('duplicate')
  .argument('<source>')
  .argument('<target>')
  .option('--keys-only', 'copy keys only, values left blank')
  .option('--link', 'link mode: inherit from source instead of copying values')
  .action(wrap(envDuplicateCommand));
env
  .command('diff')
  .description('Diff two environments, or one environment now vs a past time/snapshot (--at/--snapshot)')
  .argument('<from>')
  .argument('[to]')
  .option('--reveal')
  .option('--path <folder>', 'only this folder and everything below it (default: every folder)')
  .option('--at <time>', 'compare <from> now with its state at this ISO time (or "2h" ago)')
  .option('--snapshot <id>', 'compare <from> now with this snapshot')
  .option('--recursive', 'with --at/--snapshot: include child sandboxes')
  .action(
    wrap((from: string, to: string | undefined, opts: { reveal?: boolean; path?: string; at?: string; snapshot?: string; recursive?: boolean }) => {
      if ((opts.at || opts.snapshot) && opts.path !== undefined) throw new Error("--path can't be combined with --at/--snapshot.");
      if (opts.at || opts.snapshot) return envDiffAtCommand(from, opts);
      if (!to) throw new Error('Give <to>, or --at/--snapshot to compare with the past.');
      return envDiffCommand(from, to, opts);
    })
  );
env
  .command('history')
  .description("Change feed for an environment's secrets")
  .argument('<env>')
  .option('--since <duration|iso>', 'e.g. 24h, 7d, or an ISO time')
  .option('--limit <n>', 'max entries (default 200)')
  .option('--recursive', 'include child sandboxes')
  .action(wrap(envHistoryCommand));
const snapshot = env.command('snapshot').description('Named point-in-time snapshots of an environment');
snapshot
  .command('create')
  .argument('<env>')
  .option('--name <name>')
  .option('--include-children', 'also capture child sandboxes')
  .action(wrap(envSnapshotCreateCommand));
snapshot.command('list').argument('<env>').action(wrap(envSnapshotListCommand));
snapshot.command('rm').argument('<env>').argument('<id>').action(wrap(envSnapshotRmCommand));
env
  .command('restore')
  .description('Restore an environment to a past time or snapshot (prints a preview and asks first)')
  .argument('<env>')
  .option('--at <time>', 'ISO time, e.g. "2026-12-01T14:02Z", or relative "2h" ago')
  .option('--snapshot <id>', 'snapshot id (see `vaultic env snapshot list`)')
  .option('--keys <A,B>', 'restore only these keys')
  .option('--remove-added', 'trash keys created after that point (default: keep them)')
  .option('--recursive', 'also restore child sandboxes')
  .option('--allow-pre-rotation', 'allow bringing back values a later rotation replaced')
  .option('--dry-run', 'print the preview only')
  .option('--yes', 'skip the confirmation prompt')
  .action(wrap(envRestoreCommand));
env
  .command('promote')
  .argument('<from>')
  .argument('<to>')
  .option('--path <folder>', 'only this folder and everything below it (default: every folder)')
  .option('--yes', 'skip the confirmation prompt')
  .action(wrap(envPromoteCommand));
env
  .command('rm')
  .argument('<slug>')
  .description(
    "Delete a sandbox environment (base environments and environments with children can't be deleted)"
  )
  .option('--yes', 'skip the confirmation prompt')
  .action(wrap(envRmCommand));
env.command('lock').argument('<slug>').action(wrap(envLockCommand));
env.command('unlock').argument('<slug>').action(wrap(envUnlockCommand));
env
  .command('proposals')
  .argument('<slug>')
  .option('--status <status>', 'pending | approved | rejected', 'pending')
  .action(wrap(envProposalsCommand));
env
  .command('approve')
  .argument('<slug>')
  .argument('<proposalId>')
  .action(wrap(envApproveCommand));
env
  .command('reject')
  .argument('<slug>')
  .argument('<proposalId>')
  .action(wrap(envRejectCommand));

const workspace = program
  .command('workspace')
  .description('Manage workspace members, invites and the encryption key');
workspace
  .command('invite')
  .argument('<email>')
  .option(
    '-r, --role <role>',
    '"admin" | "developer" | "read-only"',
    'developer'
  )
  .action(
    wrap(
      (email: string, opts: { role?: 'admin' | 'developer' | 'read-only' }) =>
        workspaceInviteCommand(email, opts)
    )
  );
workspace
  .command('invites')
  .description('List pending invites')
  .action(wrap(workspaceInvitesCommand));
workspace
  .command('revoke-invite')
  .argument('<inviteId>')
  .action(wrap(workspaceRevokeInviteCommand));
workspace
  .command('members')
  .description('List workspace members')
  .action(wrap(workspaceMembersCommand));
workspace
  .command('set-role')
  .argument('<email>')
  .argument('[role]', '"owner" | "admin" | "developer" | "read-only"')
  .option('--custom <role>', 'assign a workspace custom role (name or id) to a developer/read-only member')
  .option('--clear-custom', 'remove the member\'s custom role')
  .action(
    wrap(
      (
        email: string,
        role: 'owner' | 'admin' | 'developer' | 'read-only' | undefined,
        opts: { custom?: string; clearCustom?: boolean }
      ) => workspaceSetRoleCommand(email, role, opts)
    )
  );
const encryption = workspace
  .command('encryption')
  .description("The workspace's encryption key, and using your own (owners only)");
encryption
  .command('status')
  .option('--json')
  .description('Show which key protects the workspace')
  .action(wrap(encryptionStatusCommand));
encryption
  .command('setup')
  .option('--json')
  .description('Show what your AWS, Google Cloud, Azure, Vault, endpoint or key manager must trust')
  .action(wrap(encryptionSetupCommand));
const keyOptions = (cmd: Command) =>
  cmd
    .requiredOption('--provider <provider>', 'aws | gcp | azure | vault | https | kmip')
    .requiredOption('--key <id>', 'key ARN, resource name, URL or identifier')
    .option(
      '--set <name=value>',
      'aws: roleArn; gcp: workloadIdentityProvider; azure: tenantId, clientId; vault: address, role, transitMount, authMount, namespace, caCert; https: caCert; kmip: host, port, caCert, clientCert. Use name=@file for certificates (repeatable)',
      (val: string, prev: string[]) => [...prev, val],
      [] as string[]
    );
keyOptions(encryption.command('verify'))
  .description('Test a key without changing anything')
  .action(wrap((opts: KeyOptions) => encryptionVerifyCommand(opts)));
keyOptions(encryption.command('enable'))
  .option('--acknowledge-key-loss', "confirm that a deleted key can't be recovered")
  .description('Encrypt the workspace with your key, or switch to another key (Enterprise plan)')
  .action(wrap((opts: KeyOptions & { acknowledgeKeyLoss?: boolean }) => encryptionEnableCommand(opts)));
encryption
  .command('disable')
  .option('--yes')
  .description('Go back to a key managed by Vaultic')
  .action(wrap(encryptionDisableCommand));
encryption
  .command('check')
  .description('Check now whether Vaultic can use your key')
  .action(wrap(encryptionCheckCommand));
encryption
  .command('rotate')
  .description('Replace the workspace key and encrypt every value again (Enterprise plan)')
  .action(wrap(encryptionRotateCommand));
encryption
  .command('log')
  .option('--limit <n>', 'number of entries', '50')
  .option('--json')
  .description('Every call Vaultic made to your key in the last 90 days')
  .action(wrap(encryptionLogCommand));
const roles = workspace
  .command('roles')
  .description('Custom roles: named permission sets (docs/feature/08-custom-roles.md)');
roles.command('list').description('List built-in and custom roles').action(wrap(rolesListCommand));
roles
  .command('show')
  .argument('<role>', 'custom role name or id, or a built-in role')
  .description('Show a role\'s permissions')
  .action(wrap(rolesShowCommand));
roles
  .command('permissions')
  .description('List every permission, its dependencies, and your own')
  .action(wrap(rolesPermissionsCommand));
roles
  .command('create')
  .requiredOption('--name <name>')
  .option('--scope <scope>', '"project" (assigned on access grants) | "workspace" (assigned to members)', 'project')
  .option('--perm <permissions>', 'comma-separated permissions (repeatable)', (val: string, prev: string[]) => [...prev, val], [] as string[])
  .option('--description <text>')
  .description('Create a custom role (Team plan)')
  .action(
    wrap((opts: { name: string; scope?: 'project' | 'workspace'; perm: string[]; description?: string }) =>
      rolesCreateCommand(opts)
    )
  );
roles
  .command('delete')
  .argument('<role>', 'custom role name or id')
  .description('Delete an unassigned custom role')
  .action(wrap(rolesDeleteCommand));
workspace
  .command('remove-member')
  .argument('<email>')
  .action(wrap(workspaceRemoveMemberCommand));
workspace
  .command('accept-invite')
  .argument('<token>')
  .description('Redeem an invite link as the currently logged-in user')
  .action(wrap(workspaceAcceptInviteCommand));

const access = program
  .command('access')
  .description(
    'Manage access grants and time-bound access requests for the current project'
  );
access
  .command('grant')
  .argument('<email>')
  .option('-r, --role <role>', '"developer" | "read-only"', 'developer')
  .option('--custom-role <role>', 'grant a project custom role (name or id) instead of --role')
  .option(
    '-e, --env <environment>',
    'scope the grant to a single environment (default: whole project)'
  )
  .option('--path <folder>', 'with --env: only this folder and everything below it (Team plan)')
  .option('--expires <duration>', 'make it temporary, e.g. "8h", "2d" (default: permanent)')
  .action(
    wrap(
      (
        email: string,
        opts: { role?: 'developer' | 'read-only'; customRole?: string; env?: string; path?: string; expires?: string }
      ) => accessGrantCommand(email, opts)
    )
  );
access
  .command('list')
  .description('List access grants for the current project')
  .action(wrap(accessListCommand));
access
  .command('revoke')
  .argument('<grantId>')
  .action(wrap(accessRevokeCommand));

// Time-bound access requests (docs/feature/05-time-bound-access-requests.md)
access
  .command('request')
  .description('Ask for temporary access to the current project or one environment')
  .option('-e, --env <environment>', 'one environment (default: whole project)')
  .option('-r, --role <role>', '"developer" | "read-only"', 'developer')
  .option('-d, --duration <duration>', 'e.g. "4h", "90m", "2d" (default: the scope\'s default, 8h)')
  .option('--reason <text>', 'justification, e.g. an incident id')
  .option('--break-glass', 'self-approve now, if the scope\'s policy allows it (reviewed afterwards)')
  .action(wrap(accessRequestCommand));
access
  .command('requests')
  .description('List access requests you made or can decide')
  .option('--pending', 'only pending requests')
  .option('--mine', 'only requests you made')
  .option('--review', 'only break-glass requests waiting for review')
  .action(wrap(accessRequestsCommand));
access
  .command('approve')
  .argument('<requestId>')
  .option('-d, --duration <duration>', 'grant a shorter duration than requested')
  .option('--note <text>')
  .action(wrap(accessApproveCommand));
access
  .command('deny')
  .argument('<requestId>')
  .option('--note <text>')
  .action(wrap((id: string, opts: { note?: string }) => accessDecideCommand(id, 'deny', opts)));
access
  .command('cancel')
  .description('Cancel your own pending request')
  .argument('<requestId>')
  .action(wrap((id: string) => accessDecideCommand(id, 'cancel')));
access
  .command('end')
  .description('End approved access early (yours, or as an approver)')
  .argument('<requestId>')
  .option('--note <text>')
  .action(wrap((id: string, opts: { note?: string }) => accessDecideCommand(id, 'revoke', opts)));
access
  .command('extend')
  .description('Ask for more time on approved access (needs approval)')
  .argument('<requestId>')
  .requiredOption('-d, --duration <duration>', 'extra time, e.g. "2h"')
  .option('--reason <text>')
  .action(wrap(accessExtendCommand));
access
  .command('review')
  .description('Review a break-glass request (acknowledge, or --revoke to end it)')
  .argument('<requestId>')
  .option('--revoke', 'end the access as part of the review')
  .option('--note <text>')
  .action(wrap(accessReviewBreakGlassCommand));
const accessPolicy = access
  .command('policy')
  .description('Access request policies for the current project (admin)');
accessPolicy.command('list').action(wrap(accessPolicyListCommand));
accessPolicy
  .command('set')
  .description('Create or replace the policy for the project or one environment')
  .option('-e, --env <environment>', 'one environment (default: whole project)')
  .option('--max <duration>', 'longest grant a request may ask for, e.g. "8h" (default 7d)')
  .option('--approvals <n>', 'approvals needed (default 1)')
  .option('--approver <email...>', 'named approvers (default: any admin/owner)')
  .option('--no-justification', 'do not require a reason')
  .option('--break-glass', 'allow break-glass self-approval')
  .option('--revoke-share-links', 'revoke share links created during the window when it ends')
  .action(wrap(accessPolicySetCommand));
accessPolicy.command('delete').argument('<policyId>').action(wrap(accessPolicyDeleteCommand));

const collect = (value: string, previous: string[]) => [...previous, value];

const kms = program
  .command('kms')
  .description("Keys that encrypt and sign your applications' data");
kms.command('list').option('--json').description('List keys').action(wrap(kmsListCommand));
kms
  .command('create')
  .argument('<key>', 'lower-case letters, digits and "-"')
  .option('--type <type>', KMS_KEY_TYPES.join(' | '), 'aes-256-gcm')
  .option('--description <text>')
  .option('--rotate-every <days>', 'make a new version automatically')
  .option('--log-uses', 'write every use to the audit log')
  .option('--json')
  .description('Create a key')
  .action(wrap(kmsCreateCommand));
kms.command('show').argument('<key>').option('--json').description("Show a key's versions and public keys").action(wrap(kmsShowCommand));
kms
  .command('update')
  .argument('<key>')
  .option('--description <text>')
  .option('--rotate-every <days>', 'days, or "never"')
  .option('--log-uses <on|off>')
  .option('--min-version <n>', 'older versions no longer decrypt or verify')
  .option('--json')
  .description("Change a key's settings")
  .action(wrap(kmsUpdateCommand));
kms.command('enable').argument('<key>').action(wrap((key: string) => kmsUpdateCommand(key, { enabled: true })));
kms.command('disable').argument('<key>').action(wrap((key: string) => kmsUpdateCommand(key, { enabled: false })));
kms.command('rotate').argument('<key>').option('--json').description('Add a version; older ones keep decrypting and verifying').action(wrap(kmsRotateCommand));
kms
  .command('delete')
  .argument('<key>')
  .option('--days <n>', 'wait this long before destroying the key, 7 to 30', '30')
  .option('--yes', 'confirm')
  .description('Stop the key now and destroy it after a wait')
  .action(wrap(kmsDeleteCommand));
kms.command('cancel-deletion').argument('<key>').action(wrap(kmsCancelDeletionCommand));
kms.command('usage').argument('<key>').option('--days <n>', '1 to 90', '7').option('--json').description('Who used the key, per hour').action(wrap(kmsUsageCommand));

const kmsIo = (cmd: Command) =>
  cmd
    .argument('<key>')
    .option('--in <file>', 'read from a file instead of stdin')
    .option('--out <file>', 'write to a file instead of stdout');
const kmsContext = (cmd: Command) => cmd.option('--context <name=value>', 'must be the same on decrypt (repeatable)', collect, [] as string[]);
kmsContext(kmsIo(kms.command('encrypt'))).description('Encrypt up to 64 KiB').action(wrap(kmsEncryptCommand));
kmsContext(kmsIo(kms.command('decrypt'))).description('Decrypt what `encrypt` or `data-key` returned').action(wrap(kmsDecryptCommand));
kmsContext(kmsIo(kms.command('rewrap'))).description('Move a ciphertext to the newest key version').action(wrap(kmsRewrapCommand));
kmsContext(kms.command('data-key').argument('<key>')).description('Get a new 256-bit key, in the clear and encrypted, as JSON').action(wrap(kmsDataKeyCommand));
kmsIo(kms.command('sign'))
  .option('--algorithm <name>', 'HS256 | EdDSA | ES256 | PS256 | RS256')
  .description('Sign up to 64 KiB; prints the signature as base64')
  .action(wrap(kmsSignCommand));
kms
  .command('verify')
  .argument('<key>')
  .requiredOption('--signature <base64>')
  .option('--in <file>', 'read the message from a file instead of stdin')
  .option('--algorithm <name>')
  .option('--key-version <n>', 'the version that signed (default: try all)')
  .description('Check a signature; exits 1 when it is not valid')
  .action(wrap(kmsVerifyCommand));

const tokens = program.command('tokens').description('Manage service tokens');
tokens
  .command('create')
  .argument('<name>')
  .option('-e, --env <environment>', 'scope to a single environment')
  .option('--path <folder>', 'with --env: only this folder and everything below it (Team plan)')
  .option('--read-only', 'read-only token (default is read/write)')
  .option('--expires <days>', 'e.g. "90d"')
  .option('--kms <key:operation>', 'let the token use a KMS key, e.g. "orders:encrypt" or "orders:*" (repeatable). No access to secrets unless you add --secrets', collect, [] as string[])
  .option('--secrets', 'with --kms: also give access to the project\'s secrets')
  .action(wrap(tokensCreateCommand));
tokens.command('list').action(wrap(tokensListCommand));
tokens
  .command('revoke')
  .argument('<tokenId>')
  .action(wrap(tokensRevokeCommand));

const dynamic = program
  .command('dynamic')
  .description('Dynamic secrets: short-lived, per-lease database/cloud credentials');
dynamic
  .command('create')
  .description('Create a dynamic secret (admin). Root credential is read as JSON from stdin.')
  .argument('<key>')
  .requiredOption('--provider <provider>', 'postgres | aws-sts-assume-role')
  .requiredOption('--settings-file <path>', 'JSON provider settings (e.g. host/port/database/grants, or roleArn/region)')
  .option('--root-from-stdin', 'read the root credential JSON from stdin')
  .option('--default-ttl <duration>', 'e.g. "1h" (default 1h)')
  .option('--max-ttl <duration>', 'e.g. "24h" (default 24h, capped by the provider)')
  .option('--max-leases <n>', 'cap on simultaneously active leases')
  .option('-e, --env <environment>', 'environment to use')
  .action(wrap(dynamicCreateCommand));
dynamic
  .command('list')
  .description('List dynamic secrets in an environment')
  .option('-e, --env <environment>', 'environment to use')
  .option('--json', 'output JSON')
  .action(wrap(dynamicListCommand));
dynamic
  .command('lease')
  .description('Issue a fresh credential (shown once)')
  .argument('<key>')
  .option('--ttl <duration>', 'e.g. "30m" (default: the dynamic secret\'s default TTL)')
  .option('--consumer <label>', 'self-reported consumer label shown in the lease list')
  .option('--format <format>', 'env | json', 'env')
  .option('-e, --env <environment>', 'environment to use')
  .action(wrap(dynamicLeaseCommand));
dynamic
  .command('leases')
  .description('List leases (admins see all; others see their own)')
  .argument('<key>')
  .option('--all', 'include revoked and expired leases')
  .option('--json', 'output JSON')
  .option('-e, --env <environment>', 'environment to use')
  .action(wrap(dynamicLeasesCommand));
dynamic
  .command('renew')
  .argument('<leaseId>')
  .option('--increment <duration>', 'extend to now + this (default: the default TTL), capped at the max TTL')
  .option('-e, --env <environment>', 'environment to use')
  .action(wrap(dynamicRenewCommand));
dynamic
  .command('revoke')
  .argument('<leaseId>')
  .option('-e, --env <environment>', 'environment to use')
  .action(wrap(dynamicRevokeCommand));

const agent = program
  .command('agent')
  .description('Manage registered agent identities and their sessions (docs/features/agent-credential-brokering.md)');
agent
  .command('create')
  .argument('<name>')
  .requiredOption('--owner <email>', 'the human accountable for this agent')
  .option('-p, --project <slug>', 'scope to a single project')
  .option('-e, --env <environment>', 'scope to a single environment (requires --project)')
  .option('--write', 'write access (default is read-only)')
  .option('--keys <patterns...>', 'key allowlist globs, e.g. DEPLOY_*, or with folders /db/* and /billing/**')
  .option('--max-session <duration>', 'ceiling on a session\'s duration, e.g. "30m" (default 1h)')
  .option('--max-actions <n>', 'ceiling on a session\'s action count (default 500)')
  .option('--require-approval', "first use of each proxied service / revealed secret, per session, needs a workspace admin's approval (see `agent approvals`)")
  .option('--secretless', 'secretless-only: may use proxied services but can never read secret values')
  .action(wrap(agentCreateCommand));
agent.command('list').action(wrap(agentListCommand));
agent
  .command('disable')
  .argument('<name>')
  .description('Disable an agent — immediately invalidates its active sessions')
  .action(wrap(agentDisableCommand));
agent
  .command('sessions')
  .argument('<name>')
  .description('List an agent\'s sessions (active and recent history)')
  .action(wrap(agentSessionsListCommand));
const agentSession = agent.command('session').description('Start or end an agent session');
agentSession
  .command('start')
  .argument('<agent>')
  .option('--purpose <text>', 'shown in the sessions panel')
  .option('--duration <duration>', 'e.g. "15m" — clamped to the agent\'s configured ceiling')
  .option('-p, --project <slug>', 'narrow the agent\'s standing scope for this session')
  .option('-e, --env <environment>', 'narrow the agent\'s standing scope for this session')
  .option('--keys <patterns...>', 'narrow the agent\'s key allowlist for this session')
  .option('--services <names...>', 'narrow to these proxied services for this session')
  .option('--secretless', 'this session can never read secret values (proxy only)')
  .action(wrap(agentSessionStartCommand));
const proxyService = agent
  .command('proxy-service')
  .description('Services agents may call through Vaultic without seeing the credential (docs/feature/02-secretless-agent-proxy.md)');
proxyService
  .command('create')
  .argument('<name>')
  .requiredOption('--secret <key>', 'existing secret key holding the credential')
  .requiredOption('-e, --env <environment>', 'environment the secret is resolved in')
  .requiredOption('--host <hosts...>', 'allowed hosts, e.g. api.stripe.com or *.example.com')
  .option('-p, --project <slug>', 'project (defaults to the linked project)')
  .option('--header <spec>', 'inject as a header, e.g. "Authorization: Bearer {{value}}"')
  .option('--basic', 'inject as HTTP Basic auth (the secret is the username unless --username-key is set)')
  .option('--username-key <key>', 'with --basic: secret key holding the username')
  .option('--query-param <name>', 'inject as a query-string parameter')
  .option('--oauth-token-url <url>', 'OAuth2 client-credentials: the secret is the client secret; Vaultic fetches and caches the access token (host must be in --host)')
  .option('--oauth-client-id-key <key>', 'with --oauth-token-url: secret key holding the client id')
  .option('--oauth-scope <scope>', 'with --oauth-token-url: scope to request')
  .option('--dynamic-header <spec...>', 'dynamic secret: set a header from the lease, e.g. "Authorization: Bearer {{token}}" (--secret names the dynamic secret)')
  .option('--dynamic-basic <fields>', 'dynamic secret: HTTP Basic from lease fields, "usernameField:passwordField"')
  .option('--dynamic-ttl <seconds>', 'dynamic secret: requested lease lifetime (60-3600)')
  .option('--method <methods>', 'comma-separated allowed methods, e.g. GET,POST (default: all)')
  .option('--path <globs...>', "allowed path globs, e.g. '/v1/*' (* = one segment, ** = any; default: all)")
  .option('--via-gateway', "call from the environment's Gateway (private-network targets); fails if none is assigned")
  .option('--no-scrub', 'do not redact the credential from responses')
  .option('--max-response <bytes>', 'response size cap in bytes (default 1 MiB)')
  .action(wrap(proxyServiceCreateCommand));
proxyService.command('list').action(wrap(proxyServiceListCommand));
proxyService
  .command('disable')
  .argument('<name>')
  .action(wrap((name: string) => proxyServiceSetDisabledCommand(name, true)));
proxyService
  .command('enable')
  .argument('<name>')
  .action(wrap((name: string) => proxyServiceSetDisabledCommand(name, false)));
proxyService.command('delete').argument('<name>').action(wrap(proxyServiceDeleteCommand));
const agentApprovals = agent.command('approvals').description('First-use approvals for agents created with --require-approval');
agentApprovals
  .command('list')
  .option('--all', 'include approved and denied requests')
  .action(wrap(approvalsListCommand));
agentApprovals.command('approve').argument('<id>').action(wrap((id: string) => approvalDecideCommand(id, 'approve')));
agentApprovals.command('deny').argument('<id>').action(wrap((id: string) => approvalDecideCommand(id, 'deny')));
agent
  .command('grant')
  .argument('<agent>')
  .argument('<service>')
  .description('Let an agent use a proxied service')
  .action(wrap(agentGrantCommand));
agent
  .command('revoke')
  .argument('<agent>')
  .argument('<service>')
  .description("Revoke an agent's access to a proxied service")
  .action(wrap(agentRevokeCommand));
agent
  .command('grants')
  .argument('<agent>')
  .description("List an agent's proxied-service grants")
  .action(wrap(agentGrantsListCommand));
agentSession
  .command('end')
  .argument('<agent>')
  .argument('<sessionId>')
  .action(wrap(agentSessionEndCommand));

const accessReview = program
  .command('access-review')
  .description('Manage access review campaigns (docs/features/access-review-campaigns.md)');
accessReview.command('list').description('List campaigns').action(wrap(accessReviewListCommand));
accessReview
  .command('create')
  .description('Create a new DRAFT campaign')
  .requiredOption('--name <name>', 'e.g. "Q3 2026"')
  .option('--project <slug>', 'narrow to a project (repeatable; omit for the whole workspace)', (val, prev: string[]) => [...prev, val], [])
  .option('--due <date>', 'ISO date, e.g. 2026-09-30')
  .option('--recurrence <recurrence>', '"quarterly" or "annually" — recreates the campaign automatically once it completes')
  .action(wrap((opts: { name: string; project: string[]; due?: string; recurrence?: 'quarterly' | 'annually' }) =>
    accessReviewCreateCommand({ name: opts.name, project: opts.project, due: opts.due, recurrence: opts.recurrence })
  ));
accessReview
  .command('start')
  .argument('<campaignId>')
  .description('Start a DRAFT campaign — notifies every assigned reviewer')
  .action(wrap(accessReviewStartCommand));
accessReview
  .command('complete')
  .argument('<campaignId>')
  .description('Force-complete an ACTIVE campaign; items still PENDING stay PENDING in the record')
  .action(wrap(accessReviewCompleteCommand));
accessReview
  .command('items')
  .argument('<campaignId>')
  .option('--mine', 'only items assigned to you')
  .action(wrap((campaignId: string, opts: { mine?: boolean }) => accessReviewItemsCommand(campaignId, opts)));
accessReview
  .command('certify')
  .argument('<campaignId>')
  .argument('<itemId>')
  .option('--note <note>')
  .action(wrap((campaignId: string, itemId: string, opts: { note?: string }) =>
    accessReviewCertifyCommand(campaignId, itemId, opts)
  ));
accessReview
  .command('revoke')
  .argument('<campaignId>')
  .argument('<itemId>')
  .option('--note <note>')
  .action(wrap((campaignId: string, itemId: string, opts: { note?: string }) =>
    accessReviewRevokeCommand(campaignId, itemId, opts)
  ));
accessReview
  .command('export')
  .argument('<campaignId>')
  .option('--format <format>', '"csv" or "json"', 'csv')
  .action(wrap((campaignId: string, opts: { format?: 'csv' | 'json' }) =>
    accessReviewExportCommand(campaignId, opts)
  ));

const policy = program
  .command('policy')
  .description('Manage Policy-as-Code guardrails (docs/features/Implemented/policy-as-code.md)');
policy.command('list').description('List policies').action(wrap(policyListCommand));
policy
  .command('show')
  .argument('<idOrName>')
  .description('Show one policy as YAML')
  .action(wrap(policyShowCommand));
policy
  .command('test')
  .description('Report every current violation of the workspace\'s enabled policies')
  .option('--policy <file>', 'dry-run a not-yet-created policy file instead')
  .option('--project <slug>', 'scope override for --policy (falls back to the file\'s own projectSlug)')
  .option('--environment <slug>', 'scope override for --policy (falls back to the file\'s own environmentSlug)')
  .option('--path <folder>', 'scope override for --policy (falls back to the file\'s own folderPath)')
  .action(wrap((opts: { policy?: string; project?: string; environment?: string; path?: string }) => policyTestCommand(opts)));
policy
  .command('apply')
  .argument('<file>', 'YAML file with a top-level "policies:" list')
  .description('Reconcile a declarative policy set — plan, confirm, apply (like `vaultic push`)')
  .option('-y, --yes', 'skip the confirmation prompt')
  .action(wrap((file: string, opts: { yes?: boolean }) => policyApplyCommand(file, opts)));
policy
  .command('delete')
  .argument('<idOrName>')
  .description('Delete a policy')
  .action(wrap(policyDeleteCommand));

// `wi` alias because the full name is a mouthful to type in a terminal but the wrong thing to
// abbreviate in docs.
const workload = program
  .command('workload-identity')
  .alias('wi')
  .description(
    'Federate a CI/runtime OIDC identity instead of a static token (GitHub Actions, Kubernetes, GitLab CI)'
  );
workload
  .command('list')
  .description('List this workspace\'s workload identity providers')
  .option('--json', 'machine-readable output')
  .action(wrap(workloadListCommand));
workload
  .command('create')
  .argument('<name>')
  .option(
    '--kind <kind>',
    'github-actions | kubernetes | gitlab-ci | generic-oidc (default: github-actions)'
  )
  .option('--issuer <url>', 'OIDC issuer URL (required unless the kind has a fixed issuer)')
  .option('--audience <aud>', 'required `aud` claim (default "vaultic")')
  .option('--jwks-uri <url>', 'explicit JWKS endpoint (default: discover from the issuer)')
  .option(
    '--jwks-file <path>',
    "paste the issuer's JWKS inline, for clusters whose discovery endpoint the server can't reach"
  )
  .action(wrap(workloadCreateCommand));
workload
  .command('delete')
  .argument('<provider>', 'provider slug, id, or name')
  .action(wrap(workloadDeleteCommand));
workload
  .command('test')
  .description(
    'Report which trust rule the ambient OIDC token would match, minting nothing (exits non-zero on no match)'
  )
  .option('--provider <slug>')
  .option('--workspace <slug>')
  .option('--audience <aud>')
  .option('--server <url>')
  .option('--token <file>', 'read the OIDC token from a file ("-" for stdin) instead of detecting it')
  .option('--json', 'machine-readable output')
  .action(wrap(workloadTestCommand));

const workloadRules = workload
  .command('rules')
  .description('Manage a provider\'s trust rules (evaluated in creation order; first match wins)');
workloadRules
  .command('list', { isDefault: true })
  .argument('<provider>', 'provider slug, id, or name')
  .option('--json', 'machine-readable output')
  .action(wrap(workloadRulesListCommand));
workloadRules
  .command('add')
  .argument('<provider>', 'provider slug, id, or name')
  .argument('<name>')
  .option(
    '--claim <predicate...>',
    'claim predicate: "repository=acme/api" (exact), "ref~=refs/heads/*" (glob), "ref@=a,b" (one of)'
  )
  .option('-p, --project <slug>', 'scope to a project (defaults to this directory\'s project)')
  .option('-e, --env <environment>', 'scope to a single environment')
  .option('--path <folder>', 'with --env: only this folder and everything below it (Team plan)')
  .option('--read-only', 'read-only (default is read/write)')
  .option('--ttl <duration>', 'lifetime of minted tokens, e.g. "900", "15m", "1h" (default 15m)')
  .action(wrap(workloadRulesAddCommand));
workloadRules
  .command('remove')
  .argument('<provider>', 'provider slug, id, or name')
  .argument('<rule>', 'rule name or id')
  .action(wrap(workloadRulesRemoveCommand));

const ca = program
  .command('ca')
  .description("Manage the workspace's internal certificate authorities");
ca.command('init')
  .option('--name <name>', 'CA name (defaults to "internal-ca")')
  .option('--key-type <type>', 'ec-p256 | ec-p384 | rsa-2048 | rsa-4096')
  .action(wrap(caInitCommand));
ca.command('list')
  .option('--json', 'machine-readable output')
  .action(wrap(caListCommand));
ca.command('show')
  .argument('<name>')
  .option('--out <path>', 'write the public CA chain to a PEM file')
  .action(wrap(caShowCommand));

const apps = program
  .command('apps')
  .description('Manage Certificate Manager applications (service/workload groupings)');
apps
  .command('create')
  .argument('<slug>')
  .option('--name <name>', 'display name (defaults to the slug)')
  .option('--description <text>')
  .action(wrap(appsCreateCommand));
apps
  .command('list')
  .option('--json', 'machine-readable output')
  .action(wrap(appsListCommand));

const profiles = program
  .command('profiles')
  .description('Manage certificate issuance profiles (CA + policy defaults)');
profiles
  .command('create')
  .argument('<name>')
  .requiredOption('--ca <name>', 'certificate authority to issue from')
  .option(
    '--purpose <purpose>',
    'tls-server | mtls-client | code-signing | device-identity',
    'tls-server'
  )
  .option('--key-type <type>', 'ec-p256 | ec-p384 | rsa-2048 | rsa-4096', 'ec-p256')
  .option('--days <days>', 'default validity window in days', '90')
  .option('--renew-before-days <days>', 'default auto-renew threshold in days', '30')
  .option('--auto-renew', 'auto-renew by default for certificates issued from this profile')
  .action(wrap(profilesCreateCommand));
profiles
  .command('list')
  .option('--json', 'machine-readable output')
  .action(wrap(profilesListCommand));

const certs = program.command('certs').description('Manage X.509 certificates');
certs
  .command('issue')
  .argument('<commonName>')
  .requiredOption('--app <application>', 'application to issue the certificate into')
  .requiredOption('--profile <profile>', 'certificate profile to issue from')
  .option('--san <name...>', 'DNS or IP subject alternative name')
  .option('--days <days>', 'validity window in days (overrides the profile default)')
  .option('--key-type <type>', 'ec-p256 | ec-p384 | rsa-2048 | rsa-4096 (overrides the profile default)')
  .option(
    '--purpose <purpose>',
    'tls-server | mtls-client | code-signing | device-identity (overrides the profile default)'
  )
  .option('--auto-renew', 'renew automatically before expiry (overrides the profile default)')
  .option('--renew-before-days <days>', 'auto-renew threshold in days (overrides the profile default)')
  .action(wrap(certsIssueCommand));
certs
  .command('import')
  .argument('<commonName>')
  .requiredOption('--app <application>', 'application to import the certificate into')
  .requiredOption('--cert <path>', 'leaf certificate PEM')
  .option('--key <path>', 'private key PEM (omit for a public-only import)')
  .option('--chain <path>', 'issuer chain PEM')
  .option('--san <name...>', 'DNS or IP subject alternative name')
  .option(
    '--purpose <purpose>',
    'tls-server | mtls-client | code-signing | device-identity',
    'tls-server'
  )
  .action(wrap(certsImportCommand));
certs
  .command('list')
  .requiredOption('--app <application>')
  .option('--json', 'machine-readable output')
  .action(wrap(certsListCommand));
certs
  .command('get')
  .argument('<commonName>')
  .requiredOption('--app <application>')
  .option('--json', 'machine-readable output')
  .action(wrap(certsGetCommand));
certs
  .command('fetch')
  .argument('<commonName>')
  .requiredOption('--app <application>')
  .option(
    '--out <dir>',
    'write cert.pem, chain.pem, and key.pem to a directory'
  )
  .option('--json', 'machine-readable output')
  .action(wrap(certsFetchCommand));
certs
  .command('renew')
  .argument('<commonName>')
  .requiredOption('--app <application>')
  .option('--days <days>', 'new validity window in days', '90')
  .option(
    '--grace-days <days>',
    'how long the previous version remains acceptable'
  )
  .action(wrap(certsRenewCommand));
certs
  .command('revoke')
  .argument('<commonName>')
  .requiredOption('--app <application>')
  .option('--reason <reason>', 'revocation reason')
  .action(wrap(certsRevokeCommand));
const certsAcme = certs
  .command('acme')
  .description('Issue public TLS certificates with ACME DNS-01 validation');
certsAcme
  .command('start')
  .argument('<commonName>')
  .requiredOption('--app <application>')
  .requiredOption('--email <email>', 'ACME account contact email')
  .option('--san <name...>', 'DNS subject alternative name')
  .option(
    '--key-type <type>',
    'ec-p256 | ec-p384 | rsa-2048 | rsa-4096',
    'ec-p256'
  )
  .option(
    '--directory-url <url>',
    "ACME directory URL (defaults to server ACME_DIRECTORY_URL or Let's Encrypt staging)"
  )
  .option('--json', 'machine-readable output')
  .action(wrap(certsAcmeStartCommand));
certsAcme
  .command('list')
  .requiredOption('--app <application>')
  .option('--json', 'machine-readable output')
  .action(wrap(certsAcmeListCommand));
certsAcme
  .command('show')
  .argument('<orderId>')
  .requiredOption('--app <application>')
  .option('--json', 'machine-readable output')
  .action(wrap(certsAcmeShowCommand));
certsAcme
  .command('finalize')
  .argument('<orderId>')
  .requiredOption('--app <application>')
  .option('--json', 'machine-readable output')
  .action(wrap(certsAcmeFinalizeCommand));

program
  .command('share')
  .description(
    "Generate a one-time/limited-view link to one or more secrets' current values"
  )
  .argument('<keys...>', 'one or more secret keys, e.g. DATABASE_URL STRIPE_SECRET_KEY (max 25)')
  .option('-e, --env <environment>')
  .option(...PATH_FLAG)
  .option('--expires <duration>', 'e.g. "1h", "30m", "2d"')
  .option('--max-views <n>', 'number of times the link can be viewed')
  .action(wrap(shareCommand));

const webhooks = program
  .command('webhooks')
  .description('Manage workspace webhook subscriptions');
webhooks
  .command('create')
  .argument('<url>')
  .requiredOption(
    '--events <events>',
    'comma-separated event names (e.g. secret.created,secret.updated)'
  )
  .option(
    '--slack',
    'format deliveries as a Slack message instead of signed JSON'
  )
  .action(wrap(webhooksCreateCommand));
webhooks.command('list').action(wrap(webhooksListCommand));
webhooks.command('delete').argument('<id>').action(wrap(webhooksDeleteCommand));
webhooks
  .command('deliveries')
  .argument('<id>')
  .action(wrap(webhooksDeliveriesCommand));

const auditStreams = program
  .command('audit-streams')
  .description('Stream the audit log to a SIEM or storage (docs/feature/09-audit-log-streaming.md)');
auditStreams.command('list').description('List streams with status and lag').action(wrap(auditStreamsListCommand));
auditStreams
  .command('add')
  .description('Add a stream (Team plan, workspace owners). Secrets come from stdin or a file, never flags.')
  .requiredOption('--kind <kind>', 'https | splunk-hec | datadog | s3 | syslog | azure-sentinel | sumo-logic')
  .option('--name <name>')
  .option('--url <url>', 'https / splunk-hec: endpoint URL')
  .option('--index <index>', 'splunk-hec: index')
  .option('--sourcetype <sourcetype>', 'splunk-hec: source type (default vaultic:audit)')
  .option('--site <site>', 'datadog: site, e.g. datadoghq.eu')
  .option('--service <service>', 'datadog: service (default vaultic)')
  .option('--tags <tags>', 'datadog: comma-separated key:value tags')
  .option('--bucket <bucket>', 's3: bucket')
  .option('--region <region>', 's3: region')
  .option('--prefix <prefix>', 's3: key prefix')
  .option('--endpoint <url>', 's3: custom S3-compatible endpoint; azure-sentinel: data collection endpoint')
  .option('--role-arn <arn>', 's3: assume this role instead of using access keys')
  .option('--host <host>', 'syslog: collector host')
  .option('--port <port>', 'syslog: TLS port (default 6514)')
  .option('--format <format>', 'syslog: rfc5424 | cef')
  .option('--ca-file <file>', 'syslog: PEM CA bundle for a private CA')
  .option('--tenant-id <id>', 'azure-sentinel: Entra tenant id')
  .option('--client-id <id>', 'azure-sentinel: app (client) id')
  .option('--dcr-id <id>', 'azure-sentinel: DCR immutable id')
  .option('--stream-name <name>', 'azure-sentinel: stream, e.g. Custom-VaulticAudit_CL')
  .option('--category <category>', 'sumo-logic: source category')
  .option('--token-stdin', 'read the secret from stdin (HEC token, Datadog API key, Sentinel client secret, Sumo URL, HTTPS bearer)')
  .option('--credentials-file <file>', 'JSON credentials, e.g. {"accessKeyId":"…","secretAccessKey":"…"} for s3')
  .option('--actions <actions>', 'only these actions or prefixes, comma-separated (e.g. secret.,member.)')
  .option('--sources <sources>', 'only these sources: ui,cli,api,token,mcp')
  .option('--ip <mode>', 'include | hash | drop', 'include')
  .option('--no-actor-email', 'remove user emails from events')
  .option('--no-workload-claims', 'remove workload identity claims from events')
  .option('--start <from>', 'now | earliest | ISO date', 'now')
  .action(wrap((opts: AddStreamOptions) => auditStreamsAddCommand(opts)));
auditStreams.command('test').argument('<stream>', 'name or id').description('Send one test event').action(wrap(auditStreamsTestCommand));
auditStreams
  .command('replay')
  .argument('<stream>', 'name or id')
  .requiredOption('--from <date>', 'ISO date, or "earliest"')
  .description('Resend events from a point in time')
  .action(wrap((stream: string, opts: { from: string }) => auditStreamsReplayCommand(stream, opts)));
auditStreams
  .command('pause')
  .argument('<stream>', 'name or id')
  .action(wrap((stream: string) => auditStreamsPauseCommand(stream, true)));
auditStreams
  .command('resume')
  .argument('<stream>', 'name or id')
  .description('Resume a paused stream, or retry a failing one now')
  .action(wrap((stream: string) => auditStreamsPauseCommand(stream, false)));
auditStreams.command('deliveries').argument('<stream>', 'name or id').action(wrap(auditStreamsDeliveriesCommand));
auditStreams.command('remove').argument('<stream>', 'name or id').action(wrap(auditStreamsRemoveCommand));

const push = program
  .command('push')
  .description("Sync an environment's secrets outward to a third-party target");
push
  .command('github')
  .description('Push to GitHub Actions repo (or repo-environment) secrets')
  .option('-e, --env <environment>')
  .option(...FOLDER_FLAG)
  .option(...RECURSIVE_FLAG)
  .option(...FLATTEN_FLAG)
  .requiredOption('--owner <owner>', 'GitHub org/user')
  .requiredOption('--repo <repo>', 'GitHub repo name')
  .option(
    '-ge, --gh-environment <name>',
    "push to a GitHub *Environment*'s secrets instead of repo-level"
  )
  .option('--token <token>', 'GitHub PAT (defaults to $GITHUB_TOKEN)')
  .action(wrap(pushGithubCommand));
push
  .command('vercel')
  .description("Push to a Vercel project's environment variables")
  .option('-e, --env <environment>')
  .option(...FOLDER_FLAG)
  .option(...RECURSIVE_FLAG)
  .option(...FLATTEN_FLAG)
  .requiredOption('--project <projectId>', 'Vercel project ID')
  .option('--team <teamId>', 'Vercel team ID, for team-owned projects')
  .option(
    '--target <target>',
    'Vercel target: "production" | "preview" | "development"'
  )
  .option('--token <token>', 'Vercel token (defaults to $VERCEL_TOKEN)')
  .action(wrap(pushVercelCommand));
push
  .command('aws-secrets-manager')
  .description('Push to AWS Secrets Manager (auth via the AWS SDK default credential chain)')
  .option('-e, --env <environment>')
  .option(...FOLDER_FLAG)
  .option('--recursive', 'include every folder below it, as part of the name in the target')
  .option('--prefix <prefix>', 'prepended to every secret name, e.g. "myapp/"')
  .option('--region <region>', 'AWS region (defaults to the SDK default chain)')
  .option('--prune', "delete Vaultic-managed entries in the target that aren't in this push")
  .action(wrap(pushAwsSecretsManagerCommand));
push
  .command('aws-ssm')
  .description('Push to AWS SSM Parameter Store (auth via the AWS SDK default credential chain)')
  .option('-e, --env <environment>')
  .option(...FOLDER_FLAG)
  .option('--recursive', 'include every folder below it, as part of the name in the target')
  .requiredOption('--path <path>', 'Parameter Store path, e.g. "/myapp/prod/"')
  .option('--region <region>', 'AWS region (defaults to the SDK default chain)')
  .option('--prune', "delete Vaultic-managed entries in the target that aren't in this push")
  .action(wrap(pushAwsSsmCommand));
push
  .command('gcp')
  .description('Push to GCP Secret Manager (auth via Application Default Credentials)')
  .option('-e, --env <environment>')
  .option(...FOLDER_FLAG)
  .option('--recursive', 'include every folder below it, as part of the name in the target')
  .requiredOption('--project <project>', 'GCP project ID')
  .option('--prefix <prefix>', 'prepended to every secret ID, e.g. "myapp-"')
  .option('--prune', "delete Vaultic-managed entries in the target that aren't in this push")
  .action(wrap(pushGcpCommand));
push
  .command('azure-keyvault')
  .description('Push to Azure Key Vault (auth via DefaultAzureCredential)')
  .option('-e, --env <environment>')
  .option(...FOLDER_FLAG)
  .option('--recursive', 'include every folder below it, as part of the name in the target')
  .requiredOption('--vault <vault>', 'vault name or full vault URL')
  .option('--prune', "delete Vaultic-managed entries in the target that aren't in this push")
  .action(wrap(pushAzureKeyvaultCommand));

const gitIntegration = program
  .command('git-integration')
  .description(
    'Configure the inbound Git webhook that spawns/tears down ephemeral preview environments'
  );
gitIntegration
  .command('setup')
  .description(
    "Configure (or reconfigure) this project's Git integration; prints the webhook URL + secret to set on GitHub"
  )
  .requiredOption('--owner <owner>', 'GitHub org/user')
  .requiredOption('--repo <repo>', 'GitHub repo name')
  .option(
    '--branch-pattern <pattern>',
    'glob with one "*", e.g. "preview/*" (default)'
  )
  .option(
    '--template <environment>',
    'environment new preview environments inherit unset keys from'
  )
  .option(
    '--ttl-days <days>',
    'days a preview environment lives before auto-expiring (default 7)'
  )
  .action(wrap(gitIntegrationSetupCommand));
gitIntegration
  .command('show')
  .description('Show the current Git integration config')
  .action(wrap(gitIntegrationShowCommand));
gitIntegration
  .command('remove')
  .description('Remove the Git integration')
  .action(wrap(gitIntegrationRemoveCommand));

function wrap<A extends unknown[]>(fn: (...args: A) => Promise<void> | void) {
  return async (...args: A) => {
    try {
      await fn(...args);
    } catch (err) {
      if (err instanceof ApiError) {
        const suggestion = err.details?.suggestion;
        console.error(`Error: ${err.message}`);
        // docs/feature/08-custom-roles.md: name what the caller's role is missing.
        if (typeof err.details?.missingPermission === 'string')
          console.error(`  your role lacks "${err.details.missingPermission}" here; ask a workspace admin to change your role`);
        if (Array.isArray(err.details?.missingPermissions))
          console.error(`  you don't hold: ${(err.details.missingPermissions as string[]).join(', ')}`);
        if (err.details?.collisions) console.error('  CLI: add --flatten to prefix each key with its folder');
        if (typeof suggestion === 'string')
          console.error(`  suggestion: ${suggestion}`);
        process.exit(err.status === 401 ? 2 : 1);
      }
      console.error(
        err instanceof Error ? `Error: ${err.message}` : String(err)
      );
      process.exit(1);
    }
  };
}

await checkForUpdates(pkg.version);
const agentProxyCmd = program
  .command('agent-proxy')
  .description('Run an agent process behind a local HTTPS proxy that injects credentials it never sees (docs/feature/02-secretless-agent-proxy.md)');
agentProxyCmd
  .command('run')
  .description('Run <command> with HTTPS_PROXY and a CA bundle pointing at a local Vaultic proxy')
  .argument('<agent>', 'agent whose granted proxied services the process may use')
  .argument('<command...>', 'command to run, after `--`')
  .option('--services <names...>', 'narrow to these proxied services')
  .option('--strict', 'refuse connections to hosts that are not proxied services (default: tunnel them untouched)')
  .option('--duration <duration>', 'session length, e.g. "30m"')
  .option('--purpose <text>', 'shown in the sessions panel')
  .option('--quiet', 'do not log proxied requests to stderr')
  .action(
    wrap(async (agentName: string, command: string[], opts: Record<string, unknown>) => {
      process.exitCode = await agentProxyRunCommand(agentName, command, opts);
    })
  );

await program.parseAsync(process.argv);

import { serverExecutedPlugin } from './server-executed.js';

/**
 * Postgres password rotation (`ALTER ROLE ... WITH PASSWORD ...`) — executed server-side via
 * the Vaultic API rather than by connecting to the target Postgres from the CLI's own machine.
 * The CLI never holds network access or a raw driver connection to the customer's database;
 * it just forwards provider options to `/secrets/:key/rotate/execute` and gets back the new
 * connection string. See
 * packages/server/src/rotation/postgres.ts for the actual `ALTER ROLE` logic.
 */
export const postgresRotationPlugin = serverExecutedPlugin(
  'postgres',
  () =>
    "Rotates a PostgreSQL role's password via `ALTER ROLE ... WITH PASSWORD ...`, executed " +
    "server-side (the CLI never connects to the database directly). Treats the secret's " +
    'current value as a postgres://user:password@host:port/db connection string. ' +
    "Options: --role <name> (defaults to the connection string's user), " +
    '--admin-conn-string <url> (connect with different credentials than the value being rotated, ' +
    "e.g. a superuser, when the target role can't alter its own password), " +
    '--new-password <value> (defaults to a random 32-character password).'
);

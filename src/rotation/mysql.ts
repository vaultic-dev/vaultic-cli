import { serverExecutedPlugin } from './server-executed.js';

/**
 * MySQL password rotation (`ALTER USER 'user'@'host' IDENTIFIED BY ...`) — executed
 * server-side, same split as postgres. See packages/server/src/rotation/mysql.ts.
 */
export const mysqlRotationPlugin = serverExecutedPlugin(
  'mysql',
  () =>
    "Rotates a MySQL account's password via `ALTER USER 'user'@'host' IDENTIFIED BY ...`, " +
    "executed server-side. Treats the secret's current value as a " +
    'mysql://user:password@host:port/db connection string. ' +
    "Options: --role <name> (defaults to the connection string's user), " +
    "--option host=<pattern> (the '@host' part of the MySQL account, default '%'), " +
    '--admin-conn-string <url> (connect with different credentials than the value being rotated), ' +
    '--new-password <value> (defaults to a random 32-character password).'
);

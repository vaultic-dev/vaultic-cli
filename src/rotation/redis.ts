import { serverExecutedPlugin } from './server-executed.js';

/**
 * Redis ACL password rotation (`ACL SETUSER <user> resetpass >...`, Redis 6+) — executed
 * server-side, same split as postgres. See packages/server/src/rotation/redis.ts.
 */
export const redisRotationPlugin = serverExecutedPlugin(
  'redis',
  () =>
    "Rotates a Redis ACL user's password via `ACL SETUSER <user> resetpass >...`, executed " +
    "server-side. Treats the secret's current value as a redis://[user:]password@host:port " +
    'connection string (rediss:// for TLS); no explicit user rotates the built-in "default" ' +
    'user. ' +
    "Options: --role <name> (ACL username, defaults to the connection string's user), " +
    '--admin-conn-string <url> (connect with different credentials than the value being rotated), ' +
    '--new-password <value> (defaults to a random password).'
);

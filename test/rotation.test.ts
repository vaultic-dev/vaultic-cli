import { describe, it, expect, vi, afterEach } from 'vitest';
import { postgresRotationPlugin } from '../src/rotation/postgres.js';
import { mysqlRotationPlugin } from '../src/rotation/mysql.js';
import { redisRotationPlugin } from '../src/rotation/redis.js';
import { awsIamRotationPlugin } from '../src/rotation/aws-iam.js';
import { genericWebhookRotationPlugin } from '../src/rotation/webhook.js';
import { cloudflareRotationPlugin } from '../src/rotation/cloudflare.js';
import { gitlabRotationPlugin } from '../src/rotation/gitlab.js';
import {
  getRotationPlugin,
  listRotationPlugins,
} from '../src/rotation/index.js';
import { ApiClient } from '../src/lib/api.js';

// The postgres plugin never connects to a database itself anymore — it POSTs to the Vaultic
// API's `/secrets/:key/rotate/execute`, which resolves the current secret and performs the
// ALTER ROLE server-side (see
// packages/server/src/rotation/postgres.ts and packages/server/test/rotation.test.ts for the
// real-Postgres coverage of that endpoint). Here we just verify the plugin calls the right
// endpoint with the right payload and relays back whatever the API returns.
describe('postgres rotation plugin (calls the API, never touches a database directly)', () => {
  const api = new ApiClient({
    serverUrl: 'https://vaultic.test',
    token: 'test-token',
  });
  const envBase = '/workspaces/acme/projects/backend/environments/production';

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('POSTs provider options to /secrets/:key/rotate/execute', async () => {
    let capturedUrl: string | undefined;
    let capturedBody: unknown;
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string, init: { body: string }) => {
        capturedUrl = url;
        capturedBody = JSON.parse(init.body);
        return new Response(
          JSON.stringify({
            newValue: 'postgresql://svc:new-pw@localhost:5432/app',
            summary:
              'Rotated PostgreSQL role "svc"\'s password (ALTER ROLE) on localhost:5432/app',
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      })
    );

    const result = await postgresRotationPlugin.rotate({
      key: 'DB_URL',
      options: {
        role: 'svc',
        adminConnString: undefined,
        newPassword: undefined,
      },
      api,
      envBase,
    });

    expect(capturedUrl).toBe(
      `https://vaultic.test${envBase}/secrets/DB_URL/rotate/execute`
    );
    expect(capturedBody).toEqual({
      provider: 'postgres',
      options: {
        role: 'svc',
        adminConnString: undefined,
        newPassword: undefined,
      },
    });
    expect(result.newValue).toBe('postgresql://svc:new-pw@localhost:5432/app');
    expect(result.summary).toContain('svc');
  });

  it('relays previousCredential and supportsRetire back to the caller', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(
        async () =>
          new Response(
            JSON.stringify({
              newValue: 'mysql://svc:new-pw@localhost:3306/app',
              summary: 'Rotated MySQL account',
              previousCredential: 'retained',
              supportsRetire: true,
            }),
            { status: 200, headers: { 'content-type': 'application/json' } }
          )
      )
    );

    const result = await postgresRotationPlugin.rotate({
      key: 'DB_URL',
      options: {},
      api,
      envBase,
    });
    expect(result.previousCredential).toBe('retained');
    expect(result.supportsRetire).toBe(true);
  });

  it('leaves previousCredential undefined against a server that predates two-phase rotation', async () => {
    // Unknown is not "cutover" — the CLI must not print a downtime warning it can't justify.
    vi.stubGlobal(
      'fetch',
      vi.fn(
        async () =>
          new Response(
            JSON.stringify({ newValue: 'v2', summary: 'Rotated' }),
            { status: 200, headers: { 'content-type': 'application/json' } }
          )
      )
    );

    const result = await postgresRotationPlugin.rotate({
      key: 'DB_URL',
      options: {},
      api,
      envBase,
    });
    expect(result.previousCredential).toBeUndefined();
    expect(result.supportsRetire).toBeUndefined();
  });

  it('POSTs to /secrets/:key/rotate/retire with the same provider and options', async () => {
    let capturedUrl: string | undefined;
    let capturedBody: unknown;
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string, init: { body: string }) => {
        capturedUrl = url;
        capturedBody = JSON.parse(init.body);
        return new Response(
          JSON.stringify({ summary: 'Discarded the previous password' }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      })
    );

    const result = await postgresRotationPlugin.retire!({
      key: 'DB_URL',
      options: { role: 'svc' },
      api,
      envBase,
    });

    expect(capturedUrl).toBe(
      `https://vaultic.test${envBase}/secrets/DB_URL/rotate/retire`
    );
    expect(capturedBody).toEqual({
      provider: 'postgres',
      options: { role: 'svc' },
    });
    expect(result.summary).toContain('Discarded');
  });

  it('surfaces the server refusing retirement for a cutover provider', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(
        async () =>
          new Response(
            JSON.stringify({ error: 'Provider "postgres" rotates by cutover' }),
            { status: 400 }
          )
      )
    );

    await expect(
      postgresRotationPlugin.retire!({ key: 'X', options: {}, api, envBase })
    ).rejects.toThrow(/rotates by cutover/);
  });

  it('propagates an error response from the API (e.g. an invalid connection string)', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(
        async () =>
          new Response(
            JSON.stringify({ error: 'expected postgres:// or postgresql://' }),
            { status: 400 }
          )
      )
    );

    await expect(
      postgresRotationPlugin.rotate({
        key: 'X',
        options: {},
        api,
        envBase,
      })
    ).rejects.toThrow(/expected postgres/);
  });
});

describe('rotation plugin registry', () => {
  it('lists every implemented provider', () => {
    const names = listRotationPlugins().map(p => p.name);
    expect(names).toEqual([
      'postgres',
      'mysql',
      'redis',
      'aws-iam',
      'generic-webhook',
      'cloudflare',
      'gitlab',
    ]);
  });

  it('throws a clear error for an unknown provider', () => {
    expect(() => getRotationPlugin('nope')).toThrow(
      /Unknown rotation provider/
    );
    expect(() => getRotationPlugin('stripe')).toThrow(
      /Unknown rotation provider/
    );
    expect(() => getRotationPlugin('github-pat')).toThrow(
      /Unknown rotation provider/
    );
  });

  it('every plugin describes itself with non-empty text', () => {
    for (const plugin of listRotationPlugins()) {
      expect(plugin.describe().length).toBeGreaterThan(20);
    }
  });
});

// Every non-postgres provider is the same thin "POST to /rotate/execute" shape (see
// server-executed.ts) — postgres's dedicated describe block above already covers that shape in
// detail, so this just confirms each new plugin wires its own name/options through correctly.
describe('server-executed rotation plugins (mysql, redis, aws-iam, generic-webhook, cloudflare, gitlab)', () => {
  const api = new ApiClient({
    serverUrl: 'https://vaultic.test',
    token: 'test-token',
  });
  const envBase = '/workspaces/acme/projects/backend/environments/production';

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it.each([
    { plugin: mysqlRotationPlugin, name: 'mysql', options: { role: 'app', host: '%' } },
    { plugin: redisRotationPlugin, name: 'redis', options: { role: 'app' } },
    { plugin: awsIamRotationPlugin, name: 'aws-iam', options: { region: 'us-west-2' } },
    {
      plugin: genericWebhookRotationPlugin,
      name: 'generic-webhook',
      options: { endpoint: 'https://example.com/hook', secret: 'whsec_x' },
    },
    {
      plugin: cloudflareRotationPlugin,
      name: 'cloudflare',
      options: {},
    },
    {
      plugin: gitlabRotationPlugin,
      name: 'gitlab',
      options: { gitlabUrl: 'https://gitlab.example.com' },
    },
  ])('$name POSTs its name and options to /secrets/:key/rotate/execute', async ({ plugin, name, options }) => {
    let capturedUrl: string | undefined;
    let capturedBody: unknown;
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string, init: { body: string }) => {
        capturedUrl = url;
        capturedBody = JSON.parse(init.body);
        return new Response(
          JSON.stringify({ newValue: 'new-value', summary: `rotated via ${name}` }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      })
    );

    const result = await plugin.rotate({ key: 'THE_KEY', options, api, envBase });

    expect(capturedUrl).toBe(`https://vaultic.test${envBase}/secrets/THE_KEY/rotate/execute`);
    expect(capturedBody).toEqual({ provider: name, options });
    expect(result.newValue).toBe('new-value');
    expect(result.summary).toBe(`rotated via ${name}`);
  });
});

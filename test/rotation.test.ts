import { describe, it, expect, vi, afterEach } from 'vitest';
import { getRotationPlugin, fetchRotationProviders } from '../src/rotation/index.js';
import { ApiClient } from '../src/lib/api.js';
import { resolveOptionValues, buildRotationConfigBody, describeProvider } from '../src/commands/rotation.js';

const postgresRotationPlugin = getRotationPlugin('postgres');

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
  it('relays any well-formed provider name to the server, which owns the catalog', () => {
    for (const name of ['postgres', 'sqlserver', 'openai-project-key', 'okta-client-secret']) {
      expect(getRotationPlugin(name).name).toBe(name);
    }
    expect(() => getRotationPlugin('Bad Name')).toThrow(/Invalid rotation provider name/);
  });

  it('reads the catalog from GET /rotation/providers', async () => {
    let capturedUrl: string | undefined;
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => {
        capturedUrl = url;
        return new Response(
          JSON.stringify({
            providers: [
              {
                name: 'openai-project-key',
                displayName: 'OpenAI project API key',
                category: 'saas-api-key',
                description: 'Creates a project service account.',
                valueFormat: { kind: 'json', example: '{"projectId":"proj_..."}' },
                options: [{ name: 'adminKey', required: true, secret: true, description: 'Admin key.' }],
                previousCredential: 'retained',
                supportsExecute: true,
                supportsRetire: true,
                gatewayCapable: true,
                minIntervalMinutes: 60,
              },
            ],
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      })
    );
    const providers = await fetchRotationProviders(new ApiClient({ serverUrl: 'https://vaultic.test', token: 't' }));
    expect(capturedUrl).toBe('https://vaultic.test/rotation/providers');
    expect(describeProvider(providers[0]!)).toMatch(/--option adminKey=… \(required, credential\)/);
    vi.unstubAllGlobals();
  });
});

describe('rotation option values', () => {
  it('reads @stdin and @file: values, at most one from stdin', async () => {
    const io = { readStdin: async () => 'from-stdin\n', readFile: (p: string) => `file:${p}\n` };
    expect(await resolveOptionValues({ adminKey: '@stdin', pem: '@file:/k.pem', role: 'app' }, io)).toEqual({
      adminKey: 'from-stdin',
      pem: 'file:/k.pem',
      role: 'app',
    });
    await expect(resolveOptionValues({ a: '@stdin', b: '@stdin' }, io)).rejects.toThrow(/Only one option/);
  });

  it('builds the rotation config body from flags', () => {
    expect(
      buildRotationConfigBody(
        { provider: 'openai-project-key', every: '30d', grace: '2h', autoRetire: true },
        { adminKey: 'k', name: undefined }
      )
    ).toEqual({
      provider: 'openai-project-key',
      options: { adminKey: 'k' },
      intervalMinutes: 43200,
      autoRetire: true,
      graceMinutes: 120,
    });
    expect(buildRotationConfigBody({ provider: 'postgres', acknowledgeCutover: true, every: '1d' }, {})).toMatchObject({
      intervalMinutes: 1440,
      acknowledgeCutover: true,
    });
  });
});

describe('server-executed rotation plugins', () => {
  const api = new ApiClient({
    serverUrl: 'https://vaultic.test',
    token: 'test-token',
  });
  const envBase = '/workspaces/acme/projects/backend/environments/production';

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it.each([
    { name: 'mysql', options: { role: 'app', host: '%' } },
    { name: 'sqlserver', options: { role: 'app' } },
    { name: 'mongodb-atlas', options: { groupId: 'g' } },
    { name: 'openai-project-key', options: { adminKey: 'k' } },
    { name: 'gitlab', options: { gitlabUrl: 'https://gitlab.example.com' } },
  ])('$name POSTs its name and options to /secrets/:key/rotate/execute', async ({ name, options }) => {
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

    const result = await getRotationPlugin(name).rotate({ key: 'THE_KEY', options, api, envBase });

    expect(capturedUrl).toBe(`https://vaultic.test${envBase}/secrets/THE_KEY/rotate/execute`);
    expect(capturedBody).toEqual({ provider: name, options });
    expect(result.newValue).toBe('new-value');
    expect(result.summary).toBe(`rotated via ${name}`);
  });

  it('sends force on retire only when asked', async () => {
    const bodies: unknown[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_url: string, init: { body: string }) => {
        bodies.push(JSON.parse(init.body));
        return new Response(JSON.stringify({ summary: 'retired' }), { status: 200, headers: { 'content-type': 'application/json' } });
      })
    );
    const plugin = getRotationPlugin('sendgrid');
    await plugin.retire!({ key: 'K', options: {}, api, envBase });
    await plugin.retire!({ key: 'K', options: {}, api, envBase, force: true });
    expect(bodies).toEqual([
      { provider: 'sendgrid', options: {} },
      { provider: 'sendgrid', options: {}, force: true },
    ]);
  });
});

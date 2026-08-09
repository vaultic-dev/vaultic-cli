import { describe, it, expect, vi, afterEach } from "vitest";
import { DopplerSource } from "../../../src/integrations/import-sources/doppler.js";
import { ImportSourceAuthError } from "../../../src/lib/import-source.js";

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

afterEach(() => {
  delete process.env.DOPPLER_TOKEN;
});

describe("DopplerSource", () => {
  it("throws a clear auth error when DOPPLER_TOKEN is unset", () => {
    expect(() => new DopplerSource({ fetchFn: vi.fn() as unknown as typeof fetch })).toThrow(ImportSourceAuthError);
  });

  it("discovers projects/configs and reports counts without pulling values", async () => {
    const fetchFn = vi.fn(async (url: string) => {
      if (url.includes("/v3/me")) return jsonResponse({ email: "ci-bot@acme.com" });
      if (url.includes("/v3/projects")) return jsonResponse({ projects: [{ slug: "backend-api" }] });
      if (url.includes("/v3/configs?")) return jsonResponse({ configs: [{ name: "prd", project: "backend-api" }] });
      if (url.includes("/secrets/names")) return jsonResponse({ names: ["DATABASE_URL", "STRIPE_KEY"] });
      throw new Error(`unexpected url ${url}`);
    }) as unknown as typeof fetch;

    const source = new DopplerSource({ token: "dp.st.test", fetchFn });
    const { identity } = await source.authenticate();
    expect(identity).toBe("ci-bot@acme.com");

    const nodes = await source.discover();
    expect(nodes).toEqual([{ path: ["backend-api", "prd"], secretCount: 2 }]);

    // discover() must never call the values-returning download endpoint.
    expect(fetchFn.mock.calls.some(([url]) => String(url).includes("/download"))).toBe(false);

    expect(source.defaultMap(nodes[0])).toEqual({ project: "backend-api", environment: "production" });
  });

  it("fetch() downloads the full key/value map for one config", async () => {
    const fetchFn = vi.fn(async (url: string) => {
      if (url.includes("/download")) return jsonResponse({ DATABASE_URL: "postgres://x" });
      throw new Error(`unexpected url ${url}`);
    }) as unknown as typeof fetch;

    const source = new DopplerSource({ token: "dp.st.test", fetchFn });
    const values = await source.fetch({ path: ["backend-api", "prd"], secretCount: 1 });
    expect(values).toEqual({ DATABASE_URL: "postgres://x" });
  });

  it("surfaces a 401/403 as ImportSourceAuthError naming the token", async () => {
    const fetchFn = vi.fn(async () => jsonResponse({ message: "invalid token" }, 401)) as unknown as typeof fetch;
    const source = new DopplerSource({ token: "bad", fetchFn });
    await expect(source.discover()).rejects.toThrow(ImportSourceAuthError);
  });
});

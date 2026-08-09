import { describe, it, expect, vi } from "vitest";
import { VercelClient } from "../../src/integrations/vercel.js";

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

describe("VercelClient", () => {
  it("lists env vars, creates new ones, and PATCHes existing ones by id", async () => {
    const calls: Array<{ url: string; init?: RequestInit }> = [];
    const fetchFn = vi.fn(async (url: string, init?: RequestInit) => {
      calls.push({ url, init });
      if (init?.method === undefined || init.method === "GET") {
        return jsonResponse({ envs: [{ id: "env-1", key: "EXISTING_KEY", target: ["production"] }] });
      }
      return jsonResponse({ id: "new-id" }, 201);
    }) as unknown as typeof fetch;

    const client = new VercelClient({ token: "tok", projectId: "proj-1", fetchFn });

    const vars = await client.listEnvVars();
    expect(vars).toEqual([{ id: "env-1", key: "EXISTING_KEY", target: ["production"] }]);

    await client.createEnvVar("NEW_KEY", "value1");
    const createCall = calls.find((c) => c.url.includes("/v10/projects/proj-1/env"));
    expect(createCall?.init?.method).toBe("POST");
    expect(JSON.parse(createCall!.init!.body as string)).toEqual({
      key: "NEW_KEY",
      value: "value1",
      type: "encrypted",
      target: ["production"],
    });

    await client.updateEnvVar("env-1", "value2");
    const updateCall = calls.find((c) => c.url.endsWith("/v9/projects/proj-1/env/env-1"));
    expect(updateCall?.init?.method).toBe("PATCH");
    expect(JSON.parse(updateCall!.init!.body as string)).toEqual({ value: "value2" });
  });

  it("includes teamId as a query param when set", async () => {
    const fetchFn = vi.fn(async () => jsonResponse({ envs: [] })) as unknown as typeof fetch;
    const client = new VercelClient({ token: "t", projectId: "p", teamId: "team_123", fetchFn });
    await client.listEnvVars();
    expect(fetchFn).toHaveBeenCalledWith(
      "https://api.vercel.com/v9/projects/p/env?teamId=team_123",
      expect.anything()
    );
  });

  it("throws with the response body on a failed request", async () => {
    const fetchFn = vi.fn(async () => new Response("unauthorized", { status: 401 })) as unknown as typeof fetch;
    const client = new VercelClient({ token: "bad", projectId: "p", fetchFn });
    await expect(client.listEnvVars()).rejects.toThrow(/401/);
  });
});

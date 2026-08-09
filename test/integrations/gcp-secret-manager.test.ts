import { describe, it, expect, vi } from "vitest";
import { GcpSecretManagerClient } from "../../src/integrations/gcp-secret-manager.js";

function asyncIterable<T>(items: T[]): AsyncIterable<T> {
  return {
    async *[Symbol.asyncIterator]() {
      for (const item of items) yield item;
    },
  };
}

describe("GcpSecretManagerClient", () => {
  it("lists managed secret IDs with the prefix stripped, filtered by the managed label", async () => {
    const listSecretsAsync = vi.fn((req: { parent: string; filter?: string }) => {
      expect(req.parent).toBe("projects/my-proj");
      expect(req.filter).toBe("labels.vaultic-managed=true");
      return asyncIterable([
        { name: "projects/my-proj/secrets/myapp-DATABASE_URL" },
        { name: "projects/my-proj/secrets/myapp-API_KEY" },
      ]);
    });

    const client = new GcpSecretManagerClient({
      project: "my-proj",
      prefix: "myapp-",
      source: "ws/proj/prod",
      client: { listSecretsAsync, createSecret: vi.fn(), addSecretVersion: vi.fn(), deleteSecret: vi.fn() } as never,
    });
    const names = await client.listManaged();
    expect(names.sort()).toEqual(["API_KEY", "DATABASE_URL"]);
  });

  it("creates a secret with managed/source labels then adds the first version", async () => {
    const calls: string[] = [];
    const createSecret = vi.fn(async (req: unknown) => {
      calls.push("createSecret");
      expect(req).toEqual({
        parent: "projects/my-proj",
        secretId: "myapp-NEW_KEY",
        secret: {
          replication: { automatic: {} },
          labels: { "vaultic-managed": "true", "vaultic-source": "ws-proj-prod" },
        },
      });
    });
    const addSecretVersion = vi.fn(async (req: { parent: string; payload: { data: Buffer } }) => {
      calls.push("addSecretVersion");
      expect(req.parent).toBe("projects/my-proj/secrets/myapp-NEW_KEY");
      expect(req.payload.data.toString("utf8")).toBe("value1");
    });

    const client = new GcpSecretManagerClient({
      project: "my-proj",
      prefix: "myapp-",
      source: "ws/proj/prod",
      client: { listSecretsAsync: vi.fn(), createSecret, addSecretVersion, deleteSecret: vi.fn() } as never,
    });
    await client.create("NEW_KEY", "value1");
    expect(calls).toEqual(["createSecret", "addSecretVersion"]);
  });

  it("updates an existing secret by adding a new version only", async () => {
    const createSecret = vi.fn();
    const addSecretVersion = vi.fn(async (req: { parent: string; payload: { data: Buffer } }) => {
      expect(req.parent).toBe("projects/my-proj/secrets/myapp-EXISTING_KEY");
      expect(req.payload.data.toString("utf8")).toBe("value2");
    });

    const client = new GcpSecretManagerClient({
      project: "my-proj",
      prefix: "myapp-",
      source: "ws/proj/prod",
      client: { listSecretsAsync: vi.fn(), createSecret, addSecretVersion, deleteSecret: vi.fn() } as never,
    });
    await client.update("EXISTING_KEY", "value2");
    expect(createSecret).not.toHaveBeenCalled();
  });

  it("deletes a secret by its full resource name", async () => {
    const deleteSecret = vi.fn(async (req: { name: string }) => {
      expect(req.name).toBe("projects/my-proj/secrets/myapp-STALE_KEY");
    });

    const client = new GcpSecretManagerClient({
      project: "my-proj",
      prefix: "myapp-",
      source: "ws/proj/prod",
      client: { listSecretsAsync: vi.fn(), createSecret: vi.fn(), addSecretVersion: vi.fn(), deleteSecret } as never,
    });
    await client.remove("STALE_KEY");
  });
});

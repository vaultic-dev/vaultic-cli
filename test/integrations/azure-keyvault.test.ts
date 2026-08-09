import { describe, it, expect, vi } from "vitest";
import { toAzureSecretName } from "../../src/shared/index.js";
import { AzureKeyVaultClient } from "../../src/integrations/azure-keyvault.js";

function asyncIterable<T>(items: T[]): AsyncIterable<T> {
  return {
    async *[Symbol.asyncIterator]() {
      for (const item of items) yield item;
    },
  };
}

describe("toAzureSecretName", () => {
  it("replaces characters Key Vault disallows (e.g. underscores) with hyphens", () => {
    expect(toAzureSecretName("DATABASE_URL")).toBe("DATABASE-URL");
  });

  it("throws when nothing valid remains", () => {
    expect(() => toAzureSecretName("___")).toThrow(/no characters valid/);
  });
});

describe("AzureKeyVaultClient", () => {
  it("lists managed entries by their original Vaultic key, not the sanitized Key Vault name", async () => {
    const listPropertiesOfSecrets = vi.fn(() =>
      asyncIterable([
        { name: "DATABASE-URL", tags: { "vaultic:managed": "true", "vaultic:original-key": "DATABASE_URL" } },
        { name: "unrelated-secret", tags: undefined },
      ])
    );

    const client = new AzureKeyVaultClient({
      vaultUrl: "https://myvault.vault.azure.net",
      source: "ws/proj/prod",
      client: { listPropertiesOfSecrets, setSecret: vi.fn(), beginDeleteSecret: vi.fn() } as never,
    });
    const keys = await client.listManaged();
    expect(keys).toEqual(["DATABASE_URL"]);
  });

  it("upserts with the sanitized name and re-applies managed/source/original-key tags", async () => {
    const setSecret = vi.fn(async (name: string, value: string, options: { tags: Record<string, string> }) => {
      expect(name).toBe("DATABASE-URL");
      expect(value).toBe("value1");
      expect(options.tags).toEqual({
        "vaultic:managed": "true",
        "vaultic:source": "ws/proj/prod",
        "vaultic:original-key": "DATABASE_URL",
      });
    });

    const client = new AzureKeyVaultClient({
      vaultUrl: "https://myvault.vault.azure.net",
      source: "ws/proj/prod",
      client: { listPropertiesOfSecrets: vi.fn(), setSecret, beginDeleteSecret: vi.fn() } as never,
    });
    await client.upsert("DATABASE_URL", "value1");
  });

  it("deletes via the sanitized name and waits for the poller", async () => {
    const pollUntilDone = vi.fn(async () => {});
    const beginDeleteSecret = vi.fn(async (name: string) => {
      expect(name).toBe("DATABASE-URL");
      return { pollUntilDone };
    });

    const client = new AzureKeyVaultClient({
      vaultUrl: "https://myvault.vault.azure.net",
      source: "ws/proj/prod",
      client: { listPropertiesOfSecrets: vi.fn(), setSecret: vi.fn(), beginDeleteSecret } as never,
    });
    await client.remove("DATABASE_URL");
    expect(pollUntilDone).toHaveBeenCalled();
  });
});

import { describe, it, expect, vi } from "vitest";
import {
  ListSecretsCommand,
  CreateSecretCommand,
  PutSecretValueCommand,
  DeleteSecretCommand,
} from "@aws-sdk/client-secrets-manager";
import { AwsSecretsManagerClient } from "../../src/integrations/aws-secrets-manager.js";

describe("AwsSecretsManagerClient", () => {
  it("lists managed secret names with the prefix stripped, filtered by the managed tag", async () => {
    const send = vi.fn(async (command: unknown) => {
      expect(command).toBeInstanceOf(ListSecretsCommand);
      const input = (command as ListSecretsCommand).input;
      expect(input.Filters).toEqual([
        { Key: "tag-key", Values: ["vaultic:managed"] },
        { Key: "tag-value", Values: ["true"] },
      ]);
      return { SecretList: [{ Name: "myapp/DATABASE_URL" }, { Name: "myapp/API_KEY" }] };
    });

    const client = new AwsSecretsManagerClient({ prefix: "myapp/", source: "ws/proj/prod", client: { send } });
    const names = await client.listManaged();
    expect(names.sort()).toEqual(["API_KEY", "DATABASE_URL"]);
  });

  it("paginates using NextToken", async () => {
    const send = vi
      .fn()
      .mockResolvedValueOnce({ SecretList: [{ Name: "A" }], NextToken: "page2" })
      .mockResolvedValueOnce({ SecretList: [{ Name: "B" }] });

    const client = new AwsSecretsManagerClient({ source: "ws/proj/prod", client: { send } });
    const names = await client.listManaged();
    expect(names.sort()).toEqual(["A", "B"]);
    expect(send).toHaveBeenCalledTimes(2);
  });

  it("creates a new secret tagged as managed, with the source tag set", async () => {
    const send = vi.fn(async (command: unknown) => {
      expect(command).toBeInstanceOf(CreateSecretCommand);
      const input = (command as CreateSecretCommand).input;
      expect(input.Name).toBe("myapp/NEW_KEY");
      expect(input.SecretString).toBe("value1");
      expect(input.Tags).toEqual([
        { Key: "vaultic:managed", Value: "true" },
        { Key: "vaultic:source", Value: "ws/proj/prod" },
      ]);
      return {};
    });

    const client = new AwsSecretsManagerClient({ prefix: "myapp/", source: "ws/proj/prod", client: { send } });
    await client.create("NEW_KEY", "value1");
  });

  it("updates an existing secret by PutSecretValue, without re-tagging", async () => {
    const send = vi.fn(async (command: unknown) => {
      expect(command).toBeInstanceOf(PutSecretValueCommand);
      const input = (command as PutSecretValueCommand).input;
      expect(input.SecretId).toBe("myapp/EXISTING_KEY");
      expect(input.SecretString).toBe("value2");
      return {};
    });

    const client = new AwsSecretsManagerClient({ prefix: "myapp/", source: "ws/proj/prod", client: { send } });
    await client.update("EXISTING_KEY", "value2");
  });

  it("deletes a secret by its full (prefixed) name", async () => {
    const send = vi.fn(async (command: unknown) => {
      expect(command).toBeInstanceOf(DeleteSecretCommand);
      expect((command as DeleteSecretCommand).input.SecretId).toBe("myapp/STALE_KEY");
      return {};
    });

    const client = new AwsSecretsManagerClient({ prefix: "myapp/", source: "ws/proj/prod", client: { send } });
    await client.remove("STALE_KEY");
  });
});

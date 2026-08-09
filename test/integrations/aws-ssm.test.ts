import { describe, it, expect, vi } from "vitest";
import { DescribeParametersCommand, PutParameterCommand, DeleteParameterCommand } from "@aws-sdk/client-ssm";
import { AwsSsmClient } from "../../src/integrations/aws-ssm.js";

describe("AwsSsmClient", () => {
  it("normalizes a path without a trailing slash", async () => {
    const send = vi.fn(async (command: unknown) => {
      expect(command).toBeInstanceOf(DescribeParametersCommand);
      const input = (command as DescribeParametersCommand).input;
      expect(input.ParameterFilters).toEqual([
        { Key: "Path", Option: "Recursive", Values: ["/myapp/prod"] },
        { Key: "tag:vaultic:managed", Values: ["true"] },
      ]);
      return { Parameters: [{ Name: "/myapp/prod/DATABASE_URL" }] };
    });

    const client = new AwsSsmClient({ path: "/myapp/prod", source: "ws/proj/prod", client: { send } });
    const names = await client.listManaged();
    expect(names).toEqual(["DATABASE_URL"]);
  });

  it("paginates using NextToken", async () => {
    const send = vi
      .fn()
      .mockResolvedValueOnce({ Parameters: [{ Name: "/myapp/prod/A" }], NextToken: "page2" })
      .mockResolvedValueOnce({ Parameters: [{ Name: "/myapp/prod/B" }] });

    const client = new AwsSsmClient({ path: "/myapp/prod/", source: "ws/proj/prod", client: { send } });
    const names = await client.listManaged();
    expect(names.sort()).toEqual(["A", "B"]);
    expect(send).toHaveBeenCalledTimes(2);
  });

  it("creates a new SecureString parameter tagged as managed", async () => {
    const send = vi.fn(async (command: unknown) => {
      expect(command).toBeInstanceOf(PutParameterCommand);
      const input = (command as PutParameterCommand).input;
      expect(input.Name).toBe("/myapp/prod/NEW_KEY");
      expect(input.Value).toBe("value1");
      expect(input.Type).toBe("SecureString");
      expect(input.Tags).toEqual([
        { Key: "vaultic:managed", Value: "true" },
        { Key: "vaultic:source", Value: "ws/proj/prod" },
      ]);
      return {};
    });

    const client = new AwsSsmClient({ path: "/myapp/prod/", source: "ws/proj/prod", client: { send } });
    await client.create("NEW_KEY", "value1");
  });

  it("updates an existing parameter with Overwrite and no Tags field", async () => {
    const send = vi.fn(async (command: unknown) => {
      expect(command).toBeInstanceOf(PutParameterCommand);
      const input = (command as PutParameterCommand).input;
      expect(input.Overwrite).toBe(true);
      expect(input.Tags).toBeUndefined();
      return {};
    });

    const client = new AwsSsmClient({ path: "/myapp/prod/", source: "ws/proj/prod", client: { send } });
    await client.update("EXISTING_KEY", "value2");
  });

  it("deletes a parameter by its full path", async () => {
    const send = vi.fn(async (command: unknown) => {
      expect(command).toBeInstanceOf(DeleteParameterCommand);
      expect((command as DeleteParameterCommand).input.Name).toBe("/myapp/prod/STALE_KEY");
      return {};
    });

    const client = new AwsSsmClient({ path: "/myapp/prod/", source: "ws/proj/prod", client: { send } });
    await client.remove("STALE_KEY");
  });
});

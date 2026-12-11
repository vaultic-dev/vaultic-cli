import { describe, it, expect } from "vitest";
import { parseHeaderSpec } from "../../src/commands/agent-proxy.js";

describe("parseHeaderSpec", () => {
  it("splits name and template on the first colon", () => {
    expect(parseHeaderSpec("Authorization: Bearer {{value}}")).toEqual({
      type: "header",
      name: "Authorization",
      template: "Bearer {{value}}",
    });
    expect(parseHeaderSpec("X-Api-Key:{{value}}").template).toBe("{{value}}");
  });
  it("rejects a missing placeholder or name", () => {
    expect(() => parseHeaderSpec("Authorization: Bearer")).toThrow(/\{\{value\}\}/);
    expect(() => parseHeaderSpec("nocolon")).toThrow();
  });
});

import { parseDynamicInjection } from "../../src/commands/agent-proxy.js";

describe("parseDynamicInjection", () => {
  it("builds headers, basic fields and ttl", () => {
    expect(parseDynamicInjection(["Authorization: Bearer {{token}}"], "user:pass", "300")).toEqual({
      type: "dynamic",
      headers: [{ name: "Authorization", template: "Bearer {{token}}" }],
      basic: { usernameField: "user", passwordField: "pass" },
      ttlSeconds: 300,
    });
  });
  it("rejects templates without a placeholder and malformed basic specs", () => {
    expect(() => parseDynamicInjection(["X: fixed"], undefined, undefined)).toThrow(/placeholder/);
    expect(() => parseDynamicInjection([], "onlyone", undefined)).toThrow(/usernameField:passwordField/);
    expect(() => parseDynamicInjection([], "a:b", "soon")).toThrow(/seconds/);
  });
});

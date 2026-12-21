import { describe, it, expect } from "vitest";
import { buildConfig, parseKind } from "../../src/commands/audit-streams.js";

describe("audit-streams add flag parsing", () => {
  it("accepts kinds and short aliases", () => {
    expect(parseKind("splunk-hec")).toBe("splunk-hec");
    expect(parseKind("Splunk")).toBe("splunk-hec");
    expect(parseKind("sentinel")).toBe("azure-sentinel");
    expect(() => parseKind("kafka")).toThrow(/Unknown kind "kafka"/);
  });

  it("maps flags onto the kind's settings and leaves unset ones to server defaults", () => {
    expect(buildConfig("splunk-hec", { kind: "splunk-hec", url: "https://splunk:8088", index: "sec" })).toEqual({
      url: "https://splunk:8088",
      index: "sec",
    });
    expect(buildConfig("s3", { kind: "s3", bucket: "b", region: "eu-west-1", roleArn: "arn:aws:iam::123456789012:role/r" })).toEqual({
      bucket: "b",
      region: "eu-west-1",
      auth: "role",
      roleArn: "arn:aws:iam::123456789012:role/r",
    });
    expect(buildConfig("s3", { kind: "s3", bucket: "b", region: "eu-west-1" }).auth).toBe("keys");
    expect(buildConfig("syslog", { kind: "syslog", host: "h", port: "6514", format: "cef" })).toEqual({ host: "h", port: 6514, format: "cef" });
  });
});

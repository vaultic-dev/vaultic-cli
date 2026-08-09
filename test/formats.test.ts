import { describe, it, expect } from "vitest";
import {
  buildNestedSettings,
  buildAppsettingsObject,
  extractAppsettingsChecksum,
  deepMergeAppsettings,
  flattenAppsettings,
  renderFile,
  checksum,
  APPSETTINGS_CHECKSUM_KEY,
} from "../src/lib/formats.js";

describe("buildNestedSettings", () => {
  it("splits __-delimited keys into a nested object", () => {
    const nested = buildNestedSettings({
      CONNECTIONSTRINGS__DEFAULTCONNECTION: "Server=.;Database=app",
      LOGGING__LOGLEVEL__DEFAULT: "Information",
      ALLOWEDHOSTS: "*",
    });
    expect(nested).toEqual({
      CONNECTIONSTRINGS: { DEFAULTCONNECTION: "Server=.;Database=app" },
      LOGGING: { LOGLEVEL: { DEFAULT: "Information" } },
      ALLOWEDHOSTS: "*",
    });
  });

  it("respects a custom delimiter", () => {
    const nested = buildNestedSettings({ CONNECTIONSTRINGS___DEFAULTCONNECTION: "x" }, "___");
    expect(nested).toEqual({ CONNECTIONSTRINGS: { DEFAULTCONNECTION: "x" } });
  });

  it("throws naming every colliding key when a key is both a leaf and a parent", () => {
    expect(() =>
      buildNestedSettings({
        A: "leaf",
        A__B: "nested",
      })
    ).toThrow(/A__B/);
  });

  it("throws when the object-first key is processed before the scalar collides with it", () => {
    // "A__B" sorts before "A__C" but after nothing named just "A" here; exercise the reverse
    // ordering (object built first, then a scalar tries to occupy the same path).
    expect(() =>
      buildNestedSettings({
        AAA__BBB: "nested",
        AAA: "leaf",
      })
    ).toThrow(/AAA/);
  });

  it("does not throw for unrelated sibling keys sharing a prefix word", () => {
    const nested = buildNestedSettings({
      DATABASE_URL: "postgres://",
      DATABASE_URL_READONLY: "postgres://ro",
    });
    // No "__" present, so both stay flat, single-segment keys — no collision.
    expect(nested).toEqual({
      DATABASE_URL: "postgres://",
      DATABASE_URL_READONLY: "postgres://ro",
    });
  });
});

describe("buildAppsettingsObject", () => {
  const values = { CONNECTIONSTRINGS__DEFAULTCONNECTION: "conn-string" };

  it("wraps the nested tree under --section when given", () => {
    const obj = buildAppsettingsObject(values, { section: "Vaultic" });
    expect(obj).toEqual({
      Vaultic: { CONNECTIONSTRINGS: { DEFAULTCONNECTION: "conn-string" } },
    });
  });

  it("merges at the root when no section is given", () => {
    const obj = buildAppsettingsObject(values);
    expect(obj).toEqual({ CONNECTIONSTRINGS: { DEFAULTCONNECTION: "conn-string" } });
  });

  it("embeds the reserved checksum key inside the managed scope when requested", () => {
    const rootObj = buildAppsettingsObject(values, { includeChecksum: true });
    expect(rootObj[APPSETTINGS_CHECKSUM_KEY]).toBe(checksum(values));

    const sectionedObj = buildAppsettingsObject(values, { section: "Vaultic", includeChecksum: true }) as {
      Vaultic: Record<string, unknown>;
    };
    expect(sectionedObj.Vaultic[APPSETTINGS_CHECKSUM_KEY]).toBe(checksum(values));
    // and not leaked at the root
    expect((sectionedObj as Record<string, unknown>)[APPSETTINGS_CHECKSUM_KEY]).toBeUndefined();
  });

  it("omits the checksum key by default", () => {
    const obj = buildAppsettingsObject(values);
    expect(obj[APPSETTINGS_CHECKSUM_KEY]).toBeUndefined();
  });
});

describe("extractAppsettingsChecksum", () => {
  const values = { FOO: "bar" };

  it("round-trips a checksum written at the root", () => {
    const written = JSON.stringify(buildAppsettingsObject(values, { includeChecksum: true }));
    expect(extractAppsettingsChecksum(written)).toBe(checksum(values));
  });

  it("round-trips a checksum written under a section", () => {
    const written = JSON.stringify(buildAppsettingsObject(values, { section: "Vaultic", includeChecksum: true }));
    expect(extractAppsettingsChecksum(written, "Vaultic")).toBe(checksum(values));
  });

  it("returns null when the section doesn't match how it was written", () => {
    const written = JSON.stringify(buildAppsettingsObject(values, { section: "Vaultic", includeChecksum: true }));
    expect(extractAppsettingsChecksum(written)).toBeNull();
  });

  it("returns null for invalid JSON instead of throwing", () => {
    expect(extractAppsettingsChecksum("not json")).toBeNull();
  });

  it("flags drift when the underlying values change", () => {
    const written = JSON.stringify(buildAppsettingsObject(values, { includeChecksum: true }));
    const driftedChecksum = checksum({ FOO: "different" });
    expect(extractAppsettingsChecksum(written)).not.toBe(driftedChecksum);
  });
});

describe("deepMergeAppsettings", () => {
  it("preserves unrelated existing keys untouched", () => {
    const existing = {
      Logging: { LogLevel: { Default: "Information" } },
      AllowedHosts: "*",
    };
    const incoming = { CONNECTIONSTRINGS: { DEFAULTCONNECTION: "conn" } };
    const merged = deepMergeAppsettings(existing, incoming);
    expect(merged).toEqual({
      Logging: { LogLevel: { Default: "Information" } },
      AllowedHosts: "*",
      CONNECTIONSTRINGS: { DEFAULTCONNECTION: "conn" },
    });
  });

  it("overwrites a previously-managed leaf value with the freshly generated one", () => {
    const existing = { CONNECTIONSTRINGS: { DEFAULTCONNECTION: "old" } };
    const incoming = { CONNECTIONSTRINGS: { DEFAULTCONNECTION: "new" } };
    expect(deepMergeAppsettings(existing, incoming)).toEqual({
      CONNECTIONSTRINGS: { DEFAULTCONNECTION: "new" },
    });
  });

  it("throws naming the path on an object-vs-scalar type conflict", () => {
    const existing = { CONNECTIONSTRINGS: "not-an-object" };
    const incoming = { CONNECTIONSTRINGS: { DEFAULTCONNECTION: "conn" } };
    expect(() => deepMergeAppsettings(existing, incoming)).toThrow(/CONNECTIONSTRINGS/);
  });

  it("throws on the reverse conflict (existing object, incoming scalar)", () => {
    const existing = { CONNECTIONSTRINGS: { DEFAULTCONNECTION: "conn" } };
    const incoming = { CONNECTIONSTRINGS: "flat-value" };
    expect(() => deepMergeAppsettings(existing, incoming)).toThrow(/CONNECTIONSTRINGS/);
  });
});

describe("renderFile with format=appsettings", () => {
  it("produces pretty-printed nested JSON with a trailing newline", () => {
    const content = renderFile({ FOO__BAR: "baz" }, "appsettings", false);
    expect(content.endsWith("\n")).toBe(true);
    expect(JSON.parse(content)).toEqual({ FOO: { BAR: "baz" } });
  });

  it("includes the checksum key when includeHeader is true, omits it when false", () => {
    const withHeader = JSON.parse(renderFile({ FOO: "bar" }, "appsettings", true));
    const withoutHeader = JSON.parse(renderFile({ FOO: "bar" }, "appsettings", false));
    expect(withHeader[APPSETTINGS_CHECKSUM_KEY]).toBeDefined();
    expect(withoutHeader[APPSETTINGS_CHECKSUM_KEY]).toBeUndefined();
  });

  it("threads delimiter/section options through", () => {
    const content = renderFile({ A__B: "v" }, "appsettings", false, { delimiter: "__", section: "Vaultic" });
    expect(JSON.parse(content)).toEqual({ Vaultic: { A: { B: "v" } } });
  });
});

describe("flattenAppsettings", () => {
  it("is the inverse of buildNestedSettings", () => {
    const nested = buildNestedSettings({
      CONNECTIONSTRINGS__DEFAULTCONNECTION: "Server=.;Database=app",
      LOGGING__LOGLEVEL__DEFAULT: "Information",
      ALLOWEDHOSTS: "*",
    });
    expect(flattenAppsettings(nested)).toEqual({
      CONNECTIONSTRINGS__DEFAULTCONNECTION: "Server=.;Database=app",
      LOGGING__LOGLEVEL__DEFAULT: "Information",
      ALLOWEDHOSTS: "*",
    });
  });

  it("respects a custom delimiter", () => {
    expect(flattenAppsettings({ ConnectionStrings: { Default: "x" } }, { delimiter: "::" })).toEqual({
      "ConnectionStrings::Default": "x",
    });
  });

  it("reads only under --section when given, ignoring sibling keys", () => {
    const tree = { Vaultic: { A: { B: "v" } }, Logging: { LogLevel: "Information" } };
    expect(flattenAppsettings(tree, { section: "Vaultic" })).toEqual({ A__B: "v" });
  });

  it("drops the reserved checksum key", () => {
    const tree = { FOO: "bar", [APPSETTINGS_CHECKSUM_KEY]: "deadbeef" };
    expect(flattenAppsettings(tree)).toEqual({ FOO: "bar" });
  });

  it("drops the checksum key scoped under --section", () => {
    const tree = { Vaultic: { FOO: "bar", [APPSETTINGS_CHECKSUM_KEY]: "deadbeef" } };
    expect(flattenAppsettings(tree, { section: "Vaultic" })).toEqual({ FOO: "bar" });
  });

  it("stringifies non-string scalars", () => {
    expect(flattenAppsettings({ Port: 5432, Enabled: true })).toEqual({ Port: "5432", Enabled: "true" });
  });

  it("flattens arrays using their index as a path segment", () => {
    expect(flattenAppsettings({ Hosts: ["a.com", "b.com"] })).toEqual({
      Hosts__0: "a.com",
      Hosts__1: "b.com",
    });
  });

  it("drops null values", () => {
    expect(flattenAppsettings({ FOO: "bar", BAZ: null })).toEqual({ FOO: "bar" });
  });
});

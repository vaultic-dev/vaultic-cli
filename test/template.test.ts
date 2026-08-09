import { describe, it, expect } from "vitest";
import { renderTemplate, TemplateError } from "../src/lib/template.js";

describe("renderTemplate", () => {
  it("substitutes {{.NAME}} placeholders", () => {
    const out = renderTemplate("bind: {{.HOST}}\nport: {{.PORT}}\n", { HOST: "0.0.0.0", PORT: "8080" });
    expect(out).toBe("bind: 0.0.0.0\nport: 8080\n");
  });

  it("throws naming every missing top-level secret referenced directly", () => {
    expect(() => renderTemplate("{{.A}} {{.B}} {{.C}}", { B: "1" })).toThrow(/\bA\b.*\bC\b/s);
  });

  it("does not throw for a secret that exists but is an empty string", () => {
    expect(renderTemplate("[{{.EMPTY}}]", { EMPTY: "" })).toBe("[]");
  });

  it("strips {{/* comments */}} from output", () => {
    expect(renderTemplate("a{{/* not rendered */}}b", {})).toBe("ab");
  });

  it("throws on an unterminated comment", () => {
    expect(() => renderTemplate("{{/* oops }} rest", {})).toThrow(TemplateError);
  });

  describe("{{with .NAME}}...{{end}}", () => {
    it("renders the block when the secret is present", () => {
      const out = renderTemplate("{{with .LOGFILE}}\nlogfile: {{.}}\n{{end}}", { LOGFILE: "/var/log/app.log" });
      expect(out).toBe("\nlogfile: /var/log/app.log\n");
    });

    it("skips the block when the secret is missing", () => {
      expect(renderTemplate("before{{with .LOGFILE}}logfile: {{.}}{{end}}after", {})).toBe("beforeafter");
    });

    it("skips the block when the secret exists but is an empty string", () => {
      expect(renderTemplate("[{{with .LOGFILE}}x{{end}}]", { LOGFILE: "" })).toBe("[]");
    });

    it("does not error for a missing secret referenced only inside a with-block", () => {
      expect(() => renderTemplate("{{with .LOGFILE}}{{.}}{{end}}", {})).not.toThrow();
    });

    it("supports nesting, with the innermost {{.}} resolving against the innermost context", () => {
      const out = renderTemplate("{{with fromjson .ACCESS}}{{with .db}}{{.user}}{{end}}{{end}}", {
        ACCESS: JSON.stringify({ db: { user: "alice" } }),
      });
      expect(out).toBe("alice");
    });

    it("throws {{end}} without a matching {{with}}", () => {
      expect(() => renderTemplate("{{end}}", {})).toThrow(/without a matching/);
    });

    it("throws on an unclosed {{with}} block", () => {
      expect(() => renderTemplate("{{with .A}}x", { A: "1" })).toThrow(/unclosed/);
    });
  });

  describe("tojson", () => {
    it("JSON-encodes a multiline secret onto a single escaped line", () => {
      const out = renderTemplate("key: {{tojson .PRIVATE_KEY}}", { PRIVATE_KEY: "line1\nline2" });
      expect(out).toBe('key: "line1\\nline2"');
    });

    it("is required like a plain substitution when used at the top level", () => {
      expect(() => renderTemplate("{{tojson .MISSING}}", {})).toThrow(/MISSING/);
    });
  });

  describe("fromjson", () => {
    it("parses a JSON secret and binds it as the with-context", () => {
      const out = renderTemplate("{{with fromjson .ACCESS}}user: {{.user}}\npass: {{.pass}}{{end}}", {
        ACCESS: JSON.stringify({ user: "alice", pass: "hunter2" }),
      });
      expect(out).toBe("user: alice\npass: hunter2");
    });

    it("skips the block when the secret is missing (never a hard error)", () => {
      expect(renderTemplate("[{{with fromjson .ACCESS}}x{{end}}]", {})).toBe("[]");
    });

    it("throws when the secret is not valid JSON", () => {
      expect(() => renderTemplate("{{with fromjson .ACCESS}}{{.user}}{{end}}", { ACCESS: "not json" })).toThrow(
        /not valid JSON/
      );
    });

    it("resolves a missing field inside the parsed object to an empty string", () => {
      const out = renderTemplate("[{{with fromjson .ACCESS}}{{.missing}}{{end}}]", {
        ACCESS: JSON.stringify({ user: "alice" }),
      });
      expect(out).toBe("[]");
    });
  });

  it("rejects an expression that isn't a field reference", () => {
    expect(() => renderTemplate("{{NOT_A_FIELD}}", {})).toThrow(/expected a field reference/);
  });
});

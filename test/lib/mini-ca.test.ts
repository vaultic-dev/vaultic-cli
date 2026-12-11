import { describe, it, expect } from "vitest";
import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { X509Certificate } from "node:crypto";
import tls from "node:tls";
import { EphemeralCa } from "../../src/lib/mini-ca.js";

describe("EphemeralCa", () => {
  const ca = new EphemeralCa();

  it("issues a leaf that the CA cert verifies, with the host as SAN", () => {
    const leaf = new X509Certificate(ca.leafFor("api.example.com").cert);
    const root = new X509Certificate(ca.certPem);
    expect(root.ca).toBe(true);
    expect(leaf.ca).toBe(false);
    expect(leaf.verify(root.publicKey)).toBe(true);
    expect(leaf.checkHost("api.example.com")).toBe("api.example.com");
    expect(leaf.checkHost("other.example.com")).toBeUndefined();
    expect(leaf.issuer).toBe(root.subject);
  });

  it("is accepted by OpenSSL as a valid chain for serverAuth", () => {
    const dir = mkdtempSync(join(tmpdir(), "mini-ca-"));
    try {
      writeFileSync(join(dir, "ca.pem"), ca.certPem);
      writeFileSync(join(dir, "leaf.pem"), ca.leafFor("api.example.com").cert);
      const out = execFileSync("openssl", ["verify", "-purpose", "sslserver", "-CAfile", join(dir, "ca.pem"), join(dir, "leaf.pem")], {
        encoding: "utf8",
      });
      expect(out).toContain("OK");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("passes OpenSSL strict verification (what Python 3.13+ enforces)", () => {
    const dir = mkdtempSync(join(tmpdir(), "mini-ca-strict-"));
    try {
      writeFileSync(join(dir, "ca.pem"), ca.certPem);
      writeFileSync(join(dir, "leaf.pem"), ca.leafFor("api.example.com").cert);
      const out = execFileSync("openssl", ["verify", "-x509_strict", "-purpose", "sslserver", "-CAfile", join(dir, "ca.pem"), join(dir, "leaf.pem")], {
        encoding: "utf8",
      });
      expect(out).toContain("OK");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("supports IPv4 literals and caches per host", () => {
    expect(new X509Certificate(ca.leafFor("127.0.0.1").cert).checkIP("127.0.0.1")).toBe("127.0.0.1");
    expect(ca.leafFor("A.example.com")).toBe(ca.leafFor("a.example.com"));
  });

  it("completes a real TLS handshake that validates against the CA", async () => {
    const m = ca.leafFor("localhost");
    const server = tls.createServer({ key: m.key, cert: m.cert }, (s) => s.end("hi"));
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    const port = (server.address() as { port: number }).port;
    const body = await new Promise<string>((resolve, reject) => {
      const c = tls.connect({ host: "127.0.0.1", port, servername: "localhost", ca: ca.certPem }, () => {});
      let d = "";
      c.on("data", (x) => (d += x));
      c.on("end", () => resolve(d));
      c.on("error", reject);
    });
    server.close();
    expect(body).toBe("hi");
  });

  it("a different CA is not trusted", async () => {
    const other = new EphemeralCa();
    const m = ca.leafFor("localhost");
    const server = tls.createServer({ key: m.key, cert: m.cert });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    const port = (server.address() as { port: number }).port;
    await expect(
      new Promise((resolve, reject) => {
        const c = tls.connect({ host: "127.0.0.1", port, servername: "localhost", ca: other.certPem }, () => resolve(true));
        c.on("error", reject);
      })
    ).rejects.toThrow();
    server.close();
  });
});

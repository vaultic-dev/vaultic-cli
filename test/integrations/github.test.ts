import { describe, it, expect, vi } from "vitest";
import sodium from "libsodium-wrappers";
import { GithubClient, encryptForGithub } from "../../src/integrations/github.js";

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

describe("encryptForGithub", () => {
  it("produces a sealed box GitHub's public key can decrypt back to the original value", async () => {
    await sodium.ready;
    const keypair = sodium.crypto_box_keypair();
    const publicKeyBase64 = sodium.to_base64(keypair.publicKey, sodium.base64_variants.ORIGINAL);

    const encrypted = await encryptForGithub(publicKeyBase64, "sk_live_abc123");

    const decrypted = sodium.crypto_box_seal_open(
      sodium.from_base64(encrypted, sodium.base64_variants.ORIGINAL),
      keypair.publicKey,
      keypair.privateKey
    );
    expect(sodium.to_string(decrypted)).toBe("sk_live_abc123");
  });
});

describe("GithubClient", () => {
  it("fetches the public key, lists existing secret names, and PUTs the encrypted value", async () => {
    const calls: Array<{ url: string; init?: RequestInit }> = [];
    const fetchFn = vi.fn(async (url: string, init?: RequestInit) => {
      calls.push({ url, init });
      if (url.endsWith("/public-key")) return jsonResponse({ key_id: "key-123", key: "base64key==" });
      if (url.endsWith("/actions/secrets")) return jsonResponse({ secrets: [{ name: "EXISTING_KEY" }] });
      return jsonResponse({}, 201);
    }) as unknown as typeof fetch;

    const client = new GithubClient({ token: "ghp_test", owner: "acme", repo: "backend-api", fetchFn });

    const publicKey = await client.getPublicKey();
    expect(publicKey).toEqual({ key_id: "key-123", key: "base64key==" });

    const names = await client.listSecretNames();
    expect(names).toEqual(["EXISTING_KEY"]);

    await client.putSecret("NEW_KEY", "encrypted-value==", "key-123");
    const putCall = calls.find((c) => c.url.endsWith("/actions/secrets/NEW_KEY"));
    expect(putCall?.init?.method).toBe("PUT");
    expect(JSON.parse(putCall!.init!.body as string)).toEqual({ encrypted_value: "encrypted-value==", key_id: "key-123" });
    expect((putCall!.init!.headers as Record<string, string>).authorization).toBe("Bearer ghp_test");
  });

  it("targets environment secrets instead of repo secrets when `environment` is set", async () => {
    const fetchFn = vi.fn(async () => jsonResponse({ secrets: [] })) as unknown as typeof fetch;
    const client = new GithubClient({ token: "t", owner: "acme", repo: "api", environment: "production", fetchFn });
    await client.listSecretNames();
    expect(fetchFn).toHaveBeenCalledWith(
      "https://api.github.com/repos/acme/api/environments/production/secrets",
      expect.anything()
    );
  });

  it("throws with the response body on a failed request", async () => {
    const fetchFn = vi.fn(async () => new Response("nope", { status: 403 })) as unknown as typeof fetch;
    const client = new GithubClient({ token: "t", owner: "acme", repo: "api", fetchFn });
    await expect(client.getPublicKey()).rejects.toThrow(/403/);
  });
});

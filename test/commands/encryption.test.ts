import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { buildKeyInput, encryptionDisableCommand, encryptionEnableCommand, parseKeyProvider } from "../../src/commands/encryption.js";

const AWS = {
  provider: "aws",
  key: "arn:aws:kms:eu-west-1:111122223333:key/1",
  set: ["roleArn=arn:aws:iam::111122223333:role/vaultic"],
};

describe("workspace encryption flags", () => {
  it("accepts short provider names", () => {
    expect(parseKeyProvider("aws")).toBe("aws_kms");
    expect(parseKeyProvider("OpenBao")).toBe("hashicorp_vault");
    expect(parseKeyProvider("azure-key-vault")).toBe("azure_key_vault");
    expect(() => parseKeyProvider("oracle")).toThrow(/Unknown provider "oracle"/);
  });

  it("builds the request from --set, reading certificates from files", () => {
    expect(buildKeyInput(AWS)).toEqual({ provider: "aws_kms", externalKeyId: AWS.key, settings: { roleArn: "arn:aws:iam::111122223333:role/vaultic" } });
    const file = path.join(mkdtempSync(path.join(tmpdir(), "vaultic-")), "ca.pem");
    writeFileSync(file, "CERT");
    expect(buildKeyInput({ provider: "vault", key: "k", set: ["address=https://v:8200", "role=r", `caCert=@${file}`] }).settings).toEqual({
      address: "https://v:8200",
      role: "r",
      transitMount: "transit",
      authMount: "jwt",
      caCert: "CERT",
    });
  });

  it("names the flag that is missing or wrong", () => {
    expect(() => buildKeyInput({ provider: "aws", key: "k" })).toThrow(/--set roleArn/);
    expect(() => buildKeyInput({ ...AWS, set: [...AWS.set, "nope=1"] })).toThrow(/nope/);
    expect(() => buildKeyInput({ ...AWS, set: ["roleArn"] })).toThrow(/name=value/);
  });

  it("asks for a confirmation before anything is sent", async () => {
    await expect(encryptionEnableCommand(AWS)).rejects.toThrow(/--acknowledge-key-loss/);
    await expect(encryptionDisableCommand({})).rejects.toThrow(/--yes/);
  });
});

import { SecretClient } from "@azure/keyvault-secrets";
import { DefaultAzureCredential } from "@azure/identity";
import {
  MANAGED_TAG_KEY,
  MANAGED_TAG_VALUE,
  SOURCE_TAG_KEY,
  ORIGINAL_KEY_TAG_KEY,
  toAzureSecretName,
} from "../shared/index.js";

/** Minimal surface of SecretClient this adapter needs — lets tests inject a mock. */
export type AzureKeyVaultSendable = Pick<SecretClient, "listPropertiesOfSecrets" | "setSecret" | "beginDeleteSecret">;

export interface AzureKeyVaultClientOptions {
  /** Auth comes from DefaultAzureCredential's chain (env vars, managed identity, Azure CLI, ...)
   *  — this client never accepts or stores explicit credentials. */
  vaultUrl: string;
  /** `${workspace}/${project}/${environment}`, recorded as the source tag for traceability. */
  source: string;
  client?: AzureKeyVaultSendable;
}

export class AzureKeyVaultClient {
  private client: AzureKeyVaultSendable;
  private source: string;

  constructor(opts: AzureKeyVaultClientOptions) {
    this.client = opts.client ?? new SecretClient(opts.vaultUrl, new DefaultAzureCredential());
    this.source = opts.source;
  }

  /**
   * Vaultic-managed *original* Vaultic keys (not the sanitized Key Vault secret names) — the
   * original key is preserved in a tag since Key Vault names can't hold underscores.
   */
  async listManaged(): Promise<string[]> {
    const keys: string[] = [];
    for await (const props of this.client.listPropertiesOfSecrets()) {
      if (props.tags?.[MANAGED_TAG_KEY] === MANAGED_TAG_VALUE) {
        keys.push(props.tags[ORIGINAL_KEY_TAG_KEY] ?? props.name);
      }
    }
    return keys;
  }

  /** `setSecret` always creates a new version, so create and update are the same call — tags
   *  don't carry forward across versions, so they're re-applied on every write. */
  async upsert(key: string, value: string): Promise<void> {
    await this.client.setSecret(toAzureSecretName(key), value, {
      tags: {
        [MANAGED_TAG_KEY]: MANAGED_TAG_VALUE,
        [SOURCE_TAG_KEY]: this.source,
        [ORIGINAL_KEY_TAG_KEY]: key,
      },
    });
  }

  async remove(key: string): Promise<void> {
    const poller = await this.client.beginDeleteSecret(toAzureSecretName(key));
    await poller.pollUntilDone();
  }
}

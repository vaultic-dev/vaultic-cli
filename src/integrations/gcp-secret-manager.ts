import { SecretManagerServiceClient } from "@google-cloud/secret-manager";
import { MANAGED_TAG_KEY, MANAGED_TAG_VALUE, SOURCE_TAG_KEY, toGcpLabelValue } from "../shared/index.js";

/** Minimal surface of SecretManagerServiceClient this adapter needs — lets tests inject a mock. */
export type GcpSecretManagerSendable = Pick<
  SecretManagerServiceClient,
  "listSecretsAsync" | "createSecret" | "addSecretVersion" | "deleteSecret"
>;

export interface GcpSecretManagerClientOptions {
  /** Auth comes from Application Default Credentials — this client never accepts or stores
   *  explicit credentials. */
  project: string;
  /** Prepended to every Vaultic key to form the GCP secret ID, e.g. "myapp-". */
  prefix?: string;
  /** `${workspace}/${project}/${environment}`, recorded as the source label for traceability. */
  source: string;
  client?: GcpSecretManagerSendable;
}

/** GCP labels only allow lowercase letters, digits, underscores, and hyphens — no colons. */
const MANAGED_LABEL_KEY = toGcpLabelValue(MANAGED_TAG_KEY);
const SOURCE_LABEL_KEY = toGcpLabelValue(SOURCE_TAG_KEY);

export class GcpSecretManagerClient {
  private client: GcpSecretManagerSendable;
  private project: string;
  private prefix: string;
  private source: string;

  constructor(opts: GcpSecretManagerClientOptions) {
    this.client = opts.client ?? new SecretManagerServiceClient();
    this.project = opts.project;
    this.prefix = opts.prefix ?? "";
    this.source = opts.source;
  }

  private parent(): string {
    return `projects/${this.project}`;
  }

  private secretPath(key: string): string {
    return `${this.parent()}/secrets/${this.prefix}${key}`;
  }

  /** Vaultic-managed secret IDs under this prefix, with the prefix stripped back off. */
  async listManaged(): Promise<string[]> {
    const names: string[] = [];
    const iterable = this.client.listSecretsAsync({
      parent: this.parent(),
      filter: `labels.${MANAGED_LABEL_KEY}=${MANAGED_TAG_VALUE}`,
    });
    for await (const secret of iterable) {
      const id = secret.name?.split("/").pop() ?? "";
      if (id.startsWith(this.prefix)) names.push(id.slice(this.prefix.length));
    }
    return names;
  }

  async create(key: string, value: string): Promise<void> {
    await this.client.createSecret({
      parent: this.parent(),
      secretId: `${this.prefix}${key}`,
      secret: {
        replication: { automatic: {} },
        labels: { [MANAGED_LABEL_KEY]: MANAGED_TAG_VALUE, [SOURCE_LABEL_KEY]: toGcpLabelValue(this.source) },
      },
    });
    await this.client.addSecretVersion({
      parent: this.secretPath(key),
      payload: { data: Buffer.from(value, "utf8") },
    });
  }

  async update(key: string, value: string): Promise<void> {
    await this.client.addSecretVersion({
      parent: this.secretPath(key),
      payload: { data: Buffer.from(value, "utf8") },
    });
  }

  async remove(key: string): Promise<void> {
    await this.client.deleteSecret({ name: this.secretPath(key) });
  }
}

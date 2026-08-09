import {
  SecretsManagerClient,
  ListSecretsCommand,
  CreateSecretCommand,
  PutSecretValueCommand,
  DeleteSecretCommand,
} from "@aws-sdk/client-secrets-manager";
import { MANAGED_TAG_KEY, MANAGED_TAG_VALUE, SOURCE_TAG_KEY } from "../shared/index.js";

/** Minimal surface of SecretsManagerClient this adapter needs — lets tests inject a mock. */
export interface AwsSecretsManagerSendable {
  send: SecretsManagerClient["send"];
}

export interface AwsSecretsManagerClientOptions {
  /** Auth comes from the AWS SDK's default credential provider chain (env vars, shared config,
   *  instance/task role, SSO, ...) — this client never accepts or stores explicit credentials. */
  region?: string;
  /** Prepended to every Vaultic key to form the Secrets Manager secret name, e.g. "myapp/". */
  prefix?: string;
  /** `${workspace}/${project}/${environment}`, recorded as the source tag for traceability. */
  source: string;
  client?: AwsSecretsManagerSendable;
}

export class AwsSecretsManagerClient {
  private client: AwsSecretsManagerSendable;
  private prefix: string;
  private source: string;

  constructor(opts: AwsSecretsManagerClientOptions) {
    this.client = opts.client ?? new SecretsManagerClient({ region: opts.region });
    this.prefix = opts.prefix ?? "";
    this.source = opts.source;
  }

  private name(key: string): string {
    return `${this.prefix}${key}`;
  }

  /** Vaultic-managed secret names under this prefix, with the prefix stripped back off. */
  async listManaged(): Promise<string[]> {
    const names: string[] = [];
    let nextToken: string | undefined;
    do {
      const res = await this.client.send(
        new ListSecretsCommand({
          NextToken: nextToken,
          Filters: [
            { Key: "tag-key", Values: [MANAGED_TAG_KEY] },
            { Key: "tag-value", Values: [MANAGED_TAG_VALUE] },
          ],
        })
      );
      for (const secret of res.SecretList ?? []) {
        if (secret.Name?.startsWith(this.prefix)) names.push(secret.Name.slice(this.prefix.length));
      }
      nextToken = res.NextToken;
    } while (nextToken);
    return names;
  }

  async create(key: string, value: string): Promise<void> {
    await this.client.send(
      new CreateSecretCommand({
        Name: this.name(key),
        SecretString: value,
        Tags: [
          { Key: MANAGED_TAG_KEY, Value: MANAGED_TAG_VALUE },
          { Key: SOURCE_TAG_KEY, Value: this.source },
        ],
      })
    );
  }

  async update(key: string, value: string): Promise<void> {
    await this.client.send(new PutSecretValueCommand({ SecretId: this.name(key), SecretString: value }));
  }

  /** Soft-deletes with AWS's default recovery window — never force-deletes without recovery. */
  async remove(key: string): Promise<void> {
    await this.client.send(new DeleteSecretCommand({ SecretId: this.name(key) }));
  }
}

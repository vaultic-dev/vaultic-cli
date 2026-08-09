import {
  SSMClient,
  DescribeParametersCommand,
  PutParameterCommand,
  DeleteParameterCommand,
} from "@aws-sdk/client-ssm";
import { MANAGED_TAG_KEY, MANAGED_TAG_VALUE, SOURCE_TAG_KEY } from "../shared/index.js";

/** Minimal surface of SSMClient this adapter needs — lets tests inject a mock. */
export interface AwsSsmSendable {
  send: SSMClient["send"];
}

export interface AwsSsmClientOptions {
  /** Auth comes from the AWS SDK's default credential provider chain, same as
   *  AwsSecretsManagerClient — this client never accepts or stores explicit credentials. */
  region?: string;
  /** Parameter Store path parameters are written under, e.g. "/myapp/prod/". */
  path: string;
  /** `${workspace}/${project}/${environment}`, recorded as the source tag for traceability. */
  source: string;
  client?: AwsSsmSendable;
}

export class AwsSsmClient {
  private client: AwsSsmSendable;
  private path: string;
  private source: string;

  constructor(opts: AwsSsmClientOptions) {
    this.client = opts.client ?? new SSMClient({ region: opts.region });
    this.path = opts.path.endsWith("/") ? opts.path : `${opts.path}/`;
    this.source = opts.source;
  }

  private name(key: string): string {
    return `${this.path}${key}`;
  }

  /** Vaultic-managed parameter names under this path, with the path stripped back off. */
  async listManaged(): Promise<string[]> {
    const names: string[] = [];
    let nextToken: string | undefined;
    do {
      const res = await this.client.send(
        new DescribeParametersCommand({
          NextToken: nextToken,
          ParameterFilters: [
            { Key: "Path", Option: "Recursive", Values: [this.path.slice(0, -1) || "/"] },
            { Key: `tag:${MANAGED_TAG_KEY}`, Values: [MANAGED_TAG_VALUE] },
          ],
        })
      );
      for (const param of res.Parameters ?? []) {
        if (param.Name?.startsWith(this.path)) names.push(param.Name.slice(this.path.length));
      }
      nextToken = res.NextToken;
    } while (nextToken);
    return names;
  }

  async create(key: string, value: string): Promise<void> {
    await this.client.send(
      new PutParameterCommand({
        Name: this.name(key),
        Value: value,
        Type: "SecureString",
        Tags: [
          { Key: MANAGED_TAG_KEY, Value: MANAGED_TAG_VALUE },
          { Key: SOURCE_TAG_KEY, Value: this.source },
        ],
      })
    );
  }

  async update(key: string, value: string): Promise<void> {
    // `Tags` and `Overwrite` are mutually exclusive on PutParameter — the tags set at creation
    // stick around across overwrites, so there's nothing to re-apply here.
    await this.client.send(
      new PutParameterCommand({ Name: this.name(key), Value: value, Type: "SecureString", Overwrite: true })
    );
  }

  async remove(key: string): Promise<void> {
    await this.client.send(new DeleteParameterCommand({ Name: this.name(key) }));
  }
}

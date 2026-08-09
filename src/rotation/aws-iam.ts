import { serverExecutedPlugin } from './server-executed.js';

/**
 * AWS IAM access key rotation (create, verify, delete old) — executed server-side using the
 * secret's own current credentials; the server never holds ambient AWS credentials, and the
 * CLI never pulls in the AWS SDK. See packages/server/src/rotation/aws-iam.ts.
 */
export const awsIamRotationPlugin = serverExecutedPlugin(
  'aws-iam',
  () =>
    'Rotates an AWS IAM access key: creates a new key, verifies it (GetUser), then deletes the ' +
    "old one — executed server-side using the secret's own current credentials (self-service " +
    "key rotation; no separate admin credentials needed). Treats the secret's current value as " +
    'JSON: {"accessKeyId":"...","secretAccessKey":"..."}. ' +
    'Options: --option region=<region> (default us-east-1).'
);

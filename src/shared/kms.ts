import { z } from 'zod';

// KMS (docs/feature/21-kms.md): keys a workspace uses, through the API, to encrypt and sign its own
// applications' data. The key material never leaves the server.

export const KMS_KEY_TYPES = ['aes-256-gcm', 'hmac-sha256', 'ed25519', 'ecdsa-p256', 'rsa-3072', 'rsa-4096'] as const;
export const KmsKeyTypeSchema = z.enum(KMS_KEY_TYPES);
export type KmsKeyType = z.infer<typeof KmsKeyTypeSchema>;

export const KMS_KEY_TYPE_LABELS: Record<KmsKeyType, string> = {
  'aes-256-gcm': 'AES-256-GCM: encrypt and decrypt',
  'hmac-sha256': 'HMAC-SHA-256: sign and verify with one shared key',
  ed25519: 'Ed25519: sign, verify with the public key',
  'ecdsa-p256': 'ECDSA P-256: sign, verify with the public key',
  'rsa-3072': 'RSA 3072: sign, verify with the public key',
  'rsa-4096': 'RSA 4096: sign, verify with the public key',
};

/** JWS names. The first one of a type is its default. */
export const KMS_ALGORITHMS = {
  'aes-256-gcm': [],
  'hmac-sha256': ['HS256'],
  ed25519: ['EdDSA'],
  'ecdsa-p256': ['ES256'],
  'rsa-3072': ['PS256', 'RS256'],
  'rsa-4096': ['PS256', 'RS256'],
} as const satisfies Record<KmsKeyType, readonly string[]>;
export const KmsAlgorithmSchema = z.enum(['HS256', 'EdDSA', 'ES256', 'PS256', 'RS256']);
export type KmsAlgorithm = z.infer<typeof KmsAlgorithmSchema>;

export const KMS_OPERATIONS = ['encrypt', 'decrypt', 'rewrap', 'data-key', 'sign', 'verify'] as const;
export const KmsOperationSchema = z.enum(KMS_OPERATIONS);
export type KmsOperation = z.infer<typeof KmsOperationSchema>;

export const kmsOperationsOf = (type: KmsKeyType): KmsOperation[] =>
  type === 'aes-256-gcm' ? ['encrypt', 'decrypt', 'rewrap', 'data-key'] : ['sign', 'verify'];

export const KmsKeyNameSchema = z
  .string()
  .regex(/^[a-z0-9][a-z0-9-]{0,62}$/, 'Use lower-case letters, digits and "-", at most 63 characters');

/** What a service token or workload identity rule may do: "<key or *>:<operation or *>". */
export const KmsScopeSchema = z
  .string()
  .regex(
    new RegExp(`^(\\*|[a-z0-9][a-z0-9-]{0,62}):(\\*|${KMS_OPERATIONS.join('|')})$`),
    `Use "key:operation", with "*" for any key or operation. Operations: ${KMS_OPERATIONS.join(', ')}`
  );
export const KmsScopesSchema = z.array(KmsScopeSchema).max(100);

/** `operation` null asks whether the key may be seen at all. */
export function kmsScopeAllows(scopes: readonly string[], key: string, operation: KmsOperation | null): boolean {
  return scopes.some(s => {
    const [k, op] = s.split(':');
    return (k === '*' || k === key) && (operation === null || op === '*' || op === operation);
  });
}

export const KMS_MAX_MESSAGE_BYTES = 64 * 1024;
export const KMS_DELETION_DAYS = { min: 7, max: 30, default: 30 } as const;

const rotationDays = z.number().int().min(1).max(3650).nullable();
const description = z.string().trim().max(500).nullable();

export const CreateKmsKeyRequestSchema = z.object({
  name: KmsKeyNameSchema,
  type: KmsKeyTypeSchema,
  description: description.default(null),
  /** makes a new version this often; null = only by hand */
  rotationDays: rotationDays.default(null),
  /** also writes every use to the audit log */
  logUses: z.boolean().default(false),
});
export type CreateKmsKeyRequest = z.input<typeof CreateKmsKeyRequestSchema>;

export const UpdateKmsKeyRequestSchema = z
  .object({
    description: description.optional(),
    enabled: z.boolean().optional(),
    rotationDays: rotationDays.optional(),
    /** older versions no longer decrypt or verify */
    minVersion: z.number().int().positive().optional(),
    logUses: z.boolean().optional(),
  })
  .strict();
export type UpdateKmsKeyRequest = z.input<typeof UpdateKmsKeyRequestSchema>;

export const ScheduleKmsDeletionRequestSchema = z.object({
  days: z.number().int().min(KMS_DELETION_DAYS.min).max(KMS_DELETION_DAYS.max).default(KMS_DELETION_DAYS.default),
});

export const KmsKeyStateSchema = z.enum(['enabled', 'disabled', 'pending_deletion', 'deleted']);
export type KmsKeyState = z.infer<typeof KmsKeyStateSchema>;

export const KmsKeySchema = z.object({
  id: z.string(),
  name: z.string(),
  type: KmsKeyTypeSchema,
  description: z.string().nullable(),
  state: KmsKeyStateSchema,
  currentVersion: z.number().int(),
  minVersion: z.number().int(),
  rotationDays: z.number().int().nullable(),
  nextRotationAt: z.string().nullable(),
  logUses: z.boolean(),
  deletionAt: z.string().nullable(),
  createdAt: z.string(),
});
export type KmsKey = z.infer<typeof KmsKeySchema>;

export const KmsKeyDetailSchema = KmsKeySchema.extend({
  versions: z.array(
    z.object({
      version: z.number().int(),
      createdAt: z.string(),
      /** asymmetric keys only */
      publicKeyPem: z.string().nullable(),
      publicKeyJwk: z.record(z.string(), z.unknown()).nullable(),
    })
  ),
});
export type KmsKeyDetail = z.infer<typeof KmsKeyDetailSchema>;

const base64 = z
  .string()
  .max(Math.ceil(KMS_MAX_MESSAGE_BYTES / 3) * 4)
  .regex(/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/, 'Must be base64');
const context = z.record(z.string().min(1).max(256), z.string().max(1024)).refine(c => Object.keys(c).length <= 32, 'At most 32 entries').default({});
const ciphertext = z.string().max(100_000).regex(/^vltk:[1-9]\d{0,8}:[A-Za-z0-9_-]+$/, 'Not a Vaultic KMS ciphertext');

export const KmsEncryptRequestSchema = z.object({ plaintext: base64, context });
export const KmsDecryptRequestSchema = z.object({ ciphertext, context });
export const KmsDataKeyRequestSchema = z.object({ context });
export const KmsSignRequestSchema = z.object({ message: base64, algorithm: KmsAlgorithmSchema.optional() });
export const KmsVerifyRequestSchema = z.object({
  message: base64,
  signature: base64,
  algorithm: KmsAlgorithmSchema.optional(),
  /** the version that signed; leave out to try all of them */
  version: z.number().int().positive().optional(),
});

export interface KmsCiphertextResponse {
  ciphertext: string;
  version: number;
}
export interface KmsPlaintextResponse {
  plaintext: string;
  version: number;
}
export type KmsDataKeyResponse = KmsCiphertextResponse & KmsPlaintextResponse;
export interface KmsSignResponse {
  signature: string;
  algorithm: KmsAlgorithm;
  version: number;
}
export interface KmsVerifyResponse {
  valid: boolean;
  /** the version that matched */
  version: number | null;
}

/** One caller's calls to one key within one hour. */
export interface KmsKeyUsage {
  hour: string;
  operation: KmsOperation;
  actor: string;
  count: number;
  failures: number;
}

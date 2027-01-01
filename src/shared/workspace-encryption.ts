import { z } from 'zod';

// Per-workspace BYOK (docs/features/Implemented/15-per-workspace-byok.md): the workspace's key-encryption key
// is wrapped by a key the customer controls.

export const WorkspaceEncryptionStatusSchema = z.enum([
  /** Vaultic holds the key */
  'vaultic_managed',
  /** the setup was started; Vaultic still holds the key */
  'pending',
  /** the customer's key is in use, but Vaultic's old copy is not deleted yet */
  'migrating',
  'active',
  /** the customer's KMS refuses Vaultic: nothing can be decrypted */
  'unavailable',
]);
export type WorkspaceEncryptionStatus = z.infer<typeof WorkspaceEncryptionStatusSchema>;

/** Where a customer's own key can live. */
export const CUSTOMER_KEY_PROVIDERS = ['aws_kms', 'gcp_kms', 'azure_key_vault', 'hashicorp_vault', 'https', 'kmip'] as const;
export const CustomerKeyProviderSchema = z.enum(CUSTOMER_KEY_PROVIDERS);
export type CustomerKeyProvider = z.infer<typeof CustomerKeyProviderSchema>;

export const CUSTOMER_KEY_PROVIDER_LABELS: Record<CustomerKeyProvider, string> = {
  aws_kms: 'AWS KMS',
  gcp_kms: 'Google Cloud KMS',
  azure_key_vault: 'Azure Key Vault',
  hashicorp_vault: 'HashiCorp Vault / OpenBao',
  https: 'HTTPS endpoint',
  kmip: 'KMIP key manager',
};

const text = z.string().trim().min(1).max(2048);
const optionalText = z.string().trim().max(2048).optional();
/** PEM certificates; not secret */
const pem = z.string().trim().max(20_000);
const pathSegment = z
  .string()
  .trim()
  .min(1)
  .max(256)
  .regex(/^[\w.-]+(\/[\w.-]+)*$/, 'Use letters, digits, ".", "_", "-" and "/" only');

/** `externalKeyId` names the key at the provider; `settings` is how Vaultic reaches it. Nothing in
 *  here is secret: Vaultic never takes a customer's credentials. */
export const WorkspaceKeyInputSchema = z.discriminatedUnion('provider', [
  z.object({
    provider: z.literal('aws_kms'),
    /** KMS key ARN */
    externalKeyId: text,
    settings: z.object({ roleArn: text }).strict(),
  }),
  z.object({
    provider: z.literal('gcp_kms'),
    /** projects/…/locations/…/keyRings/…/cryptoKeys/… */
    externalKeyId: text,
    settings: z
      .object({
        /** projects/<number>/locations/global/workloadIdentityPools/…/providers/… */
        workloadIdentityProvider: text,
      })
      .strict(),
  }),
  z.object({
    provider: z.literal('azure_key_vault'),
    /** https://<vault>.vault.azure.net/keys/<name> */
    externalKeyId: text,
    settings: z.object({ tenantId: z.string().trim().uuid(), clientId: z.string().trim().uuid() }).strict(),
  }),
  z.object({
    provider: z.literal('hashicorp_vault'),
    /** name of the Transit key */
    externalKeyId: pathSegment,
    settings: z
      .object({
        address: text,
        role: pathSegment,
        transitMount: pathSegment.default('transit'),
        authMount: pathSegment.default('jwt'),
        namespace: optionalText,
        caCert: pem.optional(),
      })
      .strict(),
  }),
  z.object({
    provider: z.literal('https'),
    /** base URL; Vaultic calls <url>/encrypt and <url>/decrypt */
    externalKeyId: text,
    settings: z.object({ caCert: pem.optional() }).strict(),
  }),
  z.object({
    provider: z.literal('kmip'),
    /** unique identifier of the key */
    externalKeyId: z.string().trim().min(1).max(256),
    settings: z
      .object({
        host: z.string().trim().min(1).max(253),
        port: z
          .string()
          .regex(/^\d{1,5}$/)
          .default('5696'),
        /** CA that signed the server's certificate */
        caCert: pem.min(1),
        /** Vaultic's certificate, signed by the key manager's CA. Leave out to use the self-signed one. */
        clientCert: pem.optional(),
      })
      .strict(),
  }),
]);
export type WorkspaceKeyInput = z.infer<typeof WorkspaceKeyInputSchema>;

/** Enabling or changing the key. The owner must say they know a deleted key can't be recovered. */
export const EnableWorkspaceKeySchema = z.intersection(
  WorkspaceKeyInputSchema,
  z.object({ acknowledgeKeyLoss: z.literal(true) })
);
export type EnableWorkspaceKey = z.infer<typeof EnableWorkspaceKeySchema>;

export const WorkspaceEncryptionSchema = z.object({
  provider: z.enum(['vaultic', ...CUSTOMER_KEY_PROVIDERS]),
  status: WorkspaceEncryptionStatusSchema,
  externalKeyId: z.string().nullable(),
  settings: z.record(z.string(), z.string()).nullable(),
  /** what this server can offer; the others need server configuration */
  availableProviders: z.array(CustomerKeyProviderSchema),
  /** what the customer's side must trust */
  identity: z.object({
    workspaceId: z.string(),
    /** AWS: who to name in the role's trust policy, and the external ID it must require */
    awsPrincipalArn: z.string().nullable(),
    externalId: z.string().nullable(),
    /** Google, Azure, Vault, HTTPS: Vaultic signs in with a short-lived token from this issuer */
    issuer: z.string().nullable(),
    subject: z.string(),
    /** KMIP: Vaultic's client certificate for this workspace, and a request to have it signed */
    kmipClientCert: z.string().nullable(),
    kmipClientCsr: z.string().nullable(),
  }),
  lastCheckedAt: z.string().nullable(),
  lastError: z.string().nullable(),
  /** when the workspace key itself was last replaced */
  rotatedAt: z.string().nullable(),
});
export type WorkspaceEncryption = z.infer<typeof WorkspaceEncryptionSchema>;

/** One call Vaultic made to the customer's key. */
export const WorkspaceKeyUseSchema = z.object({
  id: z.string(),
  at: z.string(),
  provider: CustomerKeyProviderSchema,
  externalKeyId: z.string(),
  operation: z.enum(['encrypt', 'decrypt']),
  purpose: z.enum(['access', 'check', 'verify', 'enable', 'change', 'rotate']),
  outcome: z.enum(['success', 'denied', 'transient']),
  error: z.string().nullable(),
  durationMs: z.number(),
});
export type WorkspaceKeyUse = z.infer<typeof WorkspaceKeyUseSchema>;

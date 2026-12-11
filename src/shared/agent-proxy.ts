import { z } from 'zod';

/**
 * Secretless credential proxy for AI agents (docs/feature/02-secretless-agent-proxy.md): an agent
 * asks Vaultic to make an outbound HTTP call "using service X"; the server injects the credential,
 * forwards, scrubs the value from the response and returns it. The agent never sees the secret.
 */

export const PROXY_MAX_RESPONSE_BYTES_CEILING = 5 * 1024 * 1024;
export const PROXY_DEFAULT_MAX_RESPONSE_BYTES = 1024 * 1024;
/** Cap on the agent-supplied request body (bytes of the UTF-8 string). */
export const PROXY_MAX_REQUEST_BODY_BYTES = 1024 * 1024;

export const PROXIED_SERVICE_NAME_REGEX = /^[a-z0-9][a-z0-9-]{0,62}$/;

const HttpMethodSchema = z.enum(['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD']);
export type ProxyHttpMethod = z.infer<typeof HttpMethodSchema>;

/** Exact host (`api.stripe.com`) or a single-label-prefix wildcard (`*.example.com`). */
const HostPatternSchema = z
  .string()
  .trim()
  .toLowerCase()
  .regex(
    /^(\*\.)?[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/,
    'expected a hostname such as "api.stripe.com" or "*.example.com"'
  );

export const ProxyInjectionSchema = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('header'),
    /** Header the credential is written to, e.g. "Authorization". */
    name: z.string().regex(/^[A-Za-z0-9-]+$/, 'invalid header name'),
    /** `{{value}}` is replaced with the secret, e.g. "Bearer {{value}}". */
    template: z.string().includes('{{value}}', { message: 'template must contain {{value}}' }),
  }),
  z.object({
    type: z.literal('basic'),
    /** Secret key holding the username; when omitted the secret itself is the username and the
     *  password is empty (the Stripe convention). */
    usernameKey: z.string().optional(),
  }),
  z.object({
    type: z.literal('query'),
    param: z.string().min(1).max(128),
  }),
  /** OAuth2 client-credentials: the service's secret is the *client secret*; Vaultic fetches (and
   *  caches) an access token and sends `Authorization: Bearer <token>`. The token endpoint's host
   *  must be one of the service's `allowedHosts`. */
  z.object({
    type: z.literal('oauth2'),
    tokenUrl: z.string().url().startsWith('https://', { message: 'tokenUrl must be https' }),
    /** Secret key holding the OAuth client id. */
    clientIdKey: z.string().min(1),
    scope: z.string().max(500).optional(),
  }),
  /** Dynamic-secret injection: the service's `secretKey` names a *dynamic secret* in the same
   *  environment. Vaultic issues (and caches) a short-lived lease for the calling agent and builds
   *  the request's auth from the lease's fields — for APIs, DB-over-HTTP endpoints and similar that
   *  accept a per-lease credential. At least one of `headers` / `basic` is required. */
  z.object({
      type: z.literal('dynamic'),
      /** `{{field}}` placeholders are filled from the lease's value, e.g. `Bearer {{token}}`. */
      headers: z
        .array(
          z.object({
            name: z.string().regex(/^[A-Za-z0-9-]+$/, 'invalid header name'),
            template: z.string().min(1).max(1000),
          })
        )
        .max(5)
        .default([]),
      /** HTTP Basic built from two lease fields. */
      basic: z.object({ usernameField: z.string().min(1), passwordField: z.string().min(1) }).optional(),
      /** Lease lifetime requested (clamped to the dynamic secret's own limits). Default 15 minutes. */
      ttlSeconds: z.number().int().min(60).max(3600).optional(),
    }),
]).superRefine((v, ctx) => {
  if (v.type === 'dynamic' && v.headers.length === 0 && v.basic === undefined) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'provide at least one header template or basic fields' });
  }
});
export type ProxyInjection = z.infer<typeof ProxyInjectionSchema>;

export const CreateProxiedServiceRequestSchema = z.object({
  name: z.string().regex(PROXIED_SERVICE_NAME_REGEX, 'lowercase letters, digits and hyphens only'),
  projectSlug: z.string(),
  environmentSlug: z.string(),
  secretKey: z.string().min(1),
  allowedHosts: z.array(HostPatternSchema).min(1),
  allowedMethods: z.array(HttpMethodSchema).default([]),
  /** Path globs: `*` matches within one segment, `**` across segments. [] = all paths. */
  allowedPaths: z.array(z.string().startsWith('/')).default([]),
  injection: ProxyInjectionSchema,
  scrubResponse: z.boolean().default(true),
  maxResponseBytes: z.number().int().positive().max(PROXY_MAX_RESPONSE_BYTES_CEILING).default(PROXY_DEFAULT_MAX_RESPONSE_BYTES),
  /** Call the target from the environment's Gateway instead of the server (private networks).
   *  Requires an approved Gateway assigned to the environment at call time. */
  viaGateway: z.boolean().default(false),
});
export type CreateProxiedServiceRequest = z.infer<typeof CreateProxiedServiceRequestSchema>;

export const UpdateProxiedServiceRequestSchema = z.object({
  secretKey: z.string().min(1).optional(),
  allowedHosts: z.array(HostPatternSchema).min(1).optional(),
  allowedMethods: z.array(HttpMethodSchema).optional(),
  allowedPaths: z.array(z.string().startsWith('/')).optional(),
  injection: ProxyInjectionSchema.optional(),
  scrubResponse: z.boolean().optional(),
  maxResponseBytes: z.number().int().positive().max(PROXY_MAX_RESPONSE_BYTES_CEILING).optional(),
  viaGateway: z.boolean().optional(),
  disabled: z.boolean().optional(),
});
export type UpdateProxiedServiceRequest = z.infer<typeof UpdateProxiedServiceRequestSchema>;

/** Config only — never the secret value. */
export const ProxiedServiceSchema = z.object({
  id: z.string(),
  name: z.string(),
  projectId: z.string(),
  environmentId: z.string(),
  secretKey: z.string(),
  allowedHosts: z.array(z.string()),
  allowedMethods: z.array(z.string()),
  allowedPaths: z.array(z.string()),
  injection: ProxyInjectionSchema,
  scrubResponse: z.boolean(),
  maxResponseBytes: z.number().int(),
  viaGateway: z.boolean(),
  disabledAt: z.string().nullable(),
  createdAt: z.string(),
});
export type ProxiedService = z.infer<typeof ProxiedServiceSchema>;

/** What an agent may learn about a service: no secret key name, no injection details. */
export const AgentVisibleProxiedServiceSchema = z.object({
  name: z.string(),
  allowedHosts: z.array(z.string()),
  allowedMethods: z.array(z.string()),
  allowedPaths: z.array(z.string()),
});
export type AgentVisibleProxiedService = z.infer<typeof AgentVisibleProxiedServiceSchema>;

export const CreateProxyGrantRequestSchema = z.object({
  service: z.string(),
});
export type CreateProxyGrantRequest = z.infer<typeof CreateProxyGrantRequestSchema>;

export const AgentProxyRequestSchema = z.object({
  service: z.string(),
  method: HttpMethodSchema,
  url: z.string().url(),
  headers: z.record(z.string()).optional(),
  body: z.string().optional(),
});
export type AgentProxyRequest = z.infer<typeof AgentProxyRequestSchema>;

export const AgentProxyResponseSchema = z.object({
  status: z.number().int(),
  headers: z.record(z.string()),
  body: z.string(),
  truncated: z.boolean(),
});
export type AgentProxyResponse = z.infer<typeof AgentProxyResponseSchema>;

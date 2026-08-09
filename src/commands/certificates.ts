import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { ApiClient } from '../lib/api.js';
import { appBase, certManagerBase } from '../lib/context.js';
import { requireProjectConfig } from '../lib/project-config.js';

interface CertificateSummary {
  id: string;
  commonName: string;
  subjectAlternativeNames: string[];
  source: string;
  purpose: string;
  keyType: string;
  version: number;
  serialNumber: string | null;
  fingerprintSha256: string | null;
  notBefore: string | null;
  notAfter: string | null;
  expiresAt: string | null;
  revokedAt: string | null;
  hasPrivateKey: boolean | null;
}

interface CertificateFetchResponse {
  commonName: string;
  version: number;
  certificatePem: string;
  chainPem: string | null;
  privateKeyPem: string | null;
}

interface CertificateAuthorityResponse {
  id: string;
  name: string;
  keyType: string;
  rootCertificatePem: string;
  intermediateCertificatePem: string;
  chainPem: string;
  createdAt: string;
}

interface CertificateProfileResponse {
  id: string;
  name: string;
  caId: string;
  caName: string;
  purpose: string;
  keyType: string;
  defaultValidityDays: number;
  renewalThresholdDays: number;
  autoRenewDefault: boolean;
  createdAt: string;
}

interface ApplicationResponse {
  id: string;
  slug: string;
  name: string;
  description: string | null;
  createdAt: string;
}

interface AcmeOrderResponse {
  id: string;
  commonName: string;
  subjectAlternativeNames: string[];
  keyType: string;
  directoryUrl: string;
  status: string;
  certificateId: string | null;
  error: string | null;
  dnsChallenges: Array<{
    domain: string;
    wildcard: boolean;
    dnsRecordName: string;
    dnsRecordType: 'TXT';
    dnsRecordValue: string;
  }>;
  createdAt: string;
}

async function resolveCaId(api: ApiClient, cfg: { workspace: string }, name: string): Promise<string> {
  const cas = await api.get<CertificateAuthorityResponse[]>(`${certManagerBase(cfg)}/ca`);
  const match = cas.find(ca => ca.name === name || ca.id === name);
  if (!match) throw new Error(`No certificate authority named "${name}" — run \`vaultic ca list\` first`);
  return match.id;
}

async function resolveProfileId(api: ApiClient, cfg: { workspace: string }, name: string): Promise<string> {
  const profiles = await api.get<CertificateProfileResponse[]>(`${certManagerBase(cfg)}/profiles`);
  const match = profiles.find(p => p.name === name || p.id === name);
  if (!match) throw new Error(`No certificate profile named "${name}" — run \`vaultic profiles list\` first`);
  return match.id;
}

// ---- CA -------------------------------------------------------------------

export async function caInitCommand(opts: { name?: string; keyType?: string }) {
  const cfg = requireProjectConfig();
  const api = new ApiClient();
  const ca = await api.post<CertificateAuthorityResponse>(`${certManagerBase(cfg)}/ca`, {
    name: opts.name ?? 'internal-ca',
    keyType: opts.keyType,
  });
  console.log(`Created certificate authority "${ca.name}" (${ca.keyType})`);
  console.log(`Trust chain created at ${ca.createdAt}`);
}

export async function caListCommand(opts: { json?: boolean }) {
  const cfg = requireProjectConfig();
  const api = new ApiClient();
  const cas = await api.get<CertificateAuthorityResponse[]>(`${certManagerBase(cfg)}/ca`);
  if (opts.json) {
    console.log(JSON.stringify(cas, null, 2));
    return;
  }
  for (const ca of cas) console.log(`${ca.name}  ${ca.keyType}  ${ca.createdAt}`);
}

export async function caShowCommand(name: string, opts: { out?: string }) {
  const cfg = requireProjectConfig();
  const api = new ApiClient();
  const caId = await resolveCaId(api, cfg, name);
  const ca = await api.get<CertificateAuthorityResponse>(`${certManagerBase(cfg)}/ca/${caId}`);
  if (opts.out) {
    writeFileSync(opts.out, ca.chainPem, { mode: 0o644 });
    console.log(`Wrote CA chain to ${opts.out}`);
    return;
  }
  console.log(ca.chainPem.trim());
}

// ---- Applications -----------------------------------------------------------

export async function appsCreateCommand(
  slug: string,
  opts: { name?: string; description?: string }
) {
  const cfg = requireProjectConfig();
  const api = new ApiClient();
  const application = await api.post<ApplicationResponse>(`${certManagerBase(cfg)}/applications`, {
    slug,
    name: opts.name ?? slug,
    description: opts.description,
  });
  console.log(`Created application "${application.name}" (${application.slug})`);
}

export async function appsListCommand(opts: { json?: boolean }) {
  const cfg = requireProjectConfig();
  const api = new ApiClient();
  const applications = await api.get<ApplicationResponse[]>(`${certManagerBase(cfg)}/applications`);
  if (opts.json) {
    console.log(JSON.stringify(applications, null, 2));
    return;
  }
  for (const a of applications) console.log(`${a.slug}  ${a.name}`);
}

// ---- Certificate Profiles -----------------------------------------------------

export async function profilesCreateCommand(
  name: string,
  opts: {
    ca: string;
    purpose?: string;
    keyType?: string;
    days?: string;
    renewBeforeDays?: string;
    autoRenew?: boolean;
  }
) {
  const cfg = requireProjectConfig();
  const api = new ApiClient();
  const caId = await resolveCaId(api, cfg, opts.ca);
  const profile = await api.post<CertificateProfileResponse>(`${certManagerBase(cfg)}/profiles`, {
    name,
    caId,
    purpose: opts.purpose ?? 'tls-server',
    keyType: opts.keyType ?? 'ec-p256',
    defaultValidityDays: opts.days ? Number(opts.days) : 90,
    renewalThresholdDays: opts.renewBeforeDays ? Number(opts.renewBeforeDays) : 30,
    autoRenewDefault: opts.autoRenew ?? false,
  });
  console.log(`Created certificate profile "${profile.name}" (CA: ${profile.caName})`);
}

export async function profilesListCommand(opts: { json?: boolean }) {
  const cfg = requireProjectConfig();
  const api = new ApiClient();
  const profiles = await api.get<CertificateProfileResponse[]>(`${certManagerBase(cfg)}/profiles`);
  if (opts.json) {
    console.log(JSON.stringify(profiles, null, 2));
    return;
  }
  for (const p of profiles)
    console.log(`${p.name}  ca=${p.caName}  ${p.purpose}  ${p.keyType}  ${p.defaultValidityDays}d`);
}

// ---- Certificates -----------------------------------------------------------

export async function certsIssueCommand(
  commonName: string,
  opts: {
    app: string;
    profile: string;
    san?: string[];
    days?: string;
    keyType?: string;
    purpose?: string;
    autoRenew?: boolean;
    renewBeforeDays?: string;
  }
) {
  const cfg = requireProjectConfig();
  const api = new ApiClient();
  const certificateProfileId = await resolveProfileId(api, cfg, opts.profile);
  const cert = await api.post<CertificateSummary>(
    `${appBase(cfg, opts.app)}/certificates`,
    {
      commonName,
      subjectAlternativeNames: opts.san ?? [],
      certificateProfileId,
      validityDays: opts.days ? Number(opts.days) : undefined,
      keyType: opts.keyType,
      purpose: opts.purpose,
      autoRenew: opts.autoRenew,
      renewalThresholdDays: opts.renewBeforeDays ? Number(opts.renewBeforeDays) : undefined,
    }
  );
  console.log(
    `Issued ${cert.commonName} in ${opts.app} (${cert.keyType}, expires ${cert.notAfter})`
  );
}

export async function certsImportCommand(
  commonName: string,
  opts: {
    app: string;
    cert: string;
    key?: string;
    chain?: string;
    san?: string[];
    purpose?: string;
  }
) {
  const cfg = requireProjectConfig();
  const api = new ApiClient();
  const cert = await api.post<CertificateSummary>(
    `${appBase(cfg, opts.app)}/certificates/import`,
    {
      commonName,
      subjectAlternativeNames: opts.san ?? [],
      certificatePem: readFileSync(opts.cert, 'utf8'),
      privateKeyPem: opts.key ? readFileSync(opts.key, 'utf8') : undefined,
      chainPem: opts.chain ? readFileSync(opts.chain, 'utf8') : undefined,
      purpose: opts.purpose ?? 'tls-server',
    }
  );
  console.log(
    `Imported ${cert.commonName} in ${opts.app} (expires ${cert.notAfter})`
  );
}

export async function certsListCommand(opts: { app: string; json?: boolean }) {
  const cfg = requireProjectConfig();
  const api = new ApiClient();
  const certs = await api.get<CertificateSummary[]>(`${appBase(cfg, opts.app)}/certificates`);
  if (opts.json) {
    console.log(JSON.stringify(certs, null, 2));
    return;
  }
  for (const cert of certs) {
    const status = cert.revokedAt
      ? `revoked ${cert.revokedAt}`
      : cert.expiresAt && new Date(cert.expiresAt) < new Date()
        ? 'expired'
        : 'active';
    console.log(
      `${cert.commonName}  ${cert.source}  ${cert.purpose}  v${cert.version}  ${status}  expires ${cert.notAfter}`
    );
  }
}

export async function certsGetCommand(
  commonName: string,
  opts: { app: string; json?: boolean }
) {
  const cfg = requireProjectConfig();
  const api = new ApiClient();
  const cert = await api.get<CertificateSummary>(
    `${appBase(cfg, opts.app)}/certificates/${encodeURIComponent(commonName)}`
  );
  if (opts.json) {
    console.log(JSON.stringify(cert, null, 2));
    return;
  }
  console.log(`${cert.commonName}`);
  console.log(`  source: ${cert.source}`);
  console.log(`  purpose: ${cert.purpose}`);
  console.log(`  key type: ${cert.keyType}`);
  console.log(`  version: ${cert.version}`);
  console.log(`  serial: ${cert.serialNumber}`);
  console.log(`  fingerprint: ${cert.fingerprintSha256}`);
  console.log(`  valid: ${cert.notBefore} -> ${cert.notAfter}`);
  if (cert.subjectAlternativeNames.length)
    console.log(`  SANs: ${cert.subjectAlternativeNames.join(', ')}`);
}

export async function certsFetchCommand(
  commonName: string,
  opts: { app: string; out?: string; json?: boolean }
) {
  const cfg = requireProjectConfig();
  const api = new ApiClient();
  const cert = await api.get<CertificateFetchResponse>(
    `${appBase(cfg, opts.app)}/certificates/${encodeURIComponent(commonName)}/fetch`
  );
  if (opts.json) {
    console.log(JSON.stringify(cert, null, 2));
    return;
  }
  if (opts.out) {
    mkdirSync(opts.out, { recursive: true, mode: 0o700 });
    writeFileSync(path.join(opts.out, 'cert.pem'), cert.certificatePem, {
      mode: 0o644,
    });
    if (cert.chainPem)
      writeFileSync(path.join(opts.out, 'chain.pem'), cert.chainPem, {
        mode: 0o644,
      });
    if (cert.privateKeyPem)
      writeFileSync(path.join(opts.out, 'key.pem'), cert.privateKeyPem, {
        mode: 0o600,
      });
    console.log(`Wrote certificate files to ${opts.out}`);
    return;
  }
  console.log(cert.certificatePem.trim());
  if (cert.chainPem) console.log(cert.chainPem.trim());
  if (cert.privateKeyPem) console.log(cert.privateKeyPem.trim());
}

export async function certsRenewCommand(
  commonName: string,
  opts: { app: string; days?: string; graceDays?: string }
) {
  const cfg = requireProjectConfig();
  const api = new ApiClient();
  const cert = await api.post<CertificateSummary>(
    `${appBase(cfg, opts.app)}/certificates/${encodeURIComponent(commonName)}/renew`,
    {
      validityDays: opts.days ? Number(opts.days) : 90,
      graceWindowDays: opts.graceDays ? Number(opts.graceDays) : undefined,
    }
  );
  console.log(
    `Renewed ${cert.commonName} in ${opts.app} (v${cert.version}, expires ${cert.notAfter})`
  );
}

export async function certsRevokeCommand(
  commonName: string,
  opts: { app: string; reason?: string }
) {
  const cfg = requireProjectConfig();
  const api = new ApiClient();
  await api.post(
    `${appBase(cfg, opts.app)}/certificates/${encodeURIComponent(commonName)}/revoke`,
    { reason: opts.reason }
  );
  console.log(`Revoked ${commonName} in ${opts.app}`);
}

export async function certsAcmeStartCommand(
  commonName: string,
  opts: {
    app: string;
    email: string;
    san?: string[];
    keyType?: string;
    directoryUrl?: string;
    json?: boolean;
  }
) {
  const cfg = requireProjectConfig();
  const api = new ApiClient();
  const order = await api.post<AcmeOrderResponse>(
    `${appBase(cfg, opts.app)}/certificates/acme/orders`,
    {
      commonName,
      subjectAlternativeNames: opts.san ?? [],
      contactEmail: opts.email,
      keyType: opts.keyType ?? 'ec-p256',
      directoryUrl: opts.directoryUrl,
    }
  );
  if (opts.json) {
    console.log(JSON.stringify(order, null, 2));
    return;
  }
  printAcmeOrder(order);
}

export async function certsAcmeListCommand(opts: {
  app: string;
  json?: boolean;
}) {
  const cfg = requireProjectConfig();
  const api = new ApiClient();
  const orders = await api.get<AcmeOrderResponse[]>(
    `${appBase(cfg, opts.app)}/certificates/acme/orders`
  );
  if (opts.json) {
    console.log(JSON.stringify(orders, null, 2));
    return;
  }
  for (const order of orders)
    console.log(
      `${order.id}  ${order.commonName}  ${order.status}  ${order.createdAt}`
    );
}

export async function certsAcmeShowCommand(
  orderId: string,
  opts: { app: string; json?: boolean }
) {
  const cfg = requireProjectConfig();
  const api = new ApiClient();
  const order = await api.get<AcmeOrderResponse>(
    `${appBase(cfg, opts.app)}/certificates/acme/orders/${orderId}`
  );
  if (opts.json) {
    console.log(JSON.stringify(order, null, 2));
    return;
  }
  printAcmeOrder(order);
}

export async function certsAcmeFinalizeCommand(
  orderId: string,
  opts: { app: string; json?: boolean }
) {
  const cfg = requireProjectConfig();
  const api = new ApiClient();
  const order = await api.post<AcmeOrderResponse>(
    `${appBase(cfg, opts.app)}/certificates/acme/orders/${orderId}/finalize`
  );
  if (opts.json) {
    console.log(JSON.stringify(order, null, 2));
    return;
  }
  console.log(
    `Finalized ACME order ${order.id} for ${order.commonName} (${order.status})`
  );
}

function printAcmeOrder(order: AcmeOrderResponse) {
  console.log(`ACME order ${order.id}`);
  console.log(`  common name: ${order.commonName}`);
  console.log(`  status: ${order.status}`);
  console.log(`  directory: ${order.directoryUrl}`);
  if (order.error) console.log(`  error: ${order.error}`);
  console.log(
    '\nCreate these DNS TXT records, wait for propagation, then run:'
  );
  console.log(`  vaultic certs acme finalize ${order.id} --app ${'<app>'}`);
  for (const challenge of order.dnsChallenges) {
    console.log(`\n${challenge.dnsRecordName}`);
    console.log(`  type: ${challenge.dnsRecordType}`);
    console.log(`  value: ${challenge.dnsRecordValue}`);
  }
}

import { createHash, createSign, generateKeyPairSync, randomBytes, type KeyObject } from "node:crypto";
import { isIP } from "node:net";

/**
 * A minimal, dependency-free certificate authority for `vaultic agent-proxy run`'s TLS
 * interception. The CA is created fresh for every run, lives only in this process's memory (its
 * private key is never written anywhere) and is trusted only by the one child process the CLI
 * launches, so there is no standing CA to steal. Only the CA's *public* certificate touches disk.
 *
 * Hand-rolled DER keeps the supply chain small for a tool whose job is handling credentials; the
 * output is checked against OpenSSL and a real TLS handshake in test/lib/mini-ca.test.ts.
 */

// ---------- DER ----------

const derLen = (n: number): Buffer => {
  if (n < 0x80) return Buffer.from([n]);
  const bytes: number[] = [];
  for (let v = n; v > 0; v = Math.floor(v / 256)) bytes.unshift(v & 0xff);
  return Buffer.from([0x80 | bytes.length, ...bytes]);
};
const tlv = (tag: number, ...parts: Buffer[]): Buffer => {
  const body = Buffer.concat(parts);
  return Buffer.concat([Buffer.from([tag]), derLen(body.length), body]);
};
const seq = (...p: Buffer[]) => tlv(0x30, ...p);
const set = (...p: Buffer[]) => tlv(0x31, ...p);
const int = (b: Buffer) => tlv(0x02, b[0] & 0x80 ? Buffer.concat([Buffer.from([0]), b]) : b);
const bool = (v: boolean) => tlv(0x01, Buffer.from([v ? 0xff : 0x00]));
const octets = (b: Buffer) => tlv(0x04, b);
const utf8 = (s: string) => tlv(0x0c, Buffer.from(s, "utf8"));
const bits = (unused: number, b: Buffer) => tlv(0x03, Buffer.from([unused]), b);
const NULL = Buffer.from([0x05, 0x00]);

function oid(dotted: string): Buffer {
  const parts = dotted.split(".").map(Number);
  const out: number[] = [parts[0] * 40 + parts[1]];
  for (const n of parts.slice(2)) {
    const enc: number[] = [n & 0x7f];
    for (let v = n >>> 7; v > 0; v >>>= 7) enc.unshift((v & 0x7f) | 0x80);
    out.push(...enc);
  }
  return tlv(0x06, Buffer.from(out));
}

const utcTime = (d: Date): Buffer => {
  const p = (n: number) => String(n).padStart(2, "0");
  return tlv(0x17, Buffer.from(`${p(d.getUTCFullYear() % 100)}${p(d.getUTCMonth() + 1)}${p(d.getUTCDate())}${p(d.getUTCHours())}${p(d.getUTCMinutes())}${p(d.getUTCSeconds())}Z`));
};

const OID_CN = "2.5.4.3";
const OID_SHA256_RSA = "1.2.840.113549.1.1.11";
const name = (cn: string) => seq(set(seq(oid(OID_CN), utf8(cn))));
const sigAlg = () => seq(oid(OID_SHA256_RSA), NULL);
const extension = (id: string, critical: boolean, value: Buffer) =>
  seq(oid(id), ...(critical ? [bool(true)] : []), octets(value));

function sanValue(host: string): Buffer {
  const ipKind = isIP(host);
  if (ipKind === 4) return tlv(0x87, Buffer.from(host.split(".").map(Number)));
  if (ipKind === 6) throw new Error("IPv6 literal hosts are not supported");
  return tlv(0x82, Buffer.from(host, "ascii"));
}

/** Subject/Authority Key Identifier: SHA-1 of the SPKI. OpenSSL's strict mode (Python 3.13+ turns
 *  it on by default) rejects chains whose leaf lacks an AKI or whose CA lacks an SKI. */
const keyId = (publicKey: KeyObject): Buffer =>
  createHash("sha1").update(publicKey.export({ type: "spki", format: "der" })).digest();

function certificate(opts: {
  subject: string;
  issuer: string;
  publicKey: KeyObject;
  signingKey: KeyObject;
  /** Public half of `signingKey`, for the leaf's Authority Key Identifier. */
  issuerPublicKey: KeyObject;
  isCa: boolean;
  host?: string;
  days: number;
}): Buffer {
  const now = Date.now();
  const serial = randomBytes(16);
  serial[0] &= 0x7f; // positive
  serial[0] |= 0x01; // non-zero

  const ski = extension("2.5.29.14", false, tlv(0x04, keyId(opts.publicKey)));
  const aki = extension("2.5.29.35", false, seq(tlv(0x80, keyId(opts.issuerPublicKey))));
  const extensions = opts.isCa
    ? [
        extension("2.5.29.19", true, seq(bool(true))), // basicConstraints: CA
        ski,
        aki,
        extension("2.5.29.15", true, bits(1, Buffer.from([0x06]))), // keyCertSign, cRLSign
      ]
    : [
        extension("2.5.29.19", true, seq()), // basicConstraints: not a CA
        extension("2.5.29.15", true, bits(5, Buffer.from([0xa0]))), // digitalSignature, keyEncipherment
        ski,
        aki,
        extension("2.5.29.37", false, seq(oid("1.3.6.1.5.5.7.3.1"))), // serverAuth
        extension("2.5.29.17", false, seq(sanValue(opts.host!))),
      ];

  const tbs = seq(
    tlv(0xa0, int(Buffer.from([2]))), // v3
    int(serial),
    sigAlg(),
    name(opts.issuer),
    seq(utcTime(new Date(now - 5 * 60_000)), utcTime(new Date(now + opts.days * 86_400_000))),
    name(opts.subject),
    opts.publicKey.export({ type: "spki", format: "der" }),
    tlv(0xa3, seq(...extensions))
  );
  const signature = createSign("sha256").update(tbs).sign(opts.signingKey);
  return seq(tbs, sigAlg(), bits(0, signature));
}

const pem = (label: string, der: Buffer) =>
  `-----BEGIN ${label}-----\n${der.toString("base64").replace(/(.{64})/g, "$1\n").trimEnd()}\n-----END ${label}-----\n`;

// ---------- CA ----------

export interface LeafMaterial {
  /** PEM private key (shared by all leaves of one CA — they are short-lived and local). */
  key: string;
  /** PEM leaf certificate. */
  cert: string;
}

export class EphemeralCa {
  readonly certPem: string;
  private readonly caKey: KeyObject;
  private readonly caPublic: KeyObject;
  private readonly leafKeyPem: string;
  private readonly leafPublic: KeyObject;
  private readonly leaves = new Map<string, LeafMaterial>();

  constructor(cn = `Vaultic agent proxy (ephemeral ${randomBytes(4).toString("hex")})`) {
    const ca = generateKeyPairSync("rsa", { modulusLength: 2048 });
    this.caKey = ca.privateKey;
    this.caPublic = ca.publicKey;
    this.certPem = pem(
      "CERTIFICATE",
      certificate({ subject: cn, issuer: cn, publicKey: ca.publicKey, signingKey: ca.privateKey, issuerPublicKey: ca.publicKey, isCa: true, days: 2 })
    );
    // Key generation dominates cost, so every leaf shares one key pair.
    const leaf = generateKeyPairSync("rsa", { modulusLength: 2048 });
    this.leafKeyPem = leaf.privateKey.export({ type: "pkcs8", format: "pem" }) as string;
    this.leafPublic = leaf.publicKey;
    this.cn = cn;
  }
  private readonly cn: string;

  leafFor(host: string): LeafMaterial {
    const h = host.toLowerCase();
    let m = this.leaves.get(h);
    if (!m) {
      m = {
        key: this.leafKeyPem,
        cert: pem(
          "CERTIFICATE",
          certificate({ subject: h, issuer: this.cn, publicKey: this.leafPublic, signingKey: this.caKey, issuerPublicKey: this.caPublic, isCa: false, host: h, days: 1 })
        ),
      };
      this.leaves.set(h, m);
    }
    return m;
  }
}

// Alexa request verification for a skill hosted as an HTTPS web service, exactly the checks Amazon requires
// (https://developer.amazon.com/docs/alexa/custom-skills/host-a-custom-skill-as-a-web-service.html):
//   1. SignatureCertChainUrl: https, host s3.amazonaws.com, path under /echo.api/, port 443 (or none), no credentials, normalized path
//   2. the PEM chain from that URL: leaf and chain unexpired, leaf SAN has echo-api.amazon.com, chain links verify up to a trusted root
//   3. Signature-256 (RSA-SHA256; the older SHA-1 `Signature` header only when -256 is absent) over the raw body, with the leaf's public key
//   4. request.timestamp within 150 s of now
//   5. the skill's application id equals ALEXA_SKILL_ID (so another developer's skill can't call this endpoint)
// Anything else is refused with 400 and the reason stays in the log, never in the answer.
import { X509Certificate, verify as cryptoVerify } from 'node:crypto';
import { rootCertificates } from 'node:tls';

export const ALEXA_TIMESTAMP_TOLERANCE_SEC = 150;
const MAX_CERT_BYTES = 32 * 1024;

export type VerifyResult = { ok: true; body: AlexaEnvelope } | { ok: false; reason: string };

/** the parts of an Alexa request envelope this server reads (everything else is ignored) */
export interface AlexaEnvelope {
  version?: string;
  session?: { new?: boolean; sessionId?: string; application?: { applicationId?: string }; user?: { userId?: string; accessToken?: string }; attributes?: Record<string, unknown> };
  context?: { System?: { application?: { applicationId?: string }; user?: { userId?: string; accessToken?: string }; device?: { deviceId?: string; supportedInterfaces?: Record<string, unknown> } } };
  request?: {
    type?: string;
    requestId?: string;
    timestamp?: string;
    locale?: string;
    intent?: { name?: string; confirmationStatus?: string; slots?: Record<string, { name?: string; value?: string; resolutions?: unknown } | undefined> };
    reason?: string;
    error?: unknown;
  };
}

/** the certificate URL rules; returns the normalized URL or null */
export function checkCertUrl(raw: string | undefined): string | null {
  if (!raw || raw.length > 512) return null;
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    return null;
  }
  if (u.protocol !== 'https:' || u.hostname.toLowerCase() !== 's3.amazonaws.com') return null;
  if (u.port && u.port !== '443') return null;
  if (u.username || u.password) return null;
  // URL() already collapsed "/echo.api/../x" and %2e segments in the path, so a startsWith check is on the final path
  if (!u.pathname.startsWith('/echo.api/')) return null;
  return u.href;
}

let defaultRoots: X509Certificate[] | undefined;
const parseAll = (pems: readonly string[]) => pems.map((p) => new X509Certificate(p));

function splitPem(pem: string): string[] {
  return pem.match(/-----BEGIN CERTIFICATE-----[\s\S]+?-----END CERTIFICATE-----/g) ?? [];
}

/** leaf first. Throws a short reason string when the chain is not acceptable. */
export function checkChain(pem: string, now: number, roots?: string[]): X509Certificate {
  const parts = splitPem(pem);
  if (!parts.length || parts.length > 6) throw new Error('chain size');
  const chain = parseAll(parts);
  for (const c of chain) {
    if (now < Date.parse(c.validFrom) || now > Date.parse(c.validTo)) throw new Error('certificate expired or not yet valid');
  }
  const leaf = chain[0]!;
  if (!/(^|,\s*)DNS:echo-api\.amazon\.com(,|$)/.test(leaf.subjectAltName ?? '')) throw new Error('certificate is not for echo-api.amazon.com');
  for (let i = 0; i < chain.length - 1; i++) if (!chain[i]!.verify(chain[i + 1]!.publicKey)) throw new Error('broken chain');
  const trusted = roots ? parseAll(roots) : (defaultRoots ??= parseAll(rootCertificates));
  const last = chain[chain.length - 1]!;
  const anchored = trusted.some((r) => r.fingerprint256 === last.fingerprint256 || (last.issuer === r.subject && last.verify(r.publicKey)));
  if (!anchored) throw new Error('chain does not end at a trusted root');
  return leaf;
}

export interface VerifyOptions {
  skillId: string;
  now?: number;
  /** tests: replace the download of the PEM chain */
  fetchCert?: (url: string) => Promise<string>;
  /** tests: trusted roots (PEM) instead of Node's bundled set */
  roots?: string[];
}

interface Cached {
  leaf: X509Certificate;
  until: number;
}
const certCache = new Map<string, Cached>();

async function downloadCert(url: string, fetchImpl: typeof fetch): Promise<string> {
  const r = await fetchImpl(url, { signal: AbortSignal.timeout(5000), redirect: 'error' });
  if (!r.ok) throw new Error(`certificate download ${r.status}`);
  const buf = Buffer.from(await r.arrayBuffer());
  if (buf.length > MAX_CERT_BYTES) throw new Error('certificate chain too large');
  return buf.toString('utf8');
}

export function makeVerifier(opts: VerifyOptions, fetchImpl: typeof fetch = fetch) {
  const fetchCert = opts.fetchCert ?? ((u: string) => downloadCert(u, fetchImpl));
  return async function verifyAlexaRequest(headers: Record<string, string | string[] | undefined>, rawBody: Buffer): Promise<VerifyResult> {
    const h = (k: string) => {
      const v = headers[k];
      return Array.isArray(v) ? v[0] : v;
    };
    const now = opts.now ?? Date.now();
    const url = checkCertUrl(h('signaturecertchainurl'));
    if (!url) return { ok: false, reason: 'bad certificate url' };
    const sig256 = h('signature-256');
    const sig1 = h('signature');
    const sig = sig256 ?? sig1;
    if (!sig || sig.length > 1024) return { ok: false, reason: 'no signature' };
    let leaf: X509Certificate;
    try {
      const hit = certCache.get(url);
      if (hit && hit.until > now && !opts.fetchCert && !opts.roots) leaf = hit.leaf;
      else {
        leaf = checkChain(await fetchCert(url), now, opts.roots);
        // the signing certificate is reused for its whole life (Amazon rotates it rarely): don't download per request
        if (!opts.fetchCert && !opts.roots) {
          if (certCache.size > 8) certCache.clear();
          certCache.set(url, { leaf, until: Math.min(Date.parse(leaf.validTo), now + 6 * 3600_000) });
        }
      }
    } catch (e) {
      return { ok: false, reason: `certificate: ${(e as Error).message}` };
    }
    let signature: Buffer;
    try {
      signature = Buffer.from(sig, 'base64');
    } catch {
      return { ok: false, reason: 'signature encoding' };
    }
    let good = false;
    try {
      good = cryptoVerify(sig256 ? 'sha256' : 'sha1', rawBody, leaf.publicKey, signature);
    } catch {
      good = false;
    }
    if (!good) return { ok: false, reason: 'signature mismatch' };
    let body: AlexaEnvelope;
    try {
      body = JSON.parse(rawBody.toString('utf8')) as AlexaEnvelope;
    } catch {
      return { ok: false, reason: 'body is not JSON' };
    }
    const ts = Date.parse(body.request?.timestamp ?? '');
    if (!Number.isFinite(ts) || Math.abs(now - ts) > ALEXA_TIMESTAMP_TOLERANCE_SEC * 1000) return { ok: false, reason: 'stale or missing timestamp' };
    const app = body.session?.application?.applicationId ?? body.context?.System?.application?.applicationId;
    if (!app || app !== opts.skillId) return { ok: false, reason: 'wrong skill id' };
    return { ok: true, body };
  };
}

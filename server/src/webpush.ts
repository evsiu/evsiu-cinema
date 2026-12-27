// Web Push without a dependency: RFC 8291 message encryption (aes128gcm, RFC 8188) + RFC 8292 VAPID, on node:crypto.
// Used for "Ready to watch" when a profile pressed "Notify me when it's ready" and the browser allowed notifications
// (secure context only: https://media.evsiu.com, or the installed PWA). Tested by decrypting with the receiver's key
// in tests/unit/webpush.test.ts.
import { createCipheriv, createECDH, createHmac, createPrivateKey, generateKeyPairSync, randomBytes, sign } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export interface PushSubscriptionJson {
  endpoint: string;
  keys: { p256dh: string; auth: string };
}

export interface VapidKeys {
  /** uncompressed P-256 point, base64url (the browser's applicationServerKey) */
  publicKey: string;
  /** JWK `d`, base64url */
  privateKey: string;
}

const b64u = (b: Buffer): string => b.toString('base64url');
const unb64u = (s: string): Buffer => Buffer.from(s, 'base64url');
const hmac = (key: Buffer, data: Buffer): Buffer => createHmac('sha256', key).update(data).digest();

export function generateVapid(): VapidKeys {
  const { publicKey, privateKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const pub = publicKey.export({ format: 'jwk' });
  const priv = privateKey.export({ format: 'jwk' });
  return { publicKey: b64u(Buffer.concat([Buffer.from([4]), unb64u(pub.x!), unb64u(pub.y!)])), privateKey: priv.d! };
}

/** VAPID keys from VAPID_PUBLIC_KEY / VAPID_PRIVATE_KEY, else generated once and kept in the cache dir */
export function loadVapid(cacheDir: string, env: NodeJS.ProcessEnv = process.env): VapidKeys {
  if (env.VAPID_PUBLIC_KEY && env.VAPID_PRIVATE_KEY) return { publicKey: env.VAPID_PUBLIC_KEY, privateKey: env.VAPID_PRIVATE_KEY };
  const f = join(cacheDir, '.vapid.json');
  try {
    if (existsSync(f)) return JSON.parse(readFileSync(f, 'utf8')) as VapidKeys;
    mkdirSync(cacheDir, { recursive: true });
    const k = generateVapid();
    writeFileSync(f, JSON.stringify(k), { mode: 0o600 });
    return k;
  } catch {
    return generateVapid();
  }
}

/** RFC 8292: `Authorization: vapid t=<JWT ES256>, k=<public key>` for the push service's origin */
export function vapidAuthorization(endpoint: string, keys: VapidKeys, subject: string, now = Date.now()): string {
  const aud = new URL(endpoint).origin;
  const header = b64u(Buffer.from(JSON.stringify({ typ: 'JWT', alg: 'ES256' })));
  const payload = b64u(Buffer.from(JSON.stringify({ aud, exp: Math.floor(now / 1000) + 12 * 3600, sub: subject })));
  const pub = unb64u(keys.publicKey);
  const key = createPrivateKey({ key: { kty: 'EC', crv: 'P-256', d: keys.privateKey, x: b64u(pub.subarray(1, 33)), y: b64u(pub.subarray(33, 65)) }, format: 'jwk' });
  const sig = sign('sha256', Buffer.from(`${header}.${payload}`), { key, dsaEncoding: 'ieee-p1363' });
  return `vapid t=${header}.${payload}.${b64u(sig)}, k=${keys.publicKey}`;
}

/** RFC 8291 §3.4 + RFC 8188: one aes128gcm record (payloads here are < 4 KB) */
export function encryptPayload(sub: PushSubscriptionJson, plaintext: Buffer, salt = randomBytes(16)): Buffer {
  const uaPublic = unb64u(sub.keys.p256dh);
  const authSecret = unb64u(sub.keys.auth);
  const ecdh = createECDH('prime256v1');
  const asPublic = ecdh.generateKeys();
  const shared = ecdh.computeSecret(uaPublic);
  const prkKey = hmac(authSecret, shared);
  const ikm = hmac(prkKey, Buffer.concat([Buffer.from('WebPush: info\0'), uaPublic, asPublic, Buffer.from([1])]));
  const prk = hmac(salt, ikm);
  const cek = hmac(prk, Buffer.concat([Buffer.from('Content-Encoding: aes128gcm\0'), Buffer.from([1])])).subarray(0, 16);
  const nonce = hmac(prk, Buffer.concat([Buffer.from('Content-Encoding: nonce\0'), Buffer.from([1])])).subarray(0, 12);
  const c = createCipheriv('aes-128-gcm', cek, nonce);
  // 0x02 = last record delimiter, no padding
  const body = Buffer.concat([c.update(Buffer.concat([plaintext, Buffer.from([2])])), c.final(), c.getAuthTag()]);
  const rs = Buffer.alloc(4);
  rs.writeUInt32BE(4096);
  return Buffer.concat([salt, rs, Buffer.from([asPublic.length]), asPublic, body]);
}

export interface PushResult {
  ok: boolean;
  status: number;
  /** 404 / 410: the subscription is gone — delete it */
  gone: boolean;
}

export async function sendPush(sub: PushSubscriptionJson, payload: unknown, keys: VapidKeys, subject: string, fetchImpl: typeof fetch = fetch, ttlSec = 24 * 3600): Promise<PushResult> {
  const body = encryptPayload(sub, Buffer.from(JSON.stringify(payload)));
  const r = await fetchImpl(sub.endpoint, {
    method: 'POST',
    headers: {
      authorization: vapidAuthorization(sub.endpoint, keys, subject),
      'content-encoding': 'aes128gcm',
      'content-type': 'application/octet-stream',
      ttl: String(ttlSec),
      urgency: 'normal',
    },
    body: new Uint8Array(body),
    // a push service that hangs must not hold up everybody else's notifications
    signal: AbortSignal.timeout(10_000),
  });
  return { ok: r.status >= 200 && r.status < 300, status: r.status, gone: r.status === 404 || r.status === 410 };
}

/** push endpoints are the browser vendors' push services; refuse anything else (no SSRF into the LAN) */
export function allowedPushEndpoint(endpoint: string, extra: string[] = []): boolean {
  try {
    const u = new URL(endpoint);
    if (u.protocol !== 'https:') return false;
    const h = u.hostname;
    return (
      /(^|\.)fcm\.googleapis\.com$/.test(h) ||
      /(^|\.)push\.services\.mozilla\.com$/.test(h) ||
      /(^|\.)notify\.windows\.com$/.test(h) ||
      /(^|\.)push\.apple\.com$/.test(h) ||
      /(^|\.)android\.googleapis\.com$/.test(h) ||
      extra.includes(h)
    );
  } catch {
    return false;
  }
}

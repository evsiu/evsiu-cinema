// Admin two-factor authentication: TOTP (RFC 6238, SHA-1, 6 digits, 30 s — what every authenticator app does).
// Secrets are encrypted at rest (AES-256-GCM, key = HKDF of the install secret) and each code's time step can only be
// used once (replay protection in StateDb.useTotpStep).
import { createCipheriv, createDecipheriv, createHmac, hkdfSync, randomBytes, timingSafeEqual } from 'node:crypto';

const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

export function base32Encode(buf: Buffer): string {
  let bits = 0;
  let value = 0;
  let out = '';
  for (const b of buf) {
    value = (value << 8) | b;
    bits += 8;
    while (bits >= 5) {
      out += B32[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) out += B32[(value << (5 - bits)) & 31];
  return out;
}

export function base32Decode(s: string): Buffer {
  const clean = s.toUpperCase().replace(/[^A-Z2-7]/g, '');
  let bits = 0;
  let value = 0;
  const out: number[] = [];
  for (const c of clean) {
    value = (value << 5) | B32.indexOf(c);
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 255);
      bits -= 8;
    }
  }
  return Buffer.from(out);
}

/** RFC 4226 HOTP */
export function hotp(secret: Buffer, counter: number, digits = 6): string {
  const msg = Buffer.alloc(8);
  msg.writeBigUInt64BE(BigInt(counter));
  const h = createHmac('sha1', secret).update(msg).digest();
  const off = h[h.length - 1] & 0xf;
  const bin = ((h[off] & 0x7f) << 24) | (h[off + 1] << 16) | (h[off + 2] << 8) | h[off + 3];
  return String(bin % 10 ** digits).padStart(digits, '0');
}

const totpStep = (now = Date.now(), period = 30) => Math.floor(now / 1000 / period);

export function totp(secret: Buffer, now = Date.now(), period = 30): string {
  return hotp(secret, totpStep(now, period));
}

/** The matching time step within ±`window` steps (clock drift), or null. Constant-time compare. */
export function verifyTotp(secret: Buffer, code: string, now = Date.now(), window = 1): number | null {
  const c = code.replace(/\s/g, '');
  if (!/^\d{6}$/.test(c)) return null;
  const step = totpStep(now);
  for (let d = -window; d <= window; d++) {
    const want = Buffer.from(hotp(secret, step + d));
    if (timingSafeEqual(want, Buffer.from(c))) return step + d;
  }
  return null;
}

export function newSecret(): Buffer {
  return randomBytes(20);
}

export function otpauthUri(secret: Buffer, account: string, issuer = 'evsiu Media'): string {
  return `otpauth://totp/${encodeURIComponent(issuer)}:${encodeURIComponent(account)}?secret=${base32Encode(secret)}&issuer=${encodeURIComponent(issuer)}&algorithm=SHA1&digits=6&period=30`;
}

/** AES-256-GCM with a key derived from the install secret; output "iv.tag.ciphertext" (base64url). */
export class SecretBox {
  private key: Buffer;
  /** `purpose` separates keys: the TOTP secrets and the Setup page's keys never share one */
  constructor(installSecret: Buffer, purpose: { salt: string; info: string } = { salt: 'evsiu-totp', info: 'totp-secret-v1' }) {
    this.key = Buffer.from(hkdfSync('sha256', installSecret, Buffer.from(purpose.salt), Buffer.from(purpose.info), 32));
  }
  seal(plain: Buffer): string {
    const iv = randomBytes(12);
    const c = createCipheriv('aes-256-gcm', this.key, iv);
    const enc = Buffer.concat([c.update(plain), c.final()]);
    return [iv, c.getAuthTag(), enc].map((b) => b.toString('base64url')).join('.');
  }
  open(sealed: string): Buffer {
    const [iv, tag, enc] = sealed.split('.').map((s) => Buffer.from(s, 'base64url'));
    const d = createDecipheriv('aes-256-gcm', this.key, iv);
    d.setAuthTag(tag);
    return Buffer.concat([d.update(enc), d.final()]);
  }
}

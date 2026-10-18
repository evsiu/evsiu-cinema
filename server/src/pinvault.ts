// App PINs: a short PIN (4–8 digits) that unlocks a profile without typing its Jellyfin password.
// The Jellyfin password is entered once, verified against Jellyfin, then sealed with AES-256-GCM under a key derived
// from the install secret; the PIN itself is stored only as a salted scrypt hash. Wrong PINs count against the same
// LoginGuard lockout as passwords. Changing the Jellyfin password makes the sealed copy fail → the app asks for the
// password again (and drops the stale PIN).
import { createCipheriv, createDecipheriv, hkdfSync, randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';
import type { StateDb } from './state';

export const PIN_RE = /^\d{4,8}$/;

export class PinVault {
  private key: Buffer;
  constructor(private state: StateDb, installSecret: Buffer) {
    this.key = Buffer.from(hkdfSync('sha256', installSecret, Buffer.from('evsiu-app-pin'), Buffer.from('jellyfin-password-v1'), 32));
  }

  has(profile: string): boolean {
    return !!this.state.appPin(profile);
  }
  profiles(): Set<string> {
    return this.state.appPinProfiles();
  }

  set(profile: string, pin: string, password: string): void {
    if (!PIN_RE.test(pin)) throw new Error('PIN must be 4–8 digits');
    const salt = randomBytes(16);
    const hash = scryptSync(pin, salt, 32, { N: 16384, r: 8, p: 1 });
    const iv = randomBytes(12);
    const c = createCipheriv('aes-256-gcm', this.key, iv);
    c.setAAD(Buffer.from(profile));
    const enc = Buffer.concat([c.update(password, 'utf8'), c.final()]);
    // the PIN's length rides along (salt.hash.length) so the pad can submit at the right digit; older rows have none
    this.state.setAppPin(profile, `${salt.toString('base64url')}.${hash.toString('base64url')}.${pin.length}`, [iv, c.getAuthTag(), enc].map((b) => b.toString('base64url')).join('.'));
  }

  /** the app PIN's length (4–8), when the row records it */
  length(profile: string): number | undefined {
    const n = Number(this.state.appPin(profile)?.pinHash.split('.')[2]);
    return Number.isInteger(n) && n >= 4 && n <= 8 ? n : undefined;
  }

  clear(profile: string): void {
    this.state.clearAppPin(profile);
  }

  /** the Jellyfin password if `pin` is this profile's app PIN, else null */
  unlock(profile: string, pin: string): string | null {
    const row = this.state.appPin(profile);
    if (!row || !PIN_RE.test(pin)) return null;
    const [salt, want] = row.pinHash.split('.').map((s) => Buffer.from(s, 'base64url'));
    const got = scryptSync(pin, salt, 32, { N: 16384, r: 8, p: 1 });
    if (got.length !== want.length || !timingSafeEqual(got, want)) return null;
    const [iv, tag, enc] = row.pwEnc.split('.').map((s) => Buffer.from(s, 'base64url'));
    const d = createDecipheriv('aes-256-gcm', this.key, iv);
    d.setAAD(Buffer.from(profile));
    d.setAuthTag(tag);
    return Buffer.concat([d.update(enc), d.final()]).toString('utf8');
  }
}

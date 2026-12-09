// Guests from outside the household (9 Dec 2026, thread "Let guests watch together safely").
//
// A guest reaches the BFF on its own port (GUEST_PORT): the tailnet policy lets a shared Tailscale user reach only that
// port, so whatever the guest's address looks like, the port says "guest". On it:
//   - the profile list shows only the invited profiles this device redeemed (a signed device key, `x-evsiu-guest`);
//     household profiles (made by the admin, no invite) are never listed and can't be signed in to;
//   - a session of a household profile is refused, admin and 2FA calls are refused;
//   - every session counts as remote (the per-profile bitrate cap away from home applies).
// Watch-party links carry a signed ticket naming one SyncPlay group and the play page, valid for a few hours: opening it
// lets that session join that group even though the guest's circle (security review F15) is not the household's.
import { createHmac, timingSafeEqual } from 'node:crypto';
import type { IncomingMessage } from 'node:http';
import { createServer, type Server } from 'node:net';

export { GUEST_HEADER } from '../../../shared/api';

/** Accept connections on `port` into the same HTTP server, so every route is shared and `isGuest` can tell by the socket's local port. */
export function listenGuestPort(http: { emit(event: 'connection', socket: unknown): boolean }, port: number, host: string): Promise<Server> {
  const srv = createServer((sock) => http.emit('connection', sock));
  return new Promise((resolve, reject) => {
    srv.once('error', reject);
    srv.listen(port, host, () => resolve(srv));
  });
}

/** this request came in on the guest port */
export function isGuest(raw: IncomingMessage, guestPort: number): boolean {
  return guestPort > 0 && raw.socket?.localPort === guestPort;
}

const b64 = (s: string) => Buffer.from(s).toString('base64url');
const unb64 = (s: string) => Buffer.from(s, 'base64url').toString();

class Sealed<T> {
  constructor(private secret: Buffer, private purpose: string) {}
  private mac(body: string): string {
    return createHmac('sha256', this.secret).update(`${this.purpose}\n${body}`).digest('base64url').slice(0, 32);
  }
  seal(v: T): string {
    const body = b64(JSON.stringify(v));
    return `${body}.${this.mac(body)}`;
  }
  open(token: string | undefined | null): T | null {
    if (!token || typeof token !== 'string' || token.length > 4096) return null;
    const [body, sig, extra] = token.split('.');
    if (!body || !sig || extra !== undefined) return null;
    const a = Buffer.from(this.mac(body));
    const b = Buffer.from(sig);
    if (a.length !== b.length || !timingSafeEqual(a, b)) return null;
    try {
      return JSON.parse(unb64(body)) as T;
    } catch {
      return null;
    }
  }
}

/** The device key a guest's browser keeps: the invited profiles it redeemed. */
export class GuestKeys {
  private s: Sealed<{ p: string[] }>;
  constructor(secret: Buffer) {
    this.s = new Sealed(secret, 'guest-device');
  }
  issue(profileIds: string[]): string {
    return this.s.seal({ p: [...new Set(profileIds)].slice(-12) });
  }
  profiles(token: string | string[] | undefined): string[] {
    const v = this.s.open(Array.isArray(token) ? token[0] : token);
    return Array.isArray(v?.p) ? v!.p.filter((x) => typeof x === 'string') : [];
  }
}

export interface PartyTicket {
  /** SyncPlay group id */
  g: string;
  /** the play page to open, e.g. /play/tmdb-movie-603?episode=… */
  p: string;
  /** expiry (ms since epoch) */
  x: number;
}

/** only an app play page: never an absolute URL or another route */
export function safePlayPath(path: unknown): string | null {
  if (typeof path !== 'string' || path.length > 400) return null;
  if (!/^\/play\/[A-Za-z0-9%._~:-]+(\?[A-Za-z0-9%._~:=&-]*)?$/.test(path)) return null;
  // the joining device decides for itself whether to resume or restart, and joins the group through `party`
  const [p, qs = ''] = path.split('?');
  const keep = qs.split('&').filter((kv) => kv && !/^(party|restart|flow)=/.test(kv));
  return keep.length ? `${p}?${keep.join('&')}` : p;
}

export class PartyTickets {
  private s: Sealed<PartyTicket>;
  constructor(secret: Buffer, private now: () => number = Date.now) {
    this.s = new Sealed(secret, 'watch-party');
  }
  issue(groupId: string, path: string, ttlMs = 6 * 3_600_000): string {
    return this.s.seal({ g: groupId, p: path, x: this.now() + ttlMs });
  }
  open(token: string | undefined): PartyTicket | null {
    const t = this.s.open(token);
    if (!t || typeof t.g !== 'string' || typeof t.x !== 'number' || t.x < this.now()) return null;
    const p = safePlayPath(t.p);
    return p ? { ...t, p } : null;
  }
}

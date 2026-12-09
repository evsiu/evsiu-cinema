// Per-profile (and per-IP) rate limits: token buckets per class. Generous for browsing, strict for the things that
// cost money/disk or can be abused (requests to Seerr, admin actions, invite redemption, 2FA attempts).
export interface BucketSpec {
  /** tokens per minute */
  perMinute: number;
  burst: number;
}

const RATE_CLASSES = {
  /** every authenticated API call */
  api: { perMinute: 600, burst: 120 },
  /** Seerr requests (the person's own Get / Play) */
  request: { perMinute: 6, burst: 10 },
  /** background pre-warm: its own bucket, so several devices of one profile warming pages never 429 a real request */
  prewarm: { perMinute: 6, burst: 10 },
  /** per-profile settings writes (debounced 600 ms by the client): their own bucket, so a run of toggles is never refused
   *  (the last one would be lost on the server) and never eats into the Seerr request budget */
  settings: { perMinute: 60, burst: 30 },
  /** profile/invite management */
  admin: { perMinute: 60, burst: 60 },
  /** unauthenticated invite lookups / redemptions, per IP */
  invite: { perMinute: 5, burst: 10 },
  /** 2FA code attempts, per profile */
  totp: { perMinute: 5, burst: 5 },
  /** "Clean up now" (the ephemeral library janitor), per admin profile */
  janitor: { perMinute: 2, burst: 3 },
  /** the full clear's read-only preview (it reads Radarr / Sonarr), per admin profile; the confirmed delete uses 'janitor' */
  clearpreview: { perMinute: 10, burst: 10 },
  /** zk-manage: confirmed deletes from "Manage storage" (a few titles at a time, so a little roomier than a full clean-up), per admin profile */
  manage: { perMinute: 6, burst: 6 },
  /** Settings > Setup "Test" buttons (each one calls a service), per admin profile */
  'setup-test': { perMinute: 20, burst: 10 },
  /** stream start (play), per profile */
  play: { perMinute: 30, burst: 15 },
} satisfies Record<string, BucketSpec>;

export class RateLimiter {
  private b = new Map<string, { tokens: number; at: number }>();
  constructor(private specs: Record<string, BucketSpec> = RATE_CLASSES, private now: () => number = Date.now) {}

  /** Take one token; returns 0 when allowed, else the seconds to wait. */
  take(cls: string, who: string, cost = 1): number {
    const spec = this.specs[cls];
    if (!spec) return 0;
    const k = `${cls}:${who}`;
    const n = this.now();
    const e = this.b.get(k) ?? { tokens: spec.burst, at: n };
    e.tokens = Math.min(spec.burst, e.tokens + ((n - e.at) / 60_000) * spec.perMinute);
    e.at = n;
    if (e.tokens < cost) {
      this.b.set(k, e);
      return Math.max(1, Math.ceil(((cost - e.tokens) / spec.perMinute) * 60));
    }
    e.tokens -= cost;
    this.b.set(k, e);
    if (this.b.size > 50_000) this.sweep();
    return 0;
  }

  private sweep(): void {
    const n = this.now();
    for (const [k, e] of this.b) if (n - e.at > 10 * 60_000) this.b.delete(k);
  }
}

// ---------- client IP behind Cloudflare Tunnel → NPM ----------
/** IPv4/IPv6 CIDR match (IPv4-mapped IPv6 handled). */
export function inCidr(ip: string, cidr: string): boolean {
  const [net, bitsS] = cidr.split('/');
  const a = parseIp(ip);
  const b = parseIp(net);
  if (!a || !b || a.length !== b.length) return false;
  const bits = bitsS === undefined ? a.length * 8 : Number(bitsS);
  for (let i = 0; i < a.length; i++) {
    const take = Math.max(0, Math.min(8, bits - i * 8));
    if (take === 0) return true;
    const mask = (0xff << (8 - take)) & 0xff;
    if ((a[i] & mask) !== (b[i] & mask)) return false;
  }
  return true;
}

function parseIp(ip: string): number[] | null {
  let s = ip.trim();
  const mapped = s.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/i);
  if (mapped) s = mapped[1];
  if (/^\d+\.\d+\.\d+\.\d+$/.test(s)) {
    const p = s.split('.').map(Number);
    return p.every((x) => x >= 0 && x <= 255) ? p : null;
  }
  if (!s.includes(':')) return null;
  const [head, tail] = s.split('::');
  const hs = head ? head.split(':') : [];
  const ts = tail !== undefined && tail !== '' ? tail.split(':') : [];
  const fill = s.includes('::') ? 8 - hs.length - ts.length : 0;
  const groups = [...hs, ...Array(Math.max(0, fill)).fill('0'), ...ts];
  if (groups.length !== 8) return null;
  const out: number[] = [];
  for (const g of groups) {
    const v = parseInt(g || '0', 16);
    if (Number.isNaN(v)) return null;
    out.push(v >> 8, v & 255);
  }
  return out;
}

export const inAny = (ip: string, cidrs: string[]) => cidrs.some((c) => inCidr(ip, c));

/**
 * The real client address. `peer` is the TCP peer (the socket). Forwarding headers are believed only when the peer
 * is a trusted proxy (NPM / cloudflared on the Docker network) — anyone else could forge them:
 *   1. CF-Connecting-IP (set by Cloudflare's edge; NPM passes it through) when the request came via the tunnel;
 *   2. otherwise the right-most X-Forwarded-For entry that is not itself a trusted proxy;
 *   3. otherwise the peer.
 * This is the BFF half of the "NPM real_ip" fix; the NPM half (set_real_ip_from + real_ip_header) is in SECURITY.md.
 */
export function clientIp(peer: string, headers: Record<string, string | string[] | undefined>, trusted: string[]): string {
  const p = peer.replace(/^::ffff:/i, '');
  if (!inAny(p, trusted)) return p;
  const cf = headers['cf-connecting-ip'];
  if (typeof cf === 'string' && parseIp(cf)) return cf.replace(/^::ffff:/i, '');
  const xff = String(headers['x-forwarded-for'] ?? '').split(',').map((s) => s.trim()).filter(Boolean);
  for (let i = xff.length - 1; i >= 0; i--) {
    if (!parseIp(xff[i])) continue;
    if (!inAny(xff[i], trusted)) return xff[i].replace(/^::ffff:/i, '');
  }
  const real = headers['x-real-ip'];
  if (typeof real === 'string' && parseIp(real) && !inAny(real, trusted)) return real;
  return p;
}

/** Where a client is, for limits: home LAN, Tailscale, or the internet (tunnel). */
export function networkOf(ip: string, lan: string[], tailnet: string[] = ['100.64.0.0/10', 'fd7a:115c:a1e0::/48']): 'lan' | 'tailscale' | 'internet' {
  if (inAny(ip, ['127.0.0.0/8', '::1/128']) || inAny(ip, lan)) return 'lan';
  if (inAny(ip, tailnet)) return 'tailscale';
  return 'internet';
}

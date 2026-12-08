// Small security primitives for the BFF: URL signing, short-lived tokens, login rate limiting / PIN lockout, and
// Cloudflare-tunnel detection.
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

/** A per-install secret (env, else generated once into the cache dir so signed image URLs survive restarts). */
export function loadSecret(cacheDir: string, env: NodeJS.ProcessEnv = process.env): Buffer {
  if (env.URL_SIGNING_SECRET) return Buffer.from(env.URL_SIGNING_SECRET);
  const f = join(cacheDir, '.url-secret');
  try {
    if (existsSync(f)) return readFileSync(f);
    mkdirSync(cacheDir, { recursive: true });
    const s = randomBytes(32);
    writeFileSync(f, s, { mode: 0o600 });
    return s;
  } catch {
    return randomBytes(32);
  }
}

export class Signer {
  /** a Home payload signs ~800 image URLs, mostly the same ones every time: memoized (bounded) */
  private memo = new Map<string, string>();
  constructor(private secret: Buffer) {}
  sign(value: string): string {
    const hit = this.memo.get(value);
    if (hit) return hit;
    const sig = createHmac('sha256', this.secret).update(value).digest('base64url').slice(0, 22);
    if (this.memo.size >= 20_000) this.memo.clear();
    this.memo.set(value, sig);
    return sig;
  }
  verify(value: string, sig: string | undefined): boolean {
    if (!sig) return false;
    const a = Buffer.from(this.sign(value));
    const b = Buffer.from(sig);
    return a.length === b.length && timingSafeEqual(a, b);
  }
}

/** Append `&sig=` to every proxied image URL in a JSON payload (the browser can't send headers for <img>). */
export function signImageUrls(json: string, signer: Signer): string {
  return json.replace(/"(\/api\/img\?src=([^"&]+)(?:&(?!sig=)[^"&]*)*)"/g, (_m, url: string, enc: string) => `"${url}&sig=${signer.sign(decodeURIComponent(enc))}"`);
}

/** Opaque short-lived tokens (stream URLs, SSE) mapped to server-side data. Sliding expiry on touch. */
export class TokenStore<T> {
  private m = new Map<string, { v: T; exp: number }>();
  constructor(private ttlMs: number, private now: () => number = Date.now) {}
  issue(v: T, ttlMs = this.ttlMs): string {
    const t = randomBytes(18).toString('base64url');
    this.m.set(t, { v, exp: this.now() + ttlMs });
    if (this.m.size > 5000) this.sweep();
    return t;
  }
  get(t: string, touch = false): T | undefined {
    const e = this.m.get(t);
    if (!e) return undefined;
    if (e.exp < this.now()) {
      this.m.delete(t);
      return undefined;
    }
    if (touch) e.exp = this.now() + this.ttlMs;
    return e.v;
  }
  take(t: string): T | undefined {
    const v = this.get(t);
    this.m.delete(t);
    return v;
  }
  revoke(pred: (v: T) => boolean): void {
    for (const [k, e] of this.m) if (pred(e.v)) this.m.delete(k);
  }
  sweep(): void {
    const n = this.now();
    for (const [k, e] of this.m) if (e.exp < n) this.m.delete(k);
  }
}

/**
 * Login protection: a token bucket per client IP (10 attempts/min) and a lockout per profile after 5 wrong PINs
 * (15 min, doubling on repeat). Returns seconds to wait, or 0.
 */
export class LoginGuard {
  private ip = new Map<string, { tokens: number; at: number }>();
  private fails = new Map<string, { n: number; until: number; strikes: number; pending?: number }>();
  constructor(private o: { perMinute?: number; maxFails?: number; lockMs?: number; now?: () => number } = {}) {}
  private now() {
    return this.o.now?.() ?? Date.now();
  }
  checkIp(ip: string): number {
    const per = this.o.perMinute ?? 10;
    const n = this.now();
    const b = this.ip.get(ip) ?? { tokens: per, at: n };
    b.tokens = Math.min(per, b.tokens + ((n - b.at) / 60_000) * per);
    b.at = n;
    if (b.tokens < 1) {
      this.ip.set(ip, b);
      return Math.ceil(((1 - b.tokens) / per) * 60);
    }
    b.tokens -= 1;
    this.ip.set(ip, b);
    if (this.ip.size > 10_000) this.ip.clear();
    return 0;
  }
  lockedFor(profileId: string): number {
    const f = this.fails.get(profileId);
    return f && f.until > this.now() ? Math.ceil((f.until - this.now()) / 1000) : 0;
  }
  /**
   * Security review 2026-10: reserve one attempt synchronously, before the password check awaits. Wrong PINs in
   * flight count against the budget, so parallel guesses can't all pass `lockedFor` before the first failure lands
   * (5 per lockout, whatever the concurrency). Returns seconds to wait, or 0; call `release` when the attempt is over.
   */
  attempt(profileId: string): number {
    const locked = this.lockedFor(profileId);
    if (locked) return locked;
    const f = this.fails.get(profileId) ?? { n: 0, until: 0, strikes: 0 };
    const pending = f.pending ?? 0;
    if (f.n + pending >= (this.o.maxFails ?? 5)) return 5;
    f.pending = pending + 1;
    this.fails.set(profileId, f);
    return 0;
  }
  release(profileId: string): void {
    const f = this.fails.get(profileId);
    if (f?.pending) f.pending--;
  }
  failure(profileId: string): void {
    const f = this.fails.get(profileId) ?? { n: 0, until: 0, strikes: 0 };
    f.n++;
    if (f.n >= (this.o.maxFails ?? 5)) {
      f.strikes++;
      f.until = this.now() + (this.o.lockMs ?? 15 * 60_000) * 2 ** (f.strikes - 1);
      f.n = 0;
    }
    this.fails.set(profileId, f);
  }
  success(profileId: string): void {
    this.fails.delete(profileId);
  }
}

/** Requests that came in through a Cloudflare Tunnel carry cf-ray / cf-connecting-ip (or hit a configured public host). */
export function viaTunnel(headers: Record<string, string | string[] | undefined>, publicHosts: string[]): boolean {
  if (headers['cf-ray'] || headers['cf-connecting-ip']) return true;
  const host = String(headers['x-forwarded-host'] ?? headers.host ?? '').split(':')[0].toLowerCase();
  return publicHosts.includes(host);
}

// Shared plumbing for the sports sources (batch 1): a polite request budget, a gzip disk cache with a TTL per endpoint class, and the
// descriptive User-Agent every provider is sent. Nothing here knows about a particular provider.
import { gunzipSync, gzipSync } from 'node:zlib';
import { mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join } from 'node:path';

/** sent to every free source: honest identification, never a browser spoof (Cricsheet, NWS and Wikimedia require it) */
export const USER_AGENT = 'evsiu-media/1.0 (household sports app)';

/** TTL classes (ms), from the audit's section 6.1. A caller names the class; the number lives in one place. */
export const TTL_CLASS = {
  live: 20_000,
  nearLive: 60_000,
  odds: 5 * 60_000,
  standings: 30 * 60_000,
  teamStats: 30 * 60_000,
  player: 15 * 60_000,
  playerCareer: 12 * 3600_000,
  pastSeason: 7 * 86_400_000,
  injuries: 10 * 60_000,
  depth: 6 * 3600_000,
  weather: 15 * 60_000,
  statcast: 24 * 3600_000,
  sourceFile: 12 * 3600_000,
} as const;
export type TtlClass = keyof typeof TTL_CLASS;

/** token bucket (requests per second on average, `burst` at once after a quiet spell: default one second's worth) plus a concurrency cap. `acquire` resolves when a request may start; call the returned release when it ends. */
export class RateLimiter {
  private tokens: number;
  private last: number;
  private active = 0;
  private waiters: (() => void)[] = [];
  constructor(private rps = 2, private maxConcurrent = 6, private now: () => number = Date.now, private sleep: (ms: number) => Promise<void> = (ms) => new Promise((r) => setTimeout(r, ms)), private burst = rps) {
    this.tokens = burst;
    this.last = now();
  }
  private refill(): void {
    const t = this.now();
    this.tokens = Math.min(this.burst, this.tokens + ((t - this.last) / 1000) * this.rps);
    this.last = t;
  }
  async acquire(): Promise<() => void> {
    // concurrency first, then a token
    while (this.active >= this.maxConcurrent) await new Promise<void>((r) => this.waiters.push(r));
    this.active++;
    for (;;) {
      this.refill();
      if (this.tokens >= 1) { this.tokens -= 1; break; }
      await this.sleep(Math.ceil(((1 - this.tokens) / this.rps) * 1000));
    }
    let done = false;
    return () => {
      if (done) return;
      done = true;
      this.active--;
      this.waiters.shift()?.();
    };
  }
}

export class UpstreamError extends Error {
  constructor(public status: number, public host: string, public retryAfterSec?: number) {
    super(`${host} ${status}`);
  }
  get rateLimited(): boolean { return this.status === 429; }
}

/** a fetch wrapper: budget, User-Agent, timeout, redirect follow; throws UpstreamError for non-2xx so health tracking can tell 429 from 5xx */
export function politeFetch(f: typeof fetch, limiter?: RateLimiter, extra: Record<string, string> = {}) {
  return async (url: string, init: { timeoutMs?: number; headers?: Record<string, string>; method?: string; raw?: boolean } = {}): Promise<Response> => {
    const release = limiter ? await limiter.acquire() : () => undefined;
    try {
      const r = await f(url, { method: init.method ?? 'GET', redirect: 'follow', signal: AbortSignal.timeout(init.timeoutMs ?? 8000), headers: { accept: 'application/json', 'user-agent': USER_AGENT, ...extra, ...init.headers } });
      if (!r.ok && !(init.raw && r.status === 304)) throw new UpstreamError(r.status, new URL(url).host, Number(r.headers?.get?.('retry-after')) || undefined);
      return r;
    } finally {
      release();
    }
  };
}

interface DiskEntry<T> { at: number; v: T }

/** gzip JSON files under one directory, atomic writes, a byte cap (oldest evicted). `get` serves the stored value while fresh, reloads when stale and falls back to the stale copy when the reload fails. */
export class DiskCache {
  /** bytes in the directory, at most (a rewritten file counts twice until the next look): the directory is only read again when this passes the cap */
  private used?: number;
  constructor(private dir: string, private capBytes = 64 * 1024 * 1024, private now: () => number = Date.now) {}
  private file(key: string): string {
    return join(this.dir, `${createHash('sha1').update(key).digest('hex').slice(0, 20)}.json.gz`);
  }
  read<T>(key: string): DiskEntry<T> | undefined {
    try {
      return JSON.parse(gunzipSync(readFileSync(this.file(key))).toString('utf8')) as DiskEntry<T>;
    } catch {
      return undefined;
    }
  }
  write<T>(key: string, v: T): void {
    try {
      mkdirSync(this.dir, { recursive: true });
      const f = this.file(key);
      const body = gzipSync(Buffer.from(JSON.stringify({ at: this.now(), v } satisfies DiskEntry<T>)));
      writeFileSync(`${f}.tmp`, body);
      renameSync(`${f}.tmp`, f);
      if (this.used !== undefined) this.used += body.length;
      if (this.used === undefined || this.used > this.capBytes) this.trim();
    } catch { /* a cache that cannot write is just a cache miss */ }
  }
  async get<T>(key: string, ttlMs: number, load: () => Promise<T>): Promise<{ value: T; at: number; stale: boolean }> {
    const hit = this.read<T>(key);
    if (hit && this.now() - hit.at < ttlMs) return { value: hit.v, at: hit.at, stale: false };
    try {
      const v = await load();
      this.write(key, v);
      return { value: v, at: this.now(), stale: false };
    } catch (e) {
      if (hit) return { value: hit.v, at: hit.at, stale: true };
      throw e;
    }
  }
  private trim(): void {
    try {
      const files = readdirSync(this.dir).filter((n) => n.endsWith('.json.gz')).map((n) => ({ n, s: statSync(join(this.dir, n)) }));
      let total = files.reduce((a, f) => a + f.s.size, 0);
      // over the cap: down to 90 % of it, or a full cache would read the directory again on every write
      const keep = total > this.capBytes ? this.capBytes * 0.9 : this.capBytes;
      for (const f of files.sort((a, b) => a.s.mtimeMs - b.s.mtimeMs)) {
        if (total <= keep) break;
        rmSync(join(this.dir, f.n), { force: true });
        total -= f.s.size;
      }
      this.used = total;
    } catch { /* best effort */ }
  }
}

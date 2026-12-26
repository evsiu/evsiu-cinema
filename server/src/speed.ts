// Server-speed building blocks (round 9): deadlines with fallbacks, a circuit breaker per upstream, bounded
// concurrency, in-flight request dedupe, and per-key snapshots served stale-while-revalidate.
import { limiter } from '../../shared/catalog/plan';

export { limiter };

/** `p`, or `fallback` once `ms` have passed (p keeps running; its late result is the caller's to use or drop). */
export function withTimeout<T>(p: Promise<T>, ms: number, fallback: T, onTimeout?: () => void): Promise<T> {
  if (!(ms > 0) || !Number.isFinite(ms)) return p;
  let timer: ReturnType<typeof setTimeout> | undefined;
  return Promise.race([
    p.finally(() => timer && clearTimeout(timer)),
    new Promise<T>((res) => {
      timer = setTimeout(() => {
        onTimeout?.();
        res(fallback);
      }, ms);
      timer.unref?.();
    }),
  ]);
}

export class CircuitOpenError extends Error {
  readonly status = 503;
  constructor(readonly upstream: string, readonly retryInMs: number) {
    super(`${upstream} is not responding (circuit open, retry in ${Math.ceil(retryInMs / 1000)} s)`);
  }
}

/**
 * Consecutive-failure circuit breaker. `failures` timeouts / network errors / 5xx in a row open it for `openMs`:
 * calls then fail at once (callers fall back to cached data) instead of each waiting out a timeout. After `openMs`
 * one trial call goes through (half-open); success closes it, failure re-opens it.
 */
export class CircuitBreaker {
  private fails = 0;
  private openUntil = 0;
  private trial = false;
  opened = 0;
  constructor(readonly name: string, private failures = 5, private openMs = 20_000, private now: () => number = Date.now) {}

  get state(): 'closed' | 'open' | 'half-open' {
    if (this.openUntil === 0) return 'closed';
    return this.now() < this.openUntil ? 'open' : 'half-open';
  }

  /** throws CircuitOpenError when open; in half-open lets exactly one trial call through */
  before(): void {
    if (this.openUntil === 0) return;
    const t = this.now();
    if (t < this.openUntil) throw new CircuitOpenError(this.name, this.openUntil - t);
    if (this.trial) throw new CircuitOpenError(this.name, 1000);
    this.trial = true;
  }

  success(): void {
    this.fails = 0;
    this.openUntil = 0;
    this.trial = false;
  }

  failure(): void {
    this.trial = false;
    this.fails++;
    if (this.fails >= this.failures || this.openUntil !== 0) {
      if (this.openUntil === 0 || this.now() >= this.openUntil) this.opened++;
      this.openUntil = this.now() + this.openMs;
    }
  }

  snapshot() {
    return { state: this.state, consecutiveFailures: this.fails, opened: this.opened };
  }
}

/** Concurrent callers with the same key share one in-flight promise (nothing is kept after it settles). */
export class Inflight {
  private m = new Map<string, Promise<unknown>>();
  shared = 0;
  run<T>(key: string, fn: () => Promise<T>): Promise<T> {
    const running = this.m.get(key) as Promise<T> | undefined;
    if (running) {
      this.shared++;
      return running;
    }
    const p = fn().finally(() => this.m.delete(key));
    this.m.set(key, p);
    return p;
  }
}

export interface SnapshotValue<T> {
  value: T;
  /** some inputs missed their deadline: serve it, but rebuild soon */
  partial?: boolean;
}

/**
 * Per-key snapshots: fresh → served; stale (≤ maxStale) → served at once and rebuilt in the background; older or
 * missing → built inline (concurrent callers share the build). A partial snapshot counts as stale right away and is
 * rebuilt after `retryMs`, up to `retries` times, so the rows that missed the deadline fill in shortly after.
 */
export class Snapshots<T> {
  private store = new Map<string, { v: SnapshotValue<T>; at: number; gen: number }>();
  private inflight = new Map<string, Promise<SnapshotValue<T>>>();
  private gens = new Map<string, number>();
  private retryTimers = new Map<string, ReturnType<typeof setTimeout>>();
  private retriesLeft = new Map<string, number>();
  hits = 0;
  stale = 0;
  misses = 0;
  constructor(
    private build: (key: string) => Promise<SnapshotValue<T>>,
    private o: { freshMs: number; maxStaleMs: number; retryMs?: number; retries?: number; maxEntries?: number; now?: () => number; /** a snapshot built in an earlier clock window (every windowMs since 1970, UTC) is rebuilt before it is served: shared pages built from hourly lists show the current hour's lists on every server */ windowMs?: number } = { freshMs: 15_000, maxStaleMs: 15 * 60_000 },
  ) {}

  private get now() {
    return this.o.now ?? Date.now;
  }

  /** the snapshot and whether it came from cache */
  async get(key: string): Promise<SnapshotValue<T> & { from: 'fresh' | 'stale' | 'built' }> {
    const e = this.store.get(key);
    const age = e ? this.now() - e.at : Infinity;
    const w = this.o.windowMs;
    if (e && w && Math.floor(e.at / w) !== Math.floor(this.now() / w)) {
      // last window's page: never served as this window's (a failed rebuild still answers with it rather than nothing)
      this.misses++;
      return { ...(await this.refresh(key).catch(() => e.v)), from: 'built' };
    }
    if (e && age < this.o.freshMs && !e.v.partial) {
      this.hits++;
      return { ...e.v, from: 'fresh' };
    }
    if (e && age < this.o.maxStaleMs) {
      this.stale++;
      // a partial snapshot is rebuilt by its retry timer; once those retries are spent (a slow upstream on a cold install) a read still
      // starts a rebuild (at most every retryMs), or the incomplete page — a Top 10 fused from half its lists — stayed for maxStale (30 min)
      if (!e.v.partial || (!this.retryTimers.has(key) && age >= (this.o.retryMs ?? 1500))) void this.refresh(key).catch(() => undefined);
      return { ...e.v, from: 'stale' };
    }
    this.misses++;
    return { ...(await this.refresh(key)), from: 'built' };
  }

  peek(key: string): SnapshotValue<T> | undefined {
    return this.store.get(key)?.v;
  }

  /** build now (shared with any build already running) */
  refresh(key: string): Promise<SnapshotValue<T>> {
    const running = this.inflight.get(key);
    if (running) return running;
    const gen = (this.gens.get(key) ?? 0) + 1;
    this.gens.set(key, gen);
    // stamped with when the build STARTED: a build that began in the last seconds of a window read that window's lists
    const started = this.now();
    const p = this.build(key)
      .then((v) => {
        // an invalidation while building: this result may already be outdated — keep it only if nothing newer exists
        if (this.gens.get(key) === gen) {
          if (this.store.size >= (this.o.maxEntries ?? 500) && !this.store.has(key)) this.store.delete(this.store.keys().next().value as string);
          this.store.set(key, { v, at: started, gen });
          if (v.partial) this.scheduleRetry(key);
          else this.retriesLeft.delete(key);
        }
        return v;
      })
      .finally(() => {
        if (this.inflight.get(key) === p) this.inflight.delete(key);
      });
    this.inflight.set(key, p);
    return p;
  }

  private scheduleRetry(key: string) {
    const left = this.retriesLeft.get(key) ?? this.o.retries ?? 6;
    if (left <= 0 || this.retryTimers.has(key)) return;
    this.retriesLeft.set(key, left - 1);
    const t = setTimeout(() => {
      this.retryTimers.delete(key);
      void this.refresh(key).catch(() => undefined);
    }, this.o.retryMs ?? 1500);
    t.unref?.();
    this.retryTimers.set(key, t);
  }

  /**
   * Something this key depends on changed (a play stopped, My List edited): drop the snapshot so the next read can't
   * serve the old one, and (by default) rebuild it now so that read finds it ready.
   */
  invalidate(key: string, rebuild = true): void {
    this.store.delete(key);
    this.gens.set(key, (this.gens.get(key) ?? 0) + 1);
    this.inflight.delete(key);
    this.retriesLeft.delete(key);
    if (rebuild) void this.refresh(key).catch(() => undefined);
  }

  keys(): string[] {
    return [...this.store.keys()];
  }

  stop(): void {
    for (const t of this.retryTimers.values()) clearTimeout(t);
    this.retryTimers.clear();
  }
}

/**
 * Did `at` happen less than `ms` ago? A time ahead of the clock counts as no: when the clock is set back (Windows does this to its Linux after
 * sleep; a friend's log had 15 in one afternoon, 25 Dec 2026) a plain `now - at < ms` holds a throttle shut until the clock has caught up.
 */
export function within(at: number | undefined, ms: number, now = Date.now()): boolean {
  return at !== undefined && now >= at && now - at < ms;
}

/** A number from the environment (falls back on anything that isn't a finite number). */
export function envNum(env: NodeJS.ProcessEnv, k: string, d: number): number {
  const v = Number(env[k]);
  return env[k] !== undefined && env[k] !== '' && Number.isFinite(v) ? v : d;
}

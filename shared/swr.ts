// Stale-while-revalidate cache: fresh → return; stale → return stale now and refresh in the background;
// missing → load (concurrent callers share one in-flight promise). Used by the BFF per upstream source.

export const TTL = {
  seerrTrending: 15 * 60_000,
  seerrDiscover: 60 * 60_000,
  seerrPerson: 24 * 3600_000,
  seerrDetails: 10 * 60_000,
  jellyfinResume: 0,
  jellyfinLatest: 60_000,
  tmdbIndex: 60_000,
} as const;

interface Entry<T> {
  value: T;
  at: number;
}

export class SwrCache {
  private store = new Map<string, Entry<unknown>>();
  private inflight = new Map<string, Promise<unknown>>();
  hits = 0;
  stale = 0;
  misses = 0;
  constructor(private now: () => number = () => Date.now(), private maxEntries = 2000) {}

  /** `maxStaleMs`: a copy older than this is not served while it refreshes; the caller waits for the new one (live scores, sports audit Dec 2026:
   *  a scoreboard nobody had asked for in a minute was served a minute old). The old copy is still the answer when the refresh fails. */
  async get<T>(key: string, ttlMs: number, load: () => Promise<T>, maxStaleMs = Infinity): Promise<T> {
    if (ttlMs <= 0) return load();
    const e = this.store.get(key) as Entry<T> | undefined;
    const age = e ? this.now() - e.at : Infinity;
    if (e && age < ttlMs && (!this.aligned.has(key) || Math.floor(e.at / ttlMs) === Math.floor(this.now() / ttlMs))) {
      this.hits++;
      return e.value;
    }
    // an aligned copy from an earlier clock window is not served while the new one loads: two servers asked in the same window must give
    // the same answer, so the first read of a window waits for it (the old copy stays the answer only when the reload fails)
    if (e && this.aligned.has(key) && Math.floor(e.at / ttlMs) !== Math.floor(this.now() / ttlMs)) {
      this.stale++;
      return this.refresh(key, load).catch(() => e.value);
    }
    if (e && age > maxStaleMs) {
      this.stale++;
      return this.refresh(key, load).catch(() => e.value);
    }
    if (e) {
      this.stale++;
      void this.refresh(key, load).catch(() => {});
      return e.value;
    }
    this.misses++;
    return this.refresh(key, load);
  }

  private aligned = new Set<string>();
  /**
   * Like get, but a copy is fresh only within the same clock window (every `ttlMs` since 1970, UTC): two servers that read the same
   * upstream list therefore refresh at the same moments and serve the same answer, instead of each holding its own copy taken at a
   * different hour (two installs' Top 10s came from TMDB popularity read hours apart, 11 Dec). A copy from an earlier window is never served
   * while the new one loads (only when loading fails).
   */
  getAligned<T>(key: string, ttlMs: number, load: () => Promise<T>): Promise<T> {
    if (this.aligned.size > 10_000) this.aligned.clear();
    this.aligned.add(key);
    return this.get(key, ttlMs, load);
  }

  /** the stored copy and when it was loaded, without counting a hit or starting a refresh */
  peek<T>(key: string): { value: T; at: number } | undefined {
    return this.store.get(key) as Entry<T> | undefined;
  }

  private refresh<T>(key: string, load: () => Promise<T>): Promise<T> {
    const running = this.inflight.get(key) as Promise<T> | undefined;
    if (running) return running;
    // stamped with when the load STARTED (an aligned list asked at 10:59:59 is 10:00's list even if it lands at 11:00:01)
    const started = this.now();
    const p = load()
      .then((value) => {
        if (this.store.size >= this.maxEntries) this.store.delete(this.store.keys().next().value as string);
        this.store.set(key, { value, at: started });
        return value;
      })
      .finally(() => this.inflight.delete(key));
    this.inflight.set(key, p);
    return p;
  }

  /** the stored copy is incomplete (a part of it did not answer): it stays the answer, but only for `forMs` more, not its whole `ttlMs` */
  renewSoon(key: string, ttlMs: number, forMs = 60_000): void {
    const e = this.store.get(key);
    if (e) e.at = Math.min(e.at, this.now() - ttlMs + forMs);
  }

  /** put a value in as if it had been loaded at `at` (persisted snapshots after a restart) */
  seed<T>(key: string, value: T, at: number): void {
    const e = this.store.get(key);
    if (e && e.at >= at) return;
    if (this.store.size >= this.maxEntries && !e) this.store.delete(this.store.keys().next().value as string);
    this.store.set(key, { value, at });
  }

  /** entries whose key starts with one of `prefixes` (for persisting across a restart) */
  entries(prefixes: string[]): { key: string; value: unknown; at: number }[] {
    const out: { key: string; value: unknown; at: number }[] = [];
    for (const [key, e] of this.store) if (prefixes.some((p) => key.startsWith(p))) out.push({ key, value: e.value, at: e.at });
    return out;
  }

  get size(): number {
    return this.store.size;
  }

  /** drop every entry whose key passes `test` */
  invalidateWhere(test: (key: string) => boolean): void {
    for (const k of [...this.store.keys()]) if (test(k)) this.store.delete(k);
  }

  invalidate(prefix = ''): void {
    for (const k of [...this.store.keys()]) if (k.startsWith(prefix)) this.store.delete(k);
  }
}

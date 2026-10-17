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

  async get<T>(key: string, ttlMs: number, load: () => Promise<T>): Promise<T> {
    if (ttlMs <= 0) return load();
    const e = this.store.get(key) as Entry<T> | undefined;
    const age = e ? this.now() - e.at : Infinity;
    if (e && age < ttlMs) {
      this.hits++;
      return e.value;
    }
    if (e) {
      this.stale++;
      void this.refresh(key, load).catch(() => {});
      return e.value;
    }
    this.misses++;
    return this.refresh(key, load);
  }

  private refresh<T>(key: string, load: () => Promise<T>): Promise<T> {
    const running = this.inflight.get(key) as Promise<T> | undefined;
    if (running) return running;
    const p = load()
      .then((value) => {
        if (this.store.size >= this.maxEntries) this.store.delete(this.store.keys().next().value as string);
        this.store.set(key, { value, at: this.now() });
        return value;
      })
      .finally(() => this.inflight.delete(key));
    this.inflight.set(key, p);
    return p;
  }

  invalidate(prefix = ''): void {
    for (const k of [...this.store.keys()]) if (k.startsWith(prefix)) this.store.delete(k);
  }
}

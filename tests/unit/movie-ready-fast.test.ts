// The film-Ready fast path (LiveCatalog.fastMovieLookup): Radarr has the file, Jellyfin lists it N seconds later.
// Polls come every 2 s (the client's prepare() poll); the lookup is throttled to one Jellyfin search per MOVIE_READY_GAP_MS.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { LiveCatalog } from '../../server/src/catalog/catalog';

afterEach(() => vi.useRealTimers());

function world(appearsAfterSec: number) {
  const t0 = Date.now();
  const calls = { search: 0, scan: 0, index: 0, truth: 0, full: 0 };
  let added: string | undefined;
  const self = {
    recentAsks: new Map([['movie:603', t0]]),
    movieProbeAt: new Map<number, number>(),
    libraryGap: new Map<string, { since: number; tries: number }>(),
    libraryGapTries: 6,
    seerrMemo: new Map(),
    waiters: { notify: () => undefined },
    targetedReady: () => undefined,
    scanImportedEpisode: async () => undefined,
    movieReadyGapMs: 3000,
    truth: { index: async () => (calls.truth++, { movieFiles: new Map([[603, true]]), movies: new Map([[603, 'active']]) }), verdict: () => 'active' },
    triggerScan: async () => (calls.scan++, true),
    fullScanFallback: () => void calls.full++,
    jf: { findByNameYear: async () => (calls.search++, Date.now() - t0 >= appearsAfterSec * 1000 ? { Id: 'jf-603' } : undefined) },
    index: { idx: { add: (_k: string, id: string) => void (added = id) } },
    justListed: new Map(),
    noteListed: (LiveCatalog.prototype as unknown as { noteListed(k: string, id: string): void }).noteListed,
    tmdbIndex: async () => (calls.index++, undefined),
    state: { audit: { add: () => undefined } },
  };
  const lookup = (LiveCatalog.prototype as unknown as { fastMovieLookup(this: unknown, s: unknown, id: number, d: unknown): Promise<string | undefined> }).fastMovieLookup;
  return { calls, self, added: () => added, poll: () => lookup.call(self, { token: 't', userId: 'u', profile: { name: 'x' } }, 603, { title: 'The Matrix', releaseDate: '1999-03-31' }) };
}

describe('film Ready fast path', () => {
  it('finds a film the arr imported within one poll + the throttle of Jellyfin listing it, without a request storm', async () => {
    vi.useFakeTimers();
    const w = world(7);
    let foundAt = -1;
    for (let s = 0; s <= 40 && foundAt < 0; s += 2) {
      if (await w.poll()) foundAt = s;
      await vi.advanceTimersByTimeAsync(2000);
    }
    expect(foundAt).toBeGreaterThanOrEqual(7);
    expect(foundAt).toBeLessThanOrEqual(7 + 2 + 3); // listed at 7 s → seen by the first poll after the 3 s throttle lapses
    expect(w.calls.search).toBeLessThanOrEqual(Math.ceil(foundAt / 3) + 1); // never more than one search per 3 s
    expect(w.calls.scan).toBeGreaterThanOrEqual(1); // the movie library is scanned as soon as the arr says hasFile
    expect(w.added()).toBe('jf-603');
  });

  it('polls inside the throttle window cost nothing; 30 polls in 6 s make at most 2 searches', async () => {
    vi.useFakeTimers();
    const w = world(9999);
    for (let i = 0; i < 30; i++) { await w.poll(); await vi.advanceTimersByTimeAsync(200); }
    expect(w.calls.search).toBeLessThanOrEqual(2);
  });

  it('does nothing for a film nobody asked for or that Radarr has no file for', async () => {
    const w = world(0);
    w.self.recentAsks.clear();
    w.self.truth.verdict = () => 'stopped' as never;
    expect(await w.poll()).toBeUndefined();
    expect(w.calls.search).toBe(0);
    const w2 = world(0);
    w2.self.truth.index = async () => ({ movieFiles: new Map([[603, false]]), movies: new Map() }) as never;
    expect(await w2.poll()).toBeUndefined();
    expect(w2.calls.search).toBe(0);
  });
});

describe('arr import webhook (event-driven readiness)', () => {
  it('lifts the throttle for that film, re-reads the arr truth and scans the movie library at once', async () => {
    const w = world(0);
    w.self.movieProbeAt.set(603, Date.now()); // throttled right now
    expect(await w.poll()).toBeUndefined();
    const self = Object.assign(w.self, { onArrImported: undefined });
    await (LiveCatalog.prototype as unknown as { onArrImported(this: unknown, k: string, id: number): Promise<void> }).onArrImported.call(self, 'movie', 603);
    expect(w.calls.scan).toBe(1);
    expect(w.calls.truth).toBeGreaterThanOrEqual(1);
    expect(await w.poll()).toBe('jf-603'); // the very next poll looks, no waiting for the throttle slot
  });

  it('falls back to one whole-server scan once the targeted scans could not list it (a fresh install\'s empty library)', async () => {
    vi.useFakeTimers();
    const w = world(9999);
    for (let i = 0; i < 12; i++) { await w.poll(); await vi.advanceTimersByTimeAsync(3000); }
    expect(w.calls.scan).toBe(6);
    expect(w.calls.full).toBeGreaterThanOrEqual(1);
  });

  it('the whole-server scan runs at most once every 5 minutes', async () => {
    vi.useFakeTimers();
    let scans = 0;
    const self = { lastFullScan: 0, jf: { scanAllLibraries: async () => void scans++ } };
    const full = (LiveCatalog.prototype as unknown as { fullScanFallback(this: unknown): void }).fullScanFallback;
    full.call(self); full.call(self);
    await vi.advanceTimersByTimeAsync(4 * 60_000); full.call(self);
    expect(scans).toBe(1);
    await vi.advanceTimersByTimeAsync(61_000); full.call(self);
    expect(scans).toBe(2);
  });
});

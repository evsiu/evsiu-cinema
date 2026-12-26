// Round 9 · server-speed building blocks: deadlines, circuit breaker, in-flight dedupe, SWR snapshots, the planner's
// prefetch (no category waterfall) and deadline (a cold page is bounded), SWR seeding for persisted caches.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { within, CircuitBreaker, CircuitOpenError, Inflight, Snapshots, withTimeout } from '../../server/src/speed';
import { planHome, type CatalogBackend, type DiscoverQuery } from '../../shared/catalog/plan';
import type { Candidate } from '../../shared/catalog/merge';
import { SwrCache } from '../../shared/swr';

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe('withTimeout', () => {
  it('returns the value when in time, the fallback (and calls onTimeout) when late', async () => {
    expect(await withTimeout(Promise.resolve(1), 50, 0)).toBe(1);
    let late = false;
    expect(await withTimeout(wait(80).then(() => 1), 20, 0, () => (late = true))).toBe(0);
    expect(late).toBe(true);
  });
});

describe('CircuitBreaker', () => {
  it('opens after N consecutive failures, fails fast, lets one trial through after the open period, closes on success', () => {
    let t = 0;
    const b = new CircuitBreaker('X', 3, 1000, () => t);
    b.failure();
    b.failure();
    expect(b.state).toBe('closed');
    b.success(); // a success resets the count
    b.failure();
    b.failure();
    b.failure();
    expect(b.state).toBe('open');
    expect(() => b.before()).toThrow(CircuitOpenError);
    t = 1001;
    expect(b.state).toBe('half-open');
    b.before(); // the trial
    expect(() => b.before()).toThrow(CircuitOpenError); // only one at a time
    b.success();
    expect(b.state).toBe('closed');
    expect(b.opened).toBe(1);
  });
  it('a failed trial re-opens it', () => {
    let t = 0;
    const b = new CircuitBreaker('X', 1, 1000, () => t);
    b.failure();
    t = 1500;
    b.before();
    b.failure();
    expect(b.state).toBe('open');
  });
});

describe('Inflight', () => {
  it('concurrent callers with one key share one call; nothing is kept afterwards', async () => {
    const f = new Inflight();
    let n = 0;
    const load = async () => (n++, await wait(10), n);
    const [a, b] = await Promise.all([f.run('k', load), f.run('k', load)]);
    expect([a, b, n, f.shared]).toEqual([1, 1, 1, 1]);
    await f.run('k', load);
    expect(n).toBe(2);
  });
});

describe('Snapshots', () => {
  it('fresh → served; stale → served now and rebuilt in the background; missing → built (shared)', async () => {
    let t = 0;
    let builds = 0;
    const s = new Snapshots<number>(async () => ({ value: ++builds }), { freshMs: 100, maxStaleMs: 1000, now: () => t });
    const [a, b] = await Promise.all([s.get('k'), s.get('k')]);
    expect([a.value, b.value, a.from, builds]).toEqual([1, 1, 'built', 1]);
    expect((await s.get('k')).from).toBe('fresh');
    t = 500;
    const st = await s.get('k');
    expect([st.value, st.from]).toEqual([1, 'stale']);
    await wait(0);
    expect(builds).toBe(2);
    expect((await s.get('k')).value).toBe(2);
    t = 5000; // past maxStale: built inline
    expect((await s.get('k')).from).toBe('built');
  });
  it('invalidate drops the snapshot (a build already running for it is discarded) and can rebuild at once', async () => {
    let builds = 0;
    const s = new Snapshots<number>(async () => (await wait(5), { value: ++builds }), { freshMs: 10_000, maxStaleMs: 60_000 });
    await s.get('k');
    s.invalidate('k', true);
    expect(s.peek('k')).toBeUndefined();
    const r = await s.get('k');
    expect(r.value).toBe(2);
    expect(builds).toBe(2);
  });
  it('a partial snapshot is served but counts as stale and is retried until complete', async () => {
    let n = 0;
    const s = new Snapshots<number>(async () => ({ value: ++n, partial: n < 3 }), { freshMs: 10_000, maxStaleMs: 60_000, retryMs: 5, retries: 5 });
    expect((await s.get('k')).partial).toBe(true);
    // the retries run on a 5 ms timer: wait for them (bounded) rather than a fixed 60 ms a busy machine can overrun
    await vi.waitFor(() => expect(n).toBeGreaterThanOrEqual(3), { timeout: 5000, interval: 10 });
    const r = await s.get('k');
    expect([r.value, r.partial, r.from]).toEqual([3, false, 'fresh']);
    s.stop();
  });
});

describe('SwrCache seeding (persisted caches after a restart)', () => {
  it('a seeded stale entry is served at once and refreshed in the background', async () => {
    let t = 10_000;
    const c = new SwrCache(() => t);
    c.seed('k', 'old', 0);
    let loads = 0;
    expect(await c.get('k', 1000, async () => (loads++, 'new'))).toBe('old');
    await wait(0);
    expect(loads).toBe(1);
    expect(await c.get('k', 1000, async () => 'newer')).toBe('new');
    expect(c.entries(['k']).map((e) => e.key)).toEqual(['k']);
  });
});

describe('planner: prefetch and deadline', () => {
  const providers = { netflix: [1], max: [2], hulu: [3] } as never;
  const cand = (id: number): Candidate<null> => ({ key: `movie:${id}`, kind: 'movie', tmdbId: id, title: `T${id}`, popularity: 100 - (id % 50), voteCount: 5000, voteAverage: 7, genreIds: [28, 12, 16, 35, 80, 18, 10751, 14, 27, 9648, 10749, 878, 53, 99], language: 'en', hasPoster: true, date: '2026-10-01', data: null });
  const backend = (latency: (q: DiscoverQuery) => number, log: { start: number; q: DiscoverQuery }[]): CatalogBackend<null> => ({
    discover: async (q) => {
      log.push({ start: Date.now(), q });
      await wait(latency(q));
      return Array.from({ length: 20 }, (_, i) => cand((q.page ?? 1) * 1000 + i + (q.genres ? Number(String(q.genres).split(/[|,]/)[0]) * 10 : 0) + (q.providers?.[0] ?? 0) * 100000));
    },
    trending: async () => [cand(1), cand(2)],
    netflix: async () => null,
  });

  // virtual time (fake timers): the assertions are about how the planner schedules calls, not about how fast this machine is
  afterEach(() => { vi.useRealTimers(); });

  it('every list starts at once (the category rows no longer wait for each other)', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    const log: { start: number; q: DiscoverQuery }[] = [];
    const t0 = Date.now();
    let doneAt = -1;
    const run = planHome(backend(() => 40, log), providers, { now: new Date('2026-10-17T00:00:00Z'), concurrency: 64 }).then(() => { doneAt = Date.now(); });
    await vi.advanceTimersByTimeAsync(5000);
    await run;
    expect(log.length).toBeGreaterThan(20);
    // 40 ms per call: a serial category waterfall would take >= 20 x 40 ms = 800 virtual ms; started together it is a handful of rounds
    expect(doneAt - t0).toBeLessThan(400);
    expect(Math.max(...log.map((l) => l.start)) - t0).toBeLessThan(100);
  });

  it('past the deadline, missing lists count as empty and onPartial fires; the page still has its fast rows', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    const log: { start: number; q: DiscoverQuery }[] = [];
    let partial = 0;
    const t0 = Date.now();
    let doneAt = -1;
    const run = planHome(backend((q) => (q.genres ? 2000 : 20), log), providers, { now: new Date('2026-10-17T00:00:00Z'), concurrency: 64, deadline: Date.now() + 150, onPartial: () => partial++ })
      .then((r) => { doneAt = Date.now(); return r; });
    await vi.advanceTimersByTimeAsync(5000);
    const rows = await run;
    expect(doneAt - t0).toBeLessThan(600); // the 2000 ms genre lists did not hold the page
    expect(partial).toBe(1);
    expect(rows.some((r) => r.id === 'top10-all')).toBe(true);
    expect(rows.some((r) => r.id.startsWith('cat-') && r.id !== 'cat-international')).toBe(false);
  });
});

describe('within (throttles on the way to Ready)', () => {
  it('holds for the time asked, and a clock set back opens it instead of holding it shut (25 Dec 2026, a friend’s Windows)', () => {
    expect(within(undefined, 8_000, 5)).toBe(false);
    expect(within(100_000, 8_000, 107_999)).toBe(true);
    expect(within(100_000, 8_000, 108_000)).toBe(false);
    expect(within(100_000, 8_000, 40_000)).toBe(false);
  });
});

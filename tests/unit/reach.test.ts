// Settings > Stats reach estimate (server/src/catalog/reach.ts): the census splits big strata into pageable leaves, sampling is
// uniform within a stratum, unanswered checks are not recorded, answers survive a restart, and the estimate lands near the truth.
import { describe, expect, it } from 'vitest';
import { MIN_PER_TIER, Reach, TIERS, WARMUP_DAILY, type ReachDeps, type ReachKind } from '../../server/src/catalog/reach';

const DAY = 86_400_000;
/** a synthetic TMDB: `perTier[kind][tier]` titles spread evenly over 1950..2025; ids encode kind / tier; available = id % 10 < rate*10 */
function world(perTier: Record<ReachKind, number[]>, rate: Record<ReachKind, number[]>) {
  type T = { id: number; tier: number; date: string; kind: ReachKind };
  const all: T[] = [];
  for (const kind of ['movie', 'show'] as const)
    perTier[kind].forEach((n, tier) => {
      for (let i = 0; i < n; i++) {
        const d = new Date(Date.UTC(1950, 0, 1) + Math.floor((i / n) * 75 * 365) * DAY).toISOString().slice(0, 10);
        all.push({ id: (kind === 'movie' ? 1 : 2) * 10_000_000 + tier * 1_000_000 + i, tier, date: d, kind });
      }
    });
  let calls = 0;
  const discover: ReachDeps['discover'] = async (kind, p, page) => {
    calls++;
    const dk = kind === 'movie' ? 'primary_release_date' : 'first_air_date';
    const tier = TIERS.findIndex((t) => t.min === p['vote_count.gte']);
    const xs = all.filter((t) => t.kind === kind && t.tier === tier && t.date >= String(p[`${dk}.gte`]) && t.date <= String(p[`${dk}.lte`]));
    expect(page).toBeLessThanOrEqual(500);
    return { totalResults: xs.length, results: xs.slice((page - 1) * 20, page * 20).map((t) => ({ id: t.id, title: `T${t.id}`, year: Number(t.date.slice(0, 4)) })) };
  };
  const avail = (kind: ReachKind, id: number) => {
    const tier = Math.floor((id % 10_000_000) / 1_000_000);
    return (id % 100) / 100 < rate[kind][tier]!;
  };
  const truth = (kind: ReachKind) => all.filter((t) => t.kind === kind && avail(kind, t.id)).length;
  return { discover, avail, truth, calls: () => calls };
}

function memStore() {
  const m = new Map<string, { value: string; at: number }>();
  return { m, load: () => [...m].map(([key, v]) => ({ key, ...v })), save: (key: string, value: string, at: number) => void m.set(key, { value, at }) };
}

describe('reach estimate', () => {
  const sizes = { movie: [500, 3000, 24_000, 41_000], show: [100, 900, 5000, 12_000] };
  const rates = { movie: [0.99, 0.9, 0.6, 0.2], show: [0.98, 0.8, 0.5, 0.15] };

  it('splits strata over 10,000 into pageable leaves and counts them exactly', async () => {
    const w = world(sizes, rates);
    const store = memStore();
    let t = Date.UTC(2026, 11, 10);
    const r = new Reach({ discover: w.discover, check: async () => true, onNas: async () => false, store, now: () => t });
    await r.buildCensus();
    expect(r.sizes()).toEqual({ 'movie|0': 500, 'movie|1': 3000, 'movie|2': 24_000, 'movie|3': 41_000, 'show|0': 100, 'show|1': 900, 'show|2': 5000, 'show|3': 12_000 });
    const census = JSON.parse(store.m.get('census')!.value) as Record<string, { leaves: { n: number }[] }>;
    for (const st of Object.values(census)) for (const l of st.leaves) expect(l.n).toBeLessThanOrEqual(10_000);
    // weekly: a second call the same day asks nothing
    const c = w.calls();
    await r.buildCensus();
    expect(w.calls()).toBe(c);
    t += 8 * DAY;
    await r.buildCensus();
    expect(w.calls()).toBeGreaterThan(c);
  });

  it('is not ready until every tier has answers; then lands near the true total, with the truth inside its range', async () => {
    const w = world(sizes, rates);
    const store = memStore();
    let t = Date.UTC(2026, 11, 10);
    let seed = 7;
    const rand = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
    const deps: ReachDeps = { discover: w.discover, check: async (k, x) => w.avail(k, x.id), onNas: async () => false, store, now: () => t, rand, dailySamples: 10_000 };
    const r = new Reach(deps);
    for (let i = 0; i < 2 * MIN_PER_TIER; i++) await r.step();
    expect(r.estimate('movie')!.ready).toBe(false);
    for (let i = 0; i < 900; i++) {
      await r.step();
      t += 60_000;
    }
    for (const kind of ['movie', 'show'] as const) {
      const e = r.estimate(kind)!;
      const truth = w.truth(kind);
      expect(e.ready).toBe(true);
      expect(Math.abs(e.estimate - truth) / truth, `${kind} ${e.estimate} vs ${truth}`).toBeLessThan(0.12);
      expect(e.low).toBeLessThanOrEqual(truth);
      expect(e.high).toBeGreaterThanOrEqual(truth);
    }
    // a restart keeps the census and the sample
    const again = new Reach({ ...deps });
    expect(again.estimate('movie')).toEqual(r.estimate('movie'));
  });

  it('warms up with one burst (8 answers per tier), then keeps to the daily allowance; never records an unanswered check or estimates below the NAS', async () => {
    const w = world(sizes, rates);
    const store = memStore();
    const t = Date.UTC(2026, 11, 10);
    let asked = 0;
    const r = new Reach({ discover: w.discover, check: async () => (asked++ % 2 ? undefined : false), onNas: async () => false, store, now: () => t, dailySamples: 5 });
    expect(r.allowance()).toBe(WARMUP_DAILY);
    for (let i = 0; i < 400; i++) await r.step();
    const samples = [...store.m.keys()].filter((k) => k.startsWith('s|'));
    expect(samples.length).toBe(TIERS.length * 2 * MIN_PER_TIER);
    expect([...store.m.values()].filter((v) => v.value === '0').length).toBe(samples.length);
    expect(r.warm()).toBe(true);
    expect(r.allowance()).toBe(5);
    expect(await r.step()).toBe('idle');
    expect(r.estimate('movie', 12)!.estimate).toBe(12);
  });

  it('a title on the NAS counts as available without asking an indexer', async () => {
    const w = world(sizes, rates);
    let asked = 0;
    const r = new Reach({ discover: w.discover, check: async () => (asked++, false), onNas: async () => true, store: memStore(), dailySamples: 10 });
    for (let i = 0; i < 10; i++) await r.step();
    expect(asked).toBe(0);
    expect(r.estimate('movie')!.checked + r.estimate('show')!.checked).toBe(10);
  });
});

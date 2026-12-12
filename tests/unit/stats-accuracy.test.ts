// Settings > Stats "you can get" (11 Dec: the movie figure went from ~112,000 to ~84,000 overnight on 11 new answers in the
// 384,445-film 1-9 vote tier). The figure must say how sure it is, the sample must be paced to become precise, and a foreign
// film must be asked about by its original title too, so a release under that name is not counted as missing.
import { beforeEach, describe, expect, it } from 'vitest';
import { PRECISE_MARGIN, Reach, STEADY_DAILY, TIERS, type ReachDeps } from '../../server/src/catalog/reach';
import { Findable } from '../../server/src/catalog/findable';
import { SharedIndexerBudget, resetSharedIndexerBudget } from '../../server/src/pipeline/indexer-budget';
import { reachSub } from '../../web/src/pages/StatsSection';

const DAY = 86_400_000;

/** the live census and sample of 11 Dec 23:15Z (stratum sizes; found / asked per tier) */
const LIVE = {
  sizes: { movie: [5095, 18_844, 84_399, 384_445], show: [608, 3903, 15_649, 69_031] },
  found: { movie: [[8, 8], [7, 8], [4, 8], [1, 19]], show: [[8, 8], [7, 8], [7, 8], [5, 8]] },
};

function liveReach() {
  const census: Record<string, { total: number; leaves: { gte: string; lte: string; n: number }[] }> = {};
  const rows: { key: string; value: string; at: number }[] = [];
  const at = Date.UTC(2026, 11, 11);
  for (const kind of ['movie', 'show'] as const)
    LIVE.sizes[kind].forEach((n, tier) => {
      census[`${kind}|${tier}`] = { total: n, leaves: [{ gte: '1870-01-01', lte: '2026-12-10', n }] };
      const [x, asked] = LIVE.found[kind][tier]!;
      for (let i = 0; i < asked!; i++) rows.push({ key: `s|${kind}|${tier}|${tier * 1000 + i}`, value: i < x! ? '1' : '0', at });
    });
  rows.push({ key: 'census', value: JSON.stringify(census), at });
  const deps: ReachDeps = { discover: async () => ({ totalResults: 0, results: [] }), check: async () => false, onNas: async () => false, store: { load: () => rows, save: () => undefined }, now: () => at + 3_600_000 };
  return new Reach(deps);
}

describe('Stats: a sampled figure says how sure it is', () => {
  it('reproduces the live 11 Dec movie figure and flags it as not precise, with the range shown on the tile', () => {
    const e = liveReach().estimate('movie', 4)!;
    expect(e.estimate).toBe(84_017);
    expect(e.ready).toBe(true);
    expect(e.precise).toBe(false);
    expect(e.low).toBeLessThan(30_000);
    expect(e.high).toBeGreaterThan(140_000);
    expect(reachSub(e)).toMatch(/^Between \d{2},000 and \d{3},000$/);
  });

  it('a figure within ±10 % is shown alone as an estimate', () => {
    expect(reachSub({ estimate: 61_000, low: 56_000, high: 66_000, checked: 900, ready: true, precise: true })).toBe('Estimate');
    // an older server without the flag: the range is shown
    expect(reachSub({ estimate: 61_000, low: 40_000, high: 80_000, checked: 64, ready: true })).toBe('Between 40,000 and 80,000');
  });

  it('becomes precise with enough answers (synthetic world shaped like the live one)', async () => {
    const at = Date.UTC(2026, 11, 11);
    let t = at;
    let seed = 11;
    const rand = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
    const rate = { movie: [0.99, 0.9, 0.5, 0.06], show: [0.99, 0.9, 0.8, 0.6] };
    const discover: ReachDeps['discover'] = async (kind, p, page) => {
      const tier = TIERS.findIndex((x) => x.min === p['vote_count.gte']);
      const n = Math.min(LIVE.sizes[kind][tier]!, 9000); // one leaf per stratum is enough here
      return { totalResults: n, results: Array.from({ length: 20 }, (_, i) => ({ id: tier * 1e6 + ((page - 1) * 20 + i) % n, title: `T${i}` })) };
    };
    const r = new Reach({ discover, check: async (k, x) => rand() < rate[k][Math.floor(x.id / 1e6)]!, onNas: async () => false, store: { load: () => [], save: () => undefined }, now: () => t, rand, dailySamples: 100_000 });
    for (let i = 0; i < 1500; i++) {
      await r.step();
      t += 60_000;
    }
    const e = r.estimate('movie')!;
    expect(e.precise, `${e.low}-${e.high} around ${e.estimate}`).toBe(true);
    expect((e.high - e.low) / 2).toBeLessThanOrEqual(PRECISE_MARGIN * e.estimate);
  });

  it('spreads the steady allowance over the day (about 100 checks, one every ~15 minutes) after a check a minute while warming', () => {
    const r = liveReach();
    expect(r.warm()).toBe(true);
    expect(r.allowance()).toBe(STEADY_DAILY);
    expect(r.nextDelayMs()).toBe(Math.floor(DAY / STEADY_DAILY));
  });
});

describe('Stats: a foreign film is asked about by its original title too', () => {
  beforeEach(() => resetSharedIndexerBudget(new SharedIndexerBudget()));
  const prowlarr = (has: Record<string, string[]>) => {
    const queries: string[] = [];
    const f = (async (u: string) => {
      const url = new URL(u);
      if (url.pathname.endsWith('/indexerstatus')) return { ok: true, status: 200, json: async () => [] };
      if (url.pathname.endsWith('/indexer')) return { ok: true, status: 200, json: async () => [{ id: 2, name: 'The Pirate Bay', enable: true, protocol: 'torrent' }] };
      const q = url.searchParams.get('query')!;
      queries.push(q);
      return { ok: true, status: 200, json: async () => (has[q] ?? []).map((title) => ({ title })) };
    }) as unknown as typeof fetch;
    return { f, queries };
  };

  it('found under the original title only: counted as available (one extra search)', async () => {
    const { f, queries } = prowlarr({ 'La Haine 1995': ['La.Haine.1995.1080p.BluRay.x264'] });
    const fd = new Findable({ url: 'http://p', apiKey: 'k' }, f);
    expect(await fd.check({ kind: 'movie', title: 'Hate', year: 1995, tmdbId: 406 }, 'stats', 100, ['La Haine'])).toBe(true);
    expect(queries).toEqual(['Hate 1995', 'La Haine 1995']);
  });

  it('found under the English title: the original is not asked (no extra spend); neither: not available', async () => {
    const { f, queries } = prowlarr({ 'Amelie 2001': ['Amelie.2001.1080p.BluRay'] });
    const fd = new Findable({ url: 'http://p', apiKey: 'k' }, f);
    expect(await fd.check({ kind: 'movie', title: 'Amelie', year: 2001, tmdbId: 194 }, 'stats', 100, ['Le Fabuleux Destin d’Amélie Poulain'])).toBe(true);
    expect(queries).toEqual(['Amelie 2001']);
    expect(await fd.check({ kind: 'movie', title: 'Nobody Has It', year: 2001, tmdbId: 9 }, 'stats', 100, ['Personne'])).toBe(false);
    expect(queries.slice(1)).toEqual(['Nobody Has It 2001', 'Personne 2001']);
  });

  it('a non-Latin original title is not sent (the indexer would get an empty query); a cached English-only miss is not reused', async () => {
    const { f, queries } = prowlarr({});
    const fd = new Findable({ url: 'http://p', apiKey: 'k' }, f);
    expect(await fd.check({ kind: 'movie', title: 'Spirited Away', year: 2001, tmdbId: 129 })).toBe(false);
    expect(await fd.check({ kind: 'movie', title: 'Spirited Away', year: 2001, tmdbId: 129 }, 'stats', 100, ['千と千尋の神隠し'])).toBe(false);
    expect(queries).toEqual(['Spirited Away 2001']);
    expect(await fd.check({ kind: 'movie', title: 'Spirited Away', year: 2001, tmdbId: 129 }, 'stats', 100, ['Sen to Chihiro no Kamikakushi'])).toBe(false);
    expect(queries).toEqual(['Spirited Away 2001', 'Spirited Away 2001', 'Sen to Chihiro no Kamikakushi 2001']);
  });
});

describe('Stats: misses recorded before the better search are asked once more', () => {
  it('re-asks every legacy "not found" by id (original title passed), records the new answer, and then samples as usual', async () => {
    const base = liveReach() as unknown as { d: ReachDeps };
    const saved = new Map<string, string>();
    const looked: number[] = [];
    const deps: ReachDeps = {
      ...base.d,
      store: { load: base.d.store.load, save: (k, v) => void saved.set(k, v) },
      dailySamples: 1000,
      lookup: async (_k, id) => (looked.push(id), { id, title: `English ${id}`, originalTitle: `Original ${id}`, year: 2018 }),
      // the movie|1 miss (id 1007) is found under its original title
      check: async (k, t) => k === 'movie' && t.id === 1007 && t.originalTitle === 'Original 1007',
    };
    const r = new Reach(deps);
    const before = r.estimate('movie')!.estimate;
    const legacy = LIVE.found.movie.reduce((n, [x, a]) => n + a! - x!, 0) + LIVE.found.show.reduce((n, [x, a]) => n + a! - x!, 0);
    for (let i = 0; i < legacy; i++) expect(await r.step()).toBe('sampled');
    expect(looked).toHaveLength(legacy);
    expect(saved.get('s|movie|1|1007')).toBe('1');
    expect([...saved.values()].filter((v) => v === 'n')).toHaveLength(legacy - 1);
    expect(r.estimate('movie')!.estimate).toBe(86_372); // the 11 Dec hand check: Tricky Old Dogs is out as "Les Vieux Fourneaux"
    expect(before).toBe(84_017);
    // a restart does not ask again: 'n' is a new-style answer
    const rows = [...base.d.store.load().filter((x) => x.key === 'census'), ...[...saved].map(([key, value]) => ({ key, value, at: Date.UTC(2026, 11, 11) }))];
    const again = new Reach({ ...deps, store: { load: () => rows, save: () => undefined } });
    looked.length = 0;
    await again.step();
    expect(looked).toHaveLength(0);
  });
});

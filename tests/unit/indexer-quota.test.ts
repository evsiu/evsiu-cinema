// 2026-11-02: availability checks (no restart-proof allowance) + a blocklist audit sent ~800 searches an hour to NZBgeek and Prowlarr
// backed it off for 24 h. These pin the guards: the allowance survives a restart, nothing is searched when every indexer is backed off,
// and the blocklist audit has its own small daily allowance.
import { beforeEach, describe, expect, it } from 'vitest';
import { SharedIndexerBudget, resetSharedIndexerBudget } from '../../server/src/pipeline/indexer-budget';
import { Findable } from '../../server/src/catalog/findable';
import { IndexerBudget } from '../../server/src/usenet/nzb-source';
import type { TitleSummary } from '../../shared/types';

const title = (n: number) => ({ id: `tmdb-${n}`, kind: 'movie', title: `Film ${n}`, year: 2010, tmdbId: n, availability: { state: 'ondemand' } }) as unknown as TitleSummary;
const NOW = Date.parse('2026-11-02T12:00:00Z');

function prowlarr(opts: { indexers: object[]; status?: object[]; searches: string[] }) {
  return (async (url: string) => {
    const p = new URL(url).pathname;
    if (p.endsWith('/indexerstatus')) return { ok: true, status: 200, json: async () => opts.status ?? [] };
    if (p.endsWith('/indexer')) return { ok: true, status: 200, json: async () => opts.indexers };
    opts.searches.push(url);
    return { ok: true, status: 200, json: async () => [] };
  }) as unknown as typeof fetch;
}

beforeEach(() => resetSharedIndexerBudget(new SharedIndexerBudget())); // the shared indexer budget is process-wide: every test starts with a fresh one

describe('indexer quota guards', () => {
  it('searches nothing when every enabled indexer is backed off (no indexer ids would mean "search all of them")', async () => {
    const searches: string[] = [];
    const f = new Findable({ url: 'http://p', apiKey: 'k' }, prowlarr({ indexers: [{ id: 24, name: 'NZBgeek', enable: true, protocol: 'usenet' }], status: [{ indexerId: 24, disabledTill: '2026-11-03T21:00:00Z' }], searches }), 8, () => NOW);
    const keep = await f.filter([title(1), title(2)], 500);
    expect(searches).toEqual([]);
    expect([...keep].sort()).toEqual(['tmdb-1', 'tmdb-2']); // not asked = shown, never hidden
  });

  it('the daily allowance survives a restart', async () => {
    const rows: { key: string; value: string; at: number }[] = [];
    const store = { load: () => rows.slice(), save: (key: string, value: string, at: number) => void rows.push({ key, value, at }) };
    process.env.FINDABLE_DAILY_USENET = '2';
    process.env.FINDABLE_GAP_MS = '1';
    try {
      const searches: string[] = [];
      const mk = () => new Findable({ url: 'http://p', apiKey: 'k' }, prowlarr({ indexers: [{ id: 24, name: 'NZBgeek', enable: true, protocol: 'usenet' }], searches }), 8, () => NOW, store);
      await mk().filter([title(1), title(2)], 3000);
      expect(searches.length).toBe(2);
      await mk().filter([title(3), title(4)], 3000); // a fresh process, same store
      expect(searches.length).toBe(2); // allowance already spent
    } finally {
      delete process.env.FINDABLE_DAILY_USENET;
      delete process.env.FINDABLE_GAP_MS;
    }
  });

  it('IndexerBudget counts a rolling 24 h and refuses what does not fit', () => {
    let now = 0;
    const b = new IndexerBudget(() => 5, () => now);
    expect(b.take(2)).toBe(true);
    expect(b.take(3)).toBe(true);
    expect(b.take(1)).toBe(false);
    now += 86_400_001;
    expect(b.take(5)).toBe(true);
    expect(b.used).toBe(5);
  });
});

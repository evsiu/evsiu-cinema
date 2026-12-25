// The tiles' film series are thousands of TMDB reads, for an extra on the page. 25 Dec 2026: the first run after a restart ran beside a second
// one and beside every tile a visitor opened, and for 8 minutes the server got no new picture. However many ask, it stays narrow.
import { describe, expect, it } from 'vitest';
import { LiveCatalog } from '../../server/src/catalog/catalog';
import { limiter } from '../../shared/catalog/plan';
import { BRANDS } from '../../shared/catalog/brands';
import { SwrCache } from '../../shared/swr';

function rig() {
  let now = 0;
  const seen = { lists: 0, films: 0, maxLists: 0, maxFilms: 0, filmReads: 0 };
  const busy = async <T>(k: 'lists' | 'films', v: T): Promise<T> => {
    seen[k]++;
    const m = k === 'lists' ? 'maxLists' : 'maxFilms';
    seen[m] = Math.max(seen[m], seen[k]);
    await new Promise((r) => setTimeout(r, 1));
    seen[k]--;
    return v;
  };
  const films = Array.from({ length: 30 }, (_, i) => ({ title: { id: `f${i}`, kind: 'movie', title: `F${i}`, tmdbId: i + 1, popularity: i } }));
  const self = {
    sharedTmdb: {}, seerr: {}, collections: { row: async () => null }, cfg: { jellyfinApiKey: 'k' },
    tileCache: new SwrCache(() => now, 500), tileLim: limiter(2), filmSeries: new Map(), warmingBrands: null, brandsWarmedAt: null,
    collectionRow: () => busy('lists', { row: { id: 'r', title: 'r', items: films }, partial: false }),
    seriesOf: (id: number) => { seen.filmReads++; return busy('films', id % 2 ? 7 : null); },
    collection: async () => ({ name: 'Seven Collection', items: films.slice(0, 3).map((f) => f.title) }),
    mcuPhases: () => ({ films: () => [] }),
    tileSeries: LiveCatalog.prototype.tileSeries,
    warmBrands: LiveCatalog.prototype.warmBrands,
    readBrands: (LiveCatalog.prototype as unknown as { readBrands: () => Promise<void> }).readBrands,
  };
  return { cat: self as unknown as LiveCatalog, seen, later: (ms: number) => { now += ms; } };
}
const s = { profile: { isKids: false } } as Parameters<LiveCatalog['tileSeries']>[0];
const tiles = BRANDS.filter((b) => b.collections.length).slice(0, 12);

describe('film series of the tiles', () => {
  it('a dozen tiles opened one after the other: two worked out at a time, a list and a few films each, and all get their rows', async () => {
    const { cat, seen } = rig();
    const rows = await Promise.all(tiles.map((b) => cat.tileSeries(s, b.id)));
    expect(rows.every((r) => r.rows.some((x) => x.id === 'series-7'))).toBe(true);
    expect(seen.maxLists).toBeLessThanOrEqual(2);
    expect(seen.maxFilms).toBeLessThanOrEqual(8);
  });
  it('a second warm-up beside a running one is the same one, and reads one tile at a time', async () => {
    const { cat, seen } = rig();
    const small = { ...(cat as object), filmSeries: { has: () => true } } as unknown as LiveCatalog; // (films known: no pauses)
    const a = small.warmBrands();
    expect(small.warmBrands()).toBe(a);
    await a;
    expect(seen.maxLists).toBe(1);
    expect(seen.maxFilms).toBeLessThanOrEqual(2);
    expect(seen.filmReads).toBe(BRANDS.filter((b) => b.collections.length).length * 30);
  });
  it('all answers expire together: the next warm-up renews them one after the other', async () => {
    const { cat, seen, later } = rig();
    const small = { ...(cat as object), filmSeries: { has: () => true } } as unknown as LiveCatalog;
    await small.warmBrands();
    seen.maxLists = 0;
    later(13 * 3600_000);
    await small.warmBrands();
    expect(seen.maxLists).toBe(1);
  });
});

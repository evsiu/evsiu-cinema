// web/src/data/myList.ts: one answer for every + / ✓ (a watchlisted TMDB title and its Jellyfin twin match; toggles show at once and roll back)
import { afterEach, describe, expect, it } from 'vitest';
import { isListed, listKeys, refreshMyList, resetMyListStore, toggleMyList } from '../../web/src/data/myList';
import type { CinemaSource, TitleSummary } from '../../shared/types';

const T = (id: string, extra: Partial<TitleSummary> = {}): TitleSummary => ({
  id, kind: 'show', title: id, year: 2026, genres: [], overview: '', availability: { state: 'ondemand' },
  poster: { kind: 'proc', seed: id, label: id, variant: 'poster' }, backdrop: { kind: 'proc', seed: id, label: id, variant: 'backdrop' }, ...extra,
});
function fakeSource(list: TitleSummary[], fail = false) {
  const writes: [string, boolean][] = [];
  const src = {
    getMyList: async () => list,
    setMyList: async (t: TitleSummary, on: boolean) => {
      if (fail) throw new Error('Seerr is down');
      writes.push([t.id, on]);
    },
  } as unknown as CinemaSource;
  return { src, writes };
}

afterEach(() => resetMyListStore());

describe('My List store', () => {
  it('a title on the watchlist shows ✓ on every tile of it, even when the tile itself says nothing', async () => {
    const { src } = fakeSource([T('tmdb-tv-294607', { tmdbId: 294607 })]);
    await refreshMyList(src, 'p1');
    expect(isListed(T('tmdb-tv-294607', { tmdbId: 294607 }))).toBe(true);
    // the same show as a Jellyfin tile (owned later): matched by its TMDB identity
    expect(isListed(T('jf-abc', { tmdbId: 294607, jellyfinId: 'abc' }))).toBe(true);
    expect(isListed(T('tmdb-tv-1', { tmdbId: 1, user: { inMyList: false } }))).toBe(false);
  });
  it('before the list is read, the tile’s own flag decides', () => {
    expect(isListed(T('x', { user: { inMyList: true } }))).toBe(true);
    expect(isListed(T('y'))).toBe(false);
  });
  it('a toggle shows at once and rolls back when the write fails', async () => {
    const ok = fakeSource([]);
    await refreshMyList(ok.src, 'p1');
    const t = T('tmdb-tv-5', { tmdbId: 5 });
    const p = toggleMyList(ok.src, t, true);
    expect(isListed(t)).toBe(true);
    await p;
    expect(ok.writes).toEqual([['tmdb-tv-5', true]]);
    expect(isListed(t)).toBe(true);
    const bad = fakeSource([], true);
    await expect(toggleMyList(bad.src, T('tmdb-tv-6', { tmdbId: 6 }), true)).rejects.toThrow('Seerr is down');
    expect(isListed(T('tmdb-tv-6', { tmdbId: 6 }))).toBe(false);
  });
  it('another profile starts from its own list', async () => {
    await refreshMyList(fakeSource([T('tmdb-tv-7', { tmdbId: 7 })]).src, 'p1');
    expect(isListed(T('tmdb-tv-7', { tmdbId: 7 }))).toBe(true);
    await refreshMyList(fakeSource([]).src, 'p2');
    expect(isListed(T('tmdb-tv-7', { tmdbId: 7 }))).toBe(false);
  });
  it('keys: id, TMDB identity by kind, Jellyfin item', () => {
    expect(listKeys(T('jf-1', { kind: 'movie', tmdbId: 9, jellyfinId: '1' }))).toEqual(['jf-1', 'movie:9', 'jf:1']);
  });
});

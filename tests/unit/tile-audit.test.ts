// Tile accuracy: title + year collisions, remakes, regional titles, placeholder posters; plus the brand shelf's marks.
import { describe, expect, it } from 'vitest';
import { BRANDS } from '../../shared/catalog/brands';
import { COLLECTIONS } from '../../shared/catalog/collections';
import { matchTitle, netflixKey, sameTitle } from '../../shared/catalog/netflix';
import { auditCurated, auditTile, auditTiles, tmdbPosterOf, type TileTitle } from '../../shared/catalog/tile-audit';
import { pickTitle } from '../../server/src/catalog/collections';
import { TmdbLogos } from '../../server/src/images/logos';
import { StateDb } from '../../server/src/state';
import type { ImageRef } from '../../shared/types';

const poster = (file = '/abc.jpg', size = 'w500'): ImageRef => ({ kind: 'url', url: `/api/img?src=${encodeURIComponent(`tmdb:${size}:${file}`)}` });
const tile = (o: Partial<TileTitle> & { id: string }): TileTitle => ({ kind: 'movie', title: 'X', year: 2000, poster: poster(), ...o });

describe('tile audit', () => {
  it('passes a right tile and reads the poster file', () => {
    expect(auditTile(tile({ id: 'tmdb-movie-1', title: 'Halloween', year: 1978, tmdbId: 1 }), { kind: 'movie', title: 'Halloween', year: 1978 })).toEqual([]);
    expect(tmdbPosterOf(poster('/q1.jpg', 'w342'))).toEqual({ size: 'w342', file: '/q1.jpg' });
  });
  it('catches a remake standing in for its original, a namesake, the wrong kind and a wrong id', () => {
    const want = { kind: 'movie' as const, title: 'Halloween', year: 1978 };
    expect(auditTile(tile({ id: 'tmdb-movie-424139', title: 'Halloween', year: 2018 }), want)).toEqual(['expected 1978, got 2018']);
    expect(auditTile(tile({ id: 'tmdb-movie-2', title: 'Halloween II', year: 1978 }), want)[0]).toMatch(/expected "Halloween"/);
    expect(auditTile(tile({ id: 'tmdb-tv-3', kind: 'show', title: 'Halloween', year: 1978 }), want)[0]).toMatch(/expected a movie/);
    expect(auditTile(tile({ id: 'tmdb-tv-3', kind: 'movie' }))[0]).toMatch(/is a show/);
    expect(auditTile(tile({ id: 'tmdb-movie-9', tmdbId: 8 }))[0]).toMatch(/disagrees/);
    expect(auditTile(tile({ id: 'tmdb-movie-9' }), { kind: 'movie', title: 'X', tmdbId: 10 })[0]).toMatch(/expected TMDB 10/);
  });
  it('accepts a regional title through its original title, and a ±1 year', () => {
    expect(auditTile(tile({ id: 'tmdb-movie-1', title: 'Spirited Away', originalTitle: '千と千尋の神隠し', year: 2002 }), { kind: 'movie', title: '千と千尋の神隠し', year: 2001 })).toEqual([]);
  });
  it('flags placeholder and non-poster images, repeats, and one title+year behind two ids', () => {
    expect(auditTile(tile({ id: 'tmdb-movie-1', poster: { kind: 'proc', seed: 's', label: 'X', variant: 'poster' } }))).toEqual(['no poster: a placeholder card']);
    expect(auditTile(tile({ id: 'tmdb-movie-1', poster: poster('/a.png', 'w1280') }))[0]).toMatch(/not a poster size/);
    expect(auditTile(tile({ id: 'tmdb-movie-1', poster: { kind: 'url', url: '/api/img?src=jf%3Aabc' } }))[0]).toMatch(/not a TMDB/);
    const f = auditTiles([tile({ id: 'tmdb-movie-1', title: 'Dune', year: 2021 }), tile({ id: 'tmdb-movie-1', title: 'Dune', year: 2021 }), tile({ id: 'tmdb-movie-2', title: 'Dune', year: 2021 }), tile({ id: 'tmdb-movie-3', title: 'Dune', year: 1984 })]);
    expect(f.map((x) => [x.index, x.problems[0]])).toEqual([[1, 'repeats tile 0'], [2, 'same title and year as tmdb-movie-1']]);
  });
  it('audits a curated list: missing titles and wrong years are reported', () => {
    const r = auditCurated([['m', 'The Fly', 1986], ['m', 'Heat', 1995], ['s', 'Dune', 2021]], [tile({ id: 'tmdb-movie-1', title: 'The Fly', year: 1958 }), tile({ id: 'tmdb-movie-5', title: 'Heat', year: 1995 })]);
    expect(r.missing).toEqual(['Dune (2021)']);
    expect(r.wrong.map((w) => w.problems[0])).toEqual(['expected 1986, got 1958']);
  });
});

describe('title matching defects found by the audit', () => {
  it('sameTitle: hyphen vs joined, non-Latin as written, short titles never merge', () => {
    expect(sameTitle('Spider-Man', 'Spiderman')).toBe(true);
    expect(sameTitle('Up', 'U P')).toBe(false);
    expect(sameTitle('오징어 게임', '오징어 게임')).toBe(true);
    expect(sameTitle('오징어 게임', '기생충')).toBe(false);
  });
  it('netflixKey: two non-Latin titles never share a cache entry', () => {
    expect(netflixKey({ title: '오징어 게임', kind: 'tv' })).not.toBe(netflixKey({ title: '기생충', kind: 'tv' }));
    expect(netflixKey({ title: 'The Gentlemen (S2)', kind: 'tv' })).toBe(netflixKey({ title: 'Gentlemen', kind: 'tv' }));
  });
  it('a near match respects word boundaries ("love is" is not inside "glove island")', () => {
    expect(matchTitle({ title: 'Glove Island', kind: 'movie' }, [{ id: 1, kind: 'movie', title: 'Love Is', popularity: 99 }])).toBeUndefined();
  });
  it('a near match prefers the fewest extra words, then the chart-week year, over raw popularity', () => {
    const rs = [
      { id: 1, kind: 'tv' as const, title: 'Love Is Blind: Brazil', date: '2025-01-01', popularity: 10 },
      { id: 2, kind: 'tv' as const, title: 'Love Is Blind: Brazil Reunion Special', date: '2025-01-01', popularity: 99 },
    ];
    expect(matchTitle({ title: 'Love Is Blind', kind: 'tv', week: '2026-10-04' }, rs)?.id).toBe(1);
    const rs2 = [
      { id: 3, kind: 'movie' as const, title: 'Presents: Preach, Pray, Love Now', date: '1999-01-01', popularity: 99 },
      { id: 4, kind: 'movie' as const, title: 'Preach, Pray, Love', date: '2026-01-01', popularity: 5 },
    ];
    expect(matchTitle({ title: 'Terry McMillan Presents: Preach, Pray, Love', kind: 'movie', week: '2026-10-04' }, rs2)?.id).toBe(4);
  });
  it('remakes: the chart week picks the right Dune', () => {
    const rs = [
      { id: 10, kind: 'movie' as const, title: 'Dune', date: '1984-12-14', popularity: 80 },
      { id: 11, kind: 'movie' as const, title: 'Dune', date: '2021-09-15', popularity: 70 },
    ];
    expect(matchTitle({ title: 'Dune', kind: 'movie', week: '2021-10-04' }, rs)?.id).toBe(11);
  });
  const mv = (id: number, title: string, date: string, extra: object = {}) => ({ id, mediaType: 'movie' as const, title, releaseDate: date, ...extra });
  it('pickTitle: a same-year namesake goes to the better-known one regardless of search order', () => {
    const a = mv(1, 'Halloween', '2018-10-19', { popularity: 5 });
    const b = mv(2, 'Halloween', '2018-10-19', { popularity: 90 });
    expect(pickTitle([a, b], 'movie', 'Halloween', 2018)?.id).toBe(2);
    expect(pickTitle([b, a], 'movie', 'Halloween', 2018)?.id).toBe(2);
  });
  it('pickTitle: the nearest year beats popularity; undated results never match', () => {
    expect(pickTitle([mv(1, 'The Thing', '1983-01-01', { popularity: 1 }), mv(2, 'The Thing', '1982-06-25', { popularity: 1 })], 'movie', 'The Thing', 1982)?.id).toBe(2);
    expect(pickTitle([mv(3, 'The Thing', '')], 'movie', 'The Thing', 0)).toBeNull();
  });
  it('pickTitle: a regional TMDB title still finds the curated (original) title', () => {
    expect(pickTitle([mv(7, 'Spirited Away', '2001-07-20', { originalTitle: 'Sen to Chihiro no kamikakushi' })], 'movie', 'Sen to Chihiro no Kamikakushi', 2001)?.id).toBe(7);
  });
});

describe('every curated collection title', () => {
  it('has a sane year, a kind, and no title+year listed twice in one collection', () => {
    for (const c of COLLECTIONS) {
      const seen = new Set<string>();
      for (const [k, title, year] of c.source.titles ?? []) {
        expect(year, `${c.id}: ${title}`).toBeGreaterThan(1890);
        expect(year, `${c.id}: ${title}`).toBeLessThanOrEqual(2030);
        const key = `${k}|${title.toLowerCase()}|${year}`;
        expect(seen.has(key), `${c.id} lists ${title} (${year}) twice`).toBe(false);
        seen.add(key);
      }
    }
  });
});

describe('brand shelf marks', () => {
  it('no two brands share one fixed logo file (a copied path is a wrong tile), and files look like TMDB paths', () => {
    const files = BRANDS.filter((b) => b.logo).map((b) => b.logo!);
    expect(new Set(files).size).toBe(files.length);
    for (const f of files) expect(f).toMatch(/^\/[A-Za-z0-9_-]{20,40}\.(png|jpg|webp)$/);
  });
  it('every brand has a mark source (a file or a TMDB id + match word) so no tile can only ever be blank', () => {
    for (const b of BRANDS) expect(!!b.logo || !!b.tmdb, b.id).toBe(true);
  });
  it('the lookup word of a looked-up brand appears in its label or id (a wrong id can never pass for it)', () => {
    for (const b of BRANDS.filter((x) => x.tmdb)) {
      const hay = `${b.label} ${b.id}`.toLowerCase();
      expect(hay.includes(b.tmdb!.match.toLowerCase()) || b.id === 'sony' || b.id === 'mgm', b.id).toBe(true);
    }
  });
  const mk = (handler: (url: string) => { status: number; body?: unknown }) => {
    const calls: string[] = [];
    const f = (async (u: string) => {
      calls.push(u);
      const r = handler(u);
      return { status: r.status, ok: r.status < 400, json: async () => r.body, headers: new Headers() };
    }) as unknown as typeof fetch;
    return { logos: new TmdbLogos(new StateDb(':memory:'), 'tok', 'http://tmdb', f), calls };
  };
  it('a looked-up brand reports pending until the answer is in, and "none" only for a real verdict', async () => {
    const { logos } = mk((u) => (u.includes('/company/7') ? { status: 200, body: { name: 'Neon', logo_path: '/neon.png' } } : { status: 500 }));
    expect(logos.brandVerdict('company', 7)).toBe('unknown');
    await logos.resolveBrands([{ kind: 'company', id: 7, match: 'neon' }, { kind: 'company', id: 8, match: 'laika' }], 1500);
    expect(logos.brandVerdict('company', 7)).toBe('logo');
    expect(logos.brandVerdict('company', 8)).toBe('unknown'); // a 500 is a hiccup, not a verdict: the shelf asks again
  });
  it('a 404 is a verdict (lettering is final); without a token nothing is pending', async () => {
    const { logos } = mk(() => ({ status: 404 }));
    await logos.resolveBrands([{ kind: 'network', id: 9, match: 'fx' }], 1500);
    expect(logos.brandVerdict('network', 9)).toBe('none');
    expect(new TmdbLogos(new StateDb(':memory:'), undefined).brandVerdict('company', 1)).toBe('none');
  });
  it('a wrong id never shows another house\'s mark', async () => {
    const { logos } = mk((u) => (u.includes('/network/88') ? { status: 200, body: { name: 'FXX', logo_path: '/fxx.png' } } : { status: 404 }));
    await logos.resolveBrands([{ kind: 'network', id: 88, match: 'amc' }], 1500);
    expect(logos.brandLogo('network', 88)).toBeUndefined();
  });
});

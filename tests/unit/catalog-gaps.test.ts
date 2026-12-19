// Curated-title resolution (subtitle / regional titles), posterless studio tiles, and same-title duplicates inside a row.
import { describe, expect, it } from 'vitest';
import { collectionById } from '../../shared/catalog/collections';
import { dedupeSameTitle, planCollection, type CollectionBackend } from '../../shared/catalog/collections-plan';
import type { Candidate } from '../../shared/catalog/merge';
import { looseTitle, titleHead, titleQueries } from '../../shared/catalog/netflix';
import { auditCurated, auditTile, type TileTitle } from '../../shared/catalog/tile-audit';
import { pickTitle } from '../../server/src/catalog/collections';

const mv = (id: number, title: string, date: string, extra: object = {}) => ({ id, mediaType: 'movie' as const, title, releaseDate: date, ...extra });

describe('curated title resolution', () => {
  it('titleHead / titleQueries cut at the subtitle', () => {
    expect(titleHead('Pushpa: The Rise - Part 1')).toBe('Pushpa');
    expect(titleHead('Spider-Man')).toBe('Spider-Man');
    expect(titleQueries('Lagaan')).toEqual(['Lagaan']);
    expect(titleQueries('Ponniyin Selvan: Part One')).toEqual(['Ponniyin Selvan: Part One', 'Ponniyin Selvan']);
    expect(titleQueries('Up: X')).toEqual(['Up: X']); // head too short to search alone
  });
  it('looseTitle: same head with a different or missing subtitle; never a bare sequel number', () => {
    expect(looseTitle('Lagaan: Once Upon a Time in India', 'Lagaan')).toBe(true);
    expect(looseTitle('Pushpa: The Rise', 'Pushpa: The Rise - Part 1')).toBe(true);
    expect(looseTitle('Ponniyin Selvan: I', 'Ponniyin Selvan: Part One')).toBe(true);
    expect(looseTitle('Halloween II', 'Halloween')).toBe(false);
    expect(looseTitle('Halloween Kills', 'Halloween')).toBe(false);
  });
  it('pickTitle: Lagaan -> its long TMDB title; Pushpa / Ponniyin Selvan -> the same-year part, not the sequel', () => {
    const rs = [
      mv(1, 'Lagaan: Once Upon a Time in India', '2001-06-15', { originalTitle: 'लगान' }),
      mv(2, 'Pushpa 2: The Rule', '2024-12-05'),
      mv(3, 'Pushpa: The Rise', '2021-12-17'),
      mv(4, 'Ponniyin Selvan: II', '2023-04-28'),
      mv(5, 'Ponniyin Selvan: I', '2022-09-30'),
    ];
    expect(pickTitle(rs, 'movie', 'Lagaan', 2001)?.id).toBe(1);
    expect(pickTitle(rs, 'movie', 'Pushpa: The Rise - Part 1', 2021)?.id).toBe(3);
    expect(pickTitle(rs, 'movie', 'Ponniyin Selvan: Part One', 2022)?.id).toBe(5);
  });
  it('pickTitle: an exact title still beats a loose one, and a loose one needs the year', () => {
    const rs = [mv(1, 'Lagaan: Once Upon a Time in India', '2001-06-15', { popularity: 99 }), mv(2, 'Lagaan', '2001-06-15', { popularity: 1 })];
    expect(pickTitle(rs, 'movie', 'Lagaan', 2001)?.id).toBe(2);
    expect(pickTitle([rs[0]!], 'movie', 'Lagaan', 1990)).toBeNull();
  });
  it('pickTitle: the lenient pass takes a lone exact title two years off, never an ambiguous pair', () => {
    const one = [mv(1, 'Our Fires Still Burn', '2023-05-01')];
    expect(pickTitle(one, 'movie', 'Our Fires Still Burn', 2021)).toBeNull();
    expect(pickTitle(one, 'movie', 'Our Fires Still Burn', 2021, { lenient: true })?.id).toBe(1);
    const two = [mv(1, 'Our Fires Still Burn', '2023-05-01'), mv(2, 'Our Fires Still Burn', '2019-05-01')];
    expect(pickTitle(two, 'movie', 'Our Fires Still Burn', 2021, { lenient: true })).toBeNull();
    expect(pickTitle([mv(3, 'Our Fires Still Burn', '2025-05-01')], 'movie', 'Our Fires Still Burn', 2021, { lenient: true })).toBeNull();
  });
  it('the tile audit accepts the long TMDB title for a curated short one', () => {
    const t: TileTitle = { id: 'tmdb-movie-1', kind: 'movie', title: 'Lagaan: Once Upon a Time in India', year: 2001, poster: { kind: 'url', url: `/api/img?src=${encodeURIComponent('tmdb:w500:/a.jpg')}` } };
    expect(auditTile(t, { kind: 'movie', title: 'Lagaan', year: 2001 })).toEqual([]);
    expect(auditCurated([['m', 'Lagaan', 2001]], [t]).missing).toEqual([]);
    expect(auditTile({ ...t, title: 'Halloween II', year: 1981 }, { kind: 'movie', title: 'Halloween', year: 1981 })[0]).toMatch(/expected "Halloween"/);
  });
});

const cand = (id: number, title: string, date: string | undefined, o: Partial<Candidate> = {}): Candidate => ({ key: `movie:${id}`, kind: 'movie', tmdbId: id, title, date, voteCount: 1000, hasPoster: true, language: 'en', popularity: 10, ...o });
const tvc = (id: number, title: string, date: string, o: Partial<Candidate> = {}): Candidate => ({ ...cand(id, title, date, o), key: `tv:${id}`, kind: 'tv' });

describe('same title in one row', () => {
  it('dedupeSameTitle keeps the record with the most votes (then a poster), at the first copy\'s place', () => {
    const a = tvc(10160, 'Big Brother', '2000-07-05', { voteCount: 200 });
    const b = tvc(11366, 'Big Brother', '2000-07-05', { voteCount: 900 });
    const other = tvc(1, 'Survivor', '2000-05-31');
    expect(dedupeSameTitle([a, other, b]).map((c) => c.tmdbId)).toEqual([11366, 1]);
    const p = tvc(2, 'X', '2020-01-01', { voteCount: 5, hasPoster: false });
    const q = tvc(3, 'X', '2020-01-01', { voteCount: 5, hasPoster: true });
    expect(dedupeSameTitle([p, q]).map((c) => c.tmdbId)).toEqual([3]);
  });
  it('different year, different kind and undated titles are all kept', () => {
    const items = [tvc(1, 'Dune', '2021-01-01'), tvc(2, 'Dune', '1984-01-01'), cand(3, 'Dune', '2021-01-01'), cand(4, 'Untitled', undefined), cand(5, 'Untitled', undefined)];
    expect(dedupeSameTitle(items)).toHaveLength(5);
  });
  it('a planned row has Big Brother once', async () => {
    const def = collectionById('reality-competition')!;
    const b: CollectionBackend = {
      discover: async (q: { kind: string; page?: number }) => (q.kind === 'tv' && q.page === 1 ? [tvc(10160, 'Big Brother', '2000-07-05', { voteCount: 300, genreIds: [10764] }), tvc(11366, 'Big Brother', '2000-07-05', { voteCount: 800, genreIds: [10764] }), ...[2, 3, 4, 5, 6].map((i) => tvc(i, `Show ${i}`, '2015-01-01', { genreIds: [10764] }))] : []),
      trending: async () => [],
      netflix: async () => null,
      keyword: async () => 1,
    } as unknown as CollectionBackend;
    const row = await planCollection(b, def, { now: new Date('2026-11-03T12:00:00Z'), limit: 20 });
    expect(row?.items.filter((i) => i.title === 'Big Brother').map((i) => i.tmdbId)).toEqual([11366]);
  });
});

describe('studio rows hide posterless unreleased tiles', () => {
  it('keeps released titles and unreleased titles with a poster; drops announced films without one', async () => {
    const def = collectionById('universal')!;
    const now = new Date('2026-11-03T12:00:00Z');
    const items = [
      ...[1, 2, 3].map((i) => cand(i, `Out ${i}`, '2019-01-01', { genreIds: [28] })),
      cand(10, 'Released No Poster', '2018-01-01', { hasPoster: false, voteCount: 900, genreIds: [28] }),
      cand(11, 'Soon With Poster', '2027-03-01', { voteCount: 0, genreIds: [28] }),
      cand(12, 'Untitled Universal Event Film', '2027-06-01', { hasPoster: false, voteCount: 0, genreIds: [28] }),
      cand(13, 'Undated Announced', undefined, { hasPoster: false, voteCount: 0, genreIds: [28] }),
    ];
    const b = { discover: async () => items, trending: async () => [], netflix: async () => null, company: async () => 33 } as unknown as CollectionBackend;
    const row = await planCollection(b, def, { now, limit: 40 });
    const titles = row?.items.map((i) => i.title) ?? [];
    expect(titles).toContain('Released No Poster');
    expect(titles).toContain('Soon With Poster');
    expect(titles).not.toContain('Untitled Universal Event Film');
    expect(titles).not.toContain('Undated Announced');
  });
});

describe('CollectionsService.backend.titles', () => {
  it('falls back to the subtitle-less query, then page 2, and fetches a pinned id directly', async () => {
    const { CollectionsService } = await import('../../server/src/catalog/collections');
    const calls: string[] = [];
    const seerr = {
      search: async (q: string, _u?: number, page = 1) => {
        calls.push(`${q}#${page}`);
        if (q === 'Pushpa') return { results: [mv(3, 'Pushpa: The Rise', '2021-12-17', { popularity: 5 })] };
        if (q === 'Our Fires Still Burn' && page === 2) return { results: [mv(9, 'Our Fires Still Burn', '2021-03-01')] };
        return { results: [] };
      },
      movie: async (id: number) => ({ title: 'Pinned', releaseDate: '2010-01-01', genres: [{ id: 18 }], id }),
    };
    const svc = new CollectionsService(seerr as never, null);
    const got = await svc.backend.titles!([['m', 'Pushpa: The Rise - Part 1', 2021], ['m', 'Our Fires Still Burn', 2021], ['m', 'Whatever', 2010, 777]]);
    expect(got.map((c) => c.tmdbId)).toEqual([3, 9, 777]);
    expect(calls).toContain('Pushpa#1');
    expect(calls).toContain('Our Fires Still Burn#2');
  });
});

describe('the BBC page reads every BBC channel', () => {
  it('asks discover for each channel the seeds name (One, Two, Three, Four…), 5 pages each at limit 100, not only the first network', async () => {
    const def = collectionById('bbc')!;
    const asked: { network?: number; page?: number; sortBy?: string }[] = [];
    const b = {
      seed: async (s: { title: string }) => (s.title === 'Doctor Who' ? { network: 4, networks: [4] } : s.title === 'Top Gear' ? { network: 332, networks: [332] } : s.title === 'Fleabag' ? { network: 3, networks: [3] } : null),
      discover: async (q: { kind: string; network?: number; page?: number; sortBy?: string }) => {
        asked.push({ network: q.network, page: q.page, sortBy: q.sortBy });
        if ((q.page ?? 1) > 5) return []; // each channel's list ends on page 5
        return [tvc(q.network! * 100 + (q.page ?? 1), `Show ${q.network}-${q.page}`, '2015-01-01', { voteCount: 400, genreIds: [18] })];
      },
      trending: async () => [], netflix: async () => null, keyword: async () => 1, company: async () => 1,
    } as unknown as CollectionBackend;
    const row = await planCollection(b, def, { now: new Date('2026-11-03T12:00:00Z'), limit: 100, pages: 5 });
    expect([...new Set(asked.map((a) => a.network))].sort((a, b2) => a! - b2!)).toEqual([3, 4, 332]);
    // 5 popularity pages; the newest-first completion read (these lists end early, so it runs) reads one page past the last filled one
    expect(Math.max(...asked.filter((a) => a.sortBy === 'popularity.desc').map((a) => a.page ?? 0))).toBe(5);
    expect(row?.items.length).toBe(15);
  });
});

describe('CollectionsService.backend.discover', () => {
  it("the planner's page n reads TMDB pages 2n-1 and 2n (a deeper page is new titles, not pages 1-2 again)", async () => {
    const { CollectionsService } = await import('../../server/src/catalog/collections');
    const pages: number[] = [];
    const res = (page: number) => ({ page, totalPages: 50, results: Array.from({ length: 20 }, (_, i) => ({ id: page * 100 + i, mediaType: 'movie', title: `M${page}-${i}`, releaseDate: '2015-01-01', genreIds: [18], posterPath: '/p.jpg' })) });
    const seerr = { discoverMovies: async (p: { page: number }) => (pages.push(p.page), res(p.page)), discoverTv: async (p: { page: number }) => (pages.push(p.page), res(p.page)) };
    const svc = new CollectionsService(seerr as never, null);
    const one = await svc.backend.discover({ kind: 'movie', sortBy: 'popularity.desc', region: 'US', page: 1 });
    const two = await svc.backend.discover({ kind: 'movie', sortBy: 'popularity.desc', region: 'US', page: 2 });
    expect(pages).toEqual([1, 2, 3, 4]);
    expect(new Set([...one, ...two].map((c) => c.key)).size).toBe(80);
  });
});

describe('every category row on Home / Movies / Shows has a "See all"', () => {
  it('a category is one of the genres (its /genre page) or names the page that lists all of it (Anime, International, Reality)', async () => {
    const { CATEGORIES } = await import('../../shared/catalog/services');
    const { genreById } = await import('../../shared/genres');
    const { themeById } = await import('../../shared/search/themes');
    for (const c of CATEGORIES) {
      if (genreById(c.id)) continue;
      expect(c.seeAll, c.id).toMatch(/^\/(theme|collections)\//);
      const id = c.seeAll!.split('/')[2]!;
      if (c.seeAll!.startsWith('/theme/')) expect(themeById(id), c.seeAll).toBeDefined();
      else expect(collectionById(id), c.seeAll).toBeDefined();
    }
  });
});

import { describe, expect, it } from 'vitest';
import { allowedForProfile, applyFilters, certLevel } from '../../shared/filters';
import {
  becauseYouWatchedRow, collectionRows, continueWatchingRow, filterRowsForProfile, genreRows, leavingSoonRow, newOnEvsiuRow, nextUpRow, pickHero, recentRow, top10Row,
} from '../../shared/rows';
import type { Episode } from '../../shared/types';
import { ALL, T, title } from './fixtures';

const ep = (n: number): Episode => ({ id: `e${n}`, showId: 's1', season: 1, number: n, title: `Ep ${n}`, overview: '', runtimeMin: 50, still: { kind: 'url', url: '' }, availability: { state: 'ready' } });

describe('row builders', () => {
  it('recently played keeps every percentage (barely started and finished too), newest first', () => {
    const r = recentRow([
      { title: T.meridian, progress: 0.5, lastPlayed: '2026-10-01' },
      { title: T.vector, progress: 1, lastPlayed: '2026-10-06' },
      { title: T.fennel, progress: 0.01, lastPlayed: '2026-10-07' },
    ], { now: Date.parse('2026-10-10') })!;
    expect(r.id).toBe('recent');
    expect(r.items.map((i) => i.title.id)).toEqual([T.fennel.id, T.vector.id, T.meridian.id]);
    expect(r.items[1].title.user?.played).toBe(true);
    expect(r.layout).toBe('poster'); // cover art, opens the title page
    expect(recentRow([{ title: T.fennel, progress: 0.2, lastPlayed: '2026-10-08' }, { title: T.fennel, episode: ep(2), progress: 0.5, lastPlayed: '2026-10-09' }], { now: Date.parse('2026-10-10') })!.items).toHaveLength(1); // one per show
    expect(recentRow([])).toBeNull();
  });
  it('continue watching keeps 2–95 %, newest first, honours hidden', () => {
    const r = continueWatchingRow([
      { title: T.meridian, progress: 0.5, lastPlayed: '2026-10-01' },
      { title: T.lowtide, episode: ep(3), progress: 0.3, lastPlayed: '2026-10-05' },
      { title: T.vector, progress: 0.99, lastPlayed: '2026-10-06' },
      { title: T.fennel, progress: 0.01, lastPlayed: '2026-10-07' },
      { title: T.sundial, progress: 0.4, lastPlayed: '2026-10-08' },
    ], new Set(['m6']))!;
    expect(r.items.map((i) => i.title.id)).toEqual(['s1', 'm1']);
    expect(r.items[0].caption).toBe('S1 · E3  Ep 3');
    expect(r.items[1].title.user?.progress).toBe(0.5);
    expect(r.layout).toBe('landscape');
    expect(r.removable).toBe(true);
  });
  it('empty continue watching → null', () => {
    expect(continueWatchingRow([])).toBeNull();
  });
  it('next up row', () => {
    expect(nextUpRow([{ title: T.lowtide, episode: ep(4) }])!.items[0].caption).toBe('S1 · E4  Ep 4');
    expect(nextUpRow([])).toBeNull();
  });
  it('top 10 sorts by popularity and caps at 10', () => {
    const many = Array.from({ length: 14 }, (_, i) => title({ id: `x${i}`, title: `X${i}`, popularity: i }));
    const r = top10Row(many)!;
    expect(r.items).toHaveLength(10);
    expect(r.items[0].title.id).toBe('x13');
    expect(r.layout).toBe('top10');
    expect(top10Row(many.slice(0, 2))).toBeNull();
  });
  it('new on evsiu: only on-NAS with addedOn, newest first', () => {
    const r = newOnEvsiuRow([
      { ...T.meridian, addedOn: '2026-10-01' },
      { ...T.fennel, addedOn: '2026-10-10' },
      { ...T.ashfall, addedOn: '2026-10-12' },
      T.vector,
    ])!;
    expect(r.items.map((i) => i.title.id)).toEqual(['m5', 'm1']);
  });
  it('because you watched uses genre overlap', () => {
    const r = becauseYouWatchedRow(T.halcyon, ALL)!;
    expect(r.title).toBe('Because you watched Halcyon Drift');
    expect(r.items[0].title.genres).toContain('Sci-Fi');
    expect(r.items.find((i) => i.title.id === 'm3')).toBeUndefined();
  });
  it('genre rows need a minimum count', () => {
    const rows = genreRows(ALL, ['comedy', 'western'], 2);
    expect(rows.map((r) => r.id)).toEqual(['genre-comedy']);
    expect(rows[0].seeAll).toBe('/genre/comedy');
  });
  it('leaving soon within 14 days, soonest first', () => {
    const now = new Date('2026-10-13T00:00:00Z');
    const r = leavingSoonRow([
      { ...T.meridian, leavingOn: '2026-10-20T00:00:00Z' },
      { ...T.fennel, leavingOn: '2026-10-15T00:00:00Z' },
      { ...T.vector, leavingOn: '2026-12-01T00:00:00Z' },
    ], now)!;
    expect(r.items.map((i) => i.title.id)).toEqual(['m5', 'm1']);
    expect(r.items[0].caption).toMatch(/^Leaving Oct 1[45]/);
  });
  it('collections need ≥2 titles', () => {
    const rows = collectionRows([{ ...T.meridian, collection: 'Meridian' }, { ...T.vector, collection: 'Meridian', year: 2019 }, { ...T.fennel, collection: 'Solo' }]);
    expect(rows).toHaveLength(1);
    expect(rows[0].items.map((i) => i.title.id)).toEqual(['m4', 'm1']);
  });
  it('hero prefers on-NAS titles', () => {
    expect(pickHero([T.ashfall, T.vector], 1)[0].id).toBe('m4');
  });
});

describe('parental filtering', () => {
  const kids = { maxCert: 'PG' };
  it('cert levels across movie and TV scales', () => {
    expect(certLevel('G')).toBe(0);
    expect(certLevel('TV-Y7')).toBe(0);
    expect(certLevel('TV-PG')).toBe(1);
    expect(certLevel('PG-13')).toBe(2);
    expect(certLevel('TV-MA')).toBe(3);
    expect(certLevel('R')).toBe(3);
    expect(certLevel(undefined)).toBe(2);
  });
  it('kids (PG) profile hides PG-13, R, TV-MA and unrated', () => {
    const ok = ALL.filter((t) => allowedForProfile(t, kids)).map((t) => t.id).sort();
    expect(ok).toEqual(['m5', 'm7']);
    expect(allowedForProfile({ cert: undefined }, kids)).toBe(false);
    expect(allowedForProfile(T.ashfall, null)).toBe(true);
  });
  it('filterRowsForProfile drops empty rows', () => {
    const rows = filterRowsForProfile([top10Row(ALL), { id: 'r', title: 'R only', layout: 'poster', items: [{ title: T.ashfall }] }, null], { id: 'k', name: 'Kids', avatarSeed: '', isAdmin: false, isKids: true, maxCert: 'PG', hasPin: false });
    expect(rows.map((r) => r.id)).toEqual(['top10']);
    expect(rows[0].items.every((i) => ['G', 'PG'].includes(i.title.cert!))).toBe(true);
  });
});

describe('browse filters', () => {
  it('combines kind, genre, decade, runtime, 4K, where and sort', () => {
    expect(applyFilters(ALL, { kind: 'show' }).map((t) => t.id)).toEqual(['s1', 's2']);
    expect(applyFilters(ALL, { genre: 'scifi', decade: 1990, sort: 'oldest' }).map((t) => t.id)).toEqual(['m4', 'm3']);
    expect(applyFilters(ALL, { maxRuntime: 90, sort: 'az' }).map((t) => t.id)).toEqual(['m7', 'm5']);
    expect(applyFilters(ALL, { is4k: true }).map((t) => t.id)).toEqual(['m1']);
    expect(applyFilters(ALL, { where: 'ondemand', sort: 'newest' }).map((t) => t.id)).toEqual(['m2', 'm3']);
    expect(applyFilters(ALL, { minScore: 9 })).toEqual([]);
  });
});

describe('pickHero scoring', () => {
  const mk = (id: string, o: Partial<import('../../shared/types').TitleSummary>) => ({ ...T.ashfall, id, title: id, collection: undefined, studio: undefined, official: undefined, released: undefined, releaseDate: undefined, ...o }) as import('../../shared/types').TitleSummary;
  it('spreads kinds / collections instead of five of one franchise', () => {
    const t = [
      mk('a1', { popularity: 100, collection: 'A', genres: ['Action'] }),
      mk('a2', { popularity: 99, collection: 'A', genres: ['Action'] }),
      mk('a3', { popularity: 98, collection: 'A', genres: ['Action'] }),
      mk('b', { popularity: 90, kind: 'show', genres: ['Drama'] }),
      mk('c', { popularity: 85, genres: ['Comedy'] }),
    ];
    const ids = pickHero(t, 3).map((x) => x.id);
    expect(ids.filter((i) => i.startsWith('a')).length).toBe(1);
  });
  it('prefers fresh and highly rated over merely popular', () => {
    const now = Date.parse('2026-11-01');
    const t = [mk('old', { popularity: 60, released: '2015-01-01' }), mk('fresh', { popularity: 50, released: '2026-10-20', score: 8 })];
    expect(pickHero(t, 1, now)[0]!.id).toBe('fresh');
  });
  it('never leads with a title that is not out yet (its button would read "Not available"), unless nothing else is left', () => {
    const now = Date.parse('2026-12-07');
    const soon = mk('soon', { popularity: 100, released: '2027-02-16', score: 8, unreleased: { until: '2027-02-16', label: 'Coming Feb 16, 2027' } as never });
    const later = mk('later', { popularity: 99, released: '2026-12-20' });
    const out = mk('out', { popularity: 10, released: '2026-11-20' });
    const old = mk('old', { popularity: 5, released: '2012-01-01' });
    expect(pickHero([soon, later, out, old], 2, now).map((x) => x.id)).toEqual(['out', 'old']);
    expect(pickHero([soon, later, out], 3, now).map((x) => x.id).slice(0, 1)).toEqual(['out']);
    expect(pickHero([soon], 1, now).map((x) => x.id)).toEqual(['soon']);
  });
});

describe('franchise grouping', () => {
  const mk = (id: string, name: string, year: number, extra: Record<string, unknown> = {}) => ({ ...T.meridian, id, title: name, year, kind: 'movie' as const, ...extra });
  const row = (id: string, titles: ReturnType<typeof mk>[]) => ({ id, title: id, layout: 'poster' as const, items: titles.map((t) => ({ title: t })) });
  it('pulls sequels next to each other in release order, at the best-placed member', async () => {
    const { groupFranchises, franchiseKey } = await import('../../shared/rows');
    const r = groupFranchises([row('genre-animation', [mk('a', 'Toy Story 3', 2010), mk('b', 'Shrek', 2001), mk('c', 'Toy Story', 1995), mk('d', 'Coco', 2017), mk('e', 'Toy Story 2', 1999)])])[0]!;
    expect(r.items.map((i) => i.title.title)).toEqual(['Toy Story', 'Toy Story 2', 'Toy Story 3', 'Shrek', 'Coco']);
    expect(franchiseKey(mk('x', 'Up', 2009))).toBeNull(); // too short to group
    expect(franchiseKey(mk('y', 'Anything', 2020, { collection: 'Marvel Collection' }))).toBe('movie:marvel');
  });
  it('leaves ranked and personal rows alone', async () => {
    const { groupFranchises } = await import('../../shared/rows');
    const rows = [row('top10-today', [mk('a', 'Toy Story 3', 2010), mk('b', 'Shrek', 2001), mk('c', 'Toy Story', 1995)])];
    expect(groupFranchises(rows)[0]!.items.map((i) => i.title.id)).toEqual(['a', 'b', 'c']);
  });
});

describe('page planner top-up', () => {
  it('a service-page category thinned by earlier rows is topped up with already-shown titles, never emptied', async () => {
    const { PagePlanner } = await import('../../shared/catalog/merge');
    const mkx = (n: number) => Array.from({ length: n }, (_, i) => ({ key: `k${i}` }));
    const p = new PagePlanner(2, 4, 12, 1);
    p.take(mkx(20), 20, 'a');
    p.take(mkx(20), 20, 'b');
    const third = p.take(mkx(20), 20, 'c')!; // every title is already in two rows
    expect(third.length).toBe(12);
    expect(new PagePlanner(2, 4).take(mkx(20), 20, 'z')!.length).toBe(20);
  });
});

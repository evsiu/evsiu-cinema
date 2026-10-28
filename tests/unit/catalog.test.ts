// Round 4 · the merged catalog engine: provider resolution by name, Netflix TSV parsing (real header formats; titles
// and ranks from Netflix's US/global lists for the week of 2026-10-04 — the hours/views columns in the fixtures are
// filler), title matching, reciprocal-rank fusion properties, diversity and page plans against a fake backend.
import fc from 'fast-check';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { chart, diversify, freshness, fuse, PagePlanner, providerBadge, quality, type Candidate, type SourceList } from '../../shared/catalog/merge';
import { matchTitle, netflixKey, nextNetflixRefresh, normTitle, parseCountriesTsv, parseGlobalTsv, parseMostPopularTsv, parseTsv, splitSeason, TsvFormatError } from '../../shared/catalog/netflix';
import { planHome, planService, type CatalogBackend, type DiscoverQuery } from '../../shared/catalog/plan';
import { CATEGORIES, resolveProviders, SERVICES } from '../../shared/catalog/services';

const fx = (f: string) => readFileSync(new URL(`../fixtures/netflix/${f}`, import.meta.url), 'utf8');
const snapshot = JSON.parse(fx('netflix-top10-2026-10-04.json')) as { us: { films: string[]; tv: [string, string][] }; global: Record<string, string[]>; tsv_formats: Record<string, string[]> };
const NOW = new Date('2026-10-13T12:00:00Z');

describe('provider ids resolved by name (never hardcoded)', () => {
  const movies = [
    { id: 8, name: 'Netflix' },
    { id: 1796, name: 'Netflix Standard with Ads' },
    { id: 1899, name: 'Max' },
    { id: 337, name: 'Disney Plus' },
    { id: 9, name: 'Amazon Prime Video' },
    { id: 2, name: 'Apple TV' },
    { id: 350, name: 'Apple TV Plus' },
    { id: 15, name: 'Hulu' },
    { id: 531, name: 'Paramount Plus' },
    { id: 1770, name: 'Paramount+ with Showtime' },
    { id: 386, name: 'Peacock Premium' },
    { id: 999, name: 'Some Other Service' },
  ];
  it('maps every service, groups variants, prefers "Apple TV Plus" over the store named "Apple TV"', () => {
    const r = resolveProviders([movies, [{ id: 8, name: 'Netflix' }, { id: 387, name: 'Peacock Premium Plus' }]]);
    expect(r).toEqual({ netflix: [8, 1796], max: [1899], disney: [337], prime: [9], appletv: [350], hulu: [15], paramount: [531, 1770], peacock: [386, 387] });
  });
  it('falls back to "Apple TV" only when no Apple TV Plus entry exists; unknown services are left out', () => {
    const r = resolveProviders([[{ id: 2, name: 'Apple TV' }, { id: 15, name: 'Hulu' }]]);
    expect(r).toEqual({ appletv: [2], hulu: [15] });
    expect(resolveProviders([[{ id: 1, name: 'HBO Max' }]])).toEqual({ max: [1] });
  });
  it('ignores malformed entries', () => {
    expect(resolveProviders([[{ id: 'x', name: 'Netflix' } as never, null as never, { id: 8, name: 'Netflix' }]])).toEqual({ netflix: [8] });
  });
});

describe('Netflix Top 10 TSVs (real header formats)', () => {
  it('headers in the fixtures are exactly the published ones', () => {
    expect(fx('all-weeks-countries.tsv').split(/\r?\n/)[0].split('\t')).toEqual(snapshot.tsv_formats['all-weeks-countries.tsv']);
    expect(fx('all-weeks-global.tsv').split('\n')[0].split('\t')).toEqual(snapshot.tsv_formats['all-weeks-global.tsv']);
    expect(fx('most-popular.tsv').split('\n')[0].split('\t')).toEqual(snapshot.tsv_formats['most-popular.tsv']);
  });
  it('countries: latest US week, films and TV in rank order, other countries/weeks ignored, N/A season dropped', () => {
    const w = parseCountriesTsv(fx('all-weeks-countries.tsv'), 'US');
    expect(w.week).toBe('2026-10-04');
    expect(w.films.map((e) => e.title)).toEqual(snapshot.us.films);
    expect(w.tv.map((e) => [e.title, e.season])).toEqual(snapshot.us.tv);
    expect(w.films[0]).toMatchObject({ rank: 1, title: 'UNABOMBER', kind: 'movie', season: undefined });
    expect(w.tv[1]).toMatchObject({ rank: 2, title: 'East of Eden', season: 'Limited Series', kind: 'tv' });
    expect(parseCountriesTsv(fx('all-weeks-countries.tsv'), 'US', '2026-09-27').films.map((e) => e.title)).toEqual(['Older Week Film']);
  });
  it('global: the four English / non-English lists of the latest week', () => {
    const g = parseGlobalTsv(fx('all-weeks-global.tsv'));
    expect(g.week).toBe('2026-10-04');
    expect(g.filmsEn.map((e) => e.title)).toEqual(snapshot.global.films_en);
    expect(g.filmsNonEn.map((e) => e.title)).toEqual(snapshot.global.films_non_en);
    expect(g.tvEn.map((e) => e.title)).toEqual(snapshot.global.tv_en);
    expect(g.tvNonEn.map((e) => e.title)).toEqual(snapshot.global.tv_non_en);
    expect(g.filmsNonEn.every((e) => e.english === false && e.kind === 'movie')).toBe(true);
    expect(g.filmsEn[0].views).toBe(5_000_000);
  });
  it('most-popular: per category', () => {
    const m = parseMostPopularTsv(fx('most-popular.tsv'));
    expect(Object.keys(m)).toEqual(['Films (English)', 'TV (English)']);
    expect(m['TV (English)'][0]).toMatchObject({ kind: 'tv', season: 'Season 1' });
  });
  it('a changed header is an error (keep the last good list), not silent garbage', () => {
    expect(() => parseTsv('country\tweek\n', ['country_iso2'])).toThrow(TsvFormatError);
    expect(() => parseTsv('', ['week'])).toThrow(TsvFormatError);
  });
  it('quoted cells, BOM and CRLF are tolerated', () => {
    const rows = parseTsv('﻿week\tshow_title\r\n2026-10-04\t"A ""quoted"" title"\r\n', ['week', 'show_title']);
    expect(rows).toEqual([{ week: '2026-10-04', show_title: 'A "quoted" title' }]);
  });
  it('weekly refresh: the next Tuesday 18:00 UTC', () => {
    expect(nextNetflixRefresh(new Date('2026-10-13T12:00:00Z')).toISOString()).toBe('2026-10-13T18:00:00.000Z');
    expect(nextNetflixRefresh(new Date('2026-10-13T18:00:00Z')).toISOString()).toBe('2026-10-20T18:00:00.000Z');
    expect(nextNetflixRefresh(new Date('2026-10-15T09:00:00Z')).toISOString()).toBe('2026-10-20T18:00:00.000Z');
  });
});

describe('title → TMDB matching', () => {
  it('normalizes punctuation, curly quotes, articles, & and diacritics', () => {
    expect(normTitle("The Widower: 'Til Death Do Us Part")).toBe(normTitle('Widower Til Death Do Us Part'));
    expect(normTitle('STEEL BALL RUN JoJo’s Bizarre Adventure')).toBe(normTitle("Steel Ball Run JoJo's Bizarre Adventure"));
    expect(normTitle('Schumacher ’94 — The Birth of a Legend')).toBe('schumacher 94 the birth of a legend');
    expect(normTitle('Ms. Rachel')).toBe('ms rachel');
  });
  it('splits seasons folded into global TV titles', () => {
    expect(splitSeason('The Gentlemen (S2)')).toEqual({ title: 'The Gentlemen', season: 'Season 2' });
    expect(splitSeason('East of Eden: Limited Series')).toEqual({ title: 'East of Eden', season: 'Limited Series' });
    expect(netflixKey({ title: 'The Gentlemen (S1)', kind: 'tv' })).toBe(netflixKey({ title: 'The Gentlemen (S2)', kind: 'tv' }));
  });
  it('same media type, exact normalized title, most popular wins; no exact match → undefined', () => {
    const results = [
      { id: 1, kind: 'movie' as const, title: 'The Mummy', date: '1999-05-07', popularity: 40 },
      { id: 2, kind: 'movie' as const, title: 'The Mummy', date: '2017-06-06', popularity: 30 },
      { id: 3, kind: 'tv' as const, title: 'The Mummy', popularity: 90 },
      { id: 4, kind: 'movie' as const, title: 'The Mummy Returns', popularity: 99 },
    ];
    expect(matchTitle({ title: 'The Mummy', kind: 'movie' }, results)?.id).toBe(1);
    expect(matchTitle({ title: 'The Mummy', kind: 'tv' }, results)?.id).toBe(3);
    expect(matchTitle({ title: 'Mummy Island', kind: 'movie' }, results)).toBeUndefined();
    expect(matchTitle({ title: 'Kimetsu', kind: 'movie' }, [{ id: 9, kind: 'movie', title: 'Demon Slayer', originalTitle: 'Kimetsu', popularity: 1 }])?.id).toBe(9);
  });
});

// ---------- fusion properties ----------
const KINDS = ['movie', 'tv'] as const;
const cand = (id: number, extra: Partial<Candidate> = {}): Candidate => ({ key: `movie:${id}`, kind: 'movie', tmdbId: id, title: `T${id}`, hasPoster: true, voteCount: 1000, language: 'en', ...extra });
const arbCand = fc.record({
  id: fc.integer({ min: 1, max: 40 }),
  kind: fc.constantFrom(...KINDS),
  votes: fc.integer({ min: 0, max: 5000 }),
  poster: fc.boolean(),
  lang: fc.constantFrom('en', 'en', 'en', 'ko', 'es', 'ja'),
  coll: fc.option(fc.constantFrom('c1', 'c2', 'c3'), { nil: undefined }),
}).map((r): Candidate => ({ key: `${r.kind}:${r.id}`, kind: r.kind, tmdbId: r.id, title: `T${r.id}`, hasPoster: r.poster, voteCount: r.votes, language: r.lang, collection: r.coll }));
const arbList = (i: number) =>
  fc.record({ items: fc.array(arbCand, { maxLength: 25 }), weight: fc.double({ min: 0.1, max: 3, noNaN: true }), service: fc.option(fc.constantFrom(...SERVICES.map((s) => s.id)), { nil: undefined }) }).map((l): SourceList => ({ source: `s${i}`, ...l }));
const arbLists = fc.integer({ min: 1, max: 5 }).chain((n) => fc.tuple(...Array.from({ length: n }, (_, i) => arbList(i))));

describe('reciprocal-rank fusion (properties)', () => {
  it('dedupes by key: every key at most once', () => {
    fc.assert(fc.property(arbLists, (lists) => {
      const out = fuse(lists, { now: NOW, limit: 1000 });
      expect(new Set(out.map((m) => m.key)).size).toBe(out.length);
    }), { numRuns: 300 });
  });
  it('deterministic: same lists in any order → identical output', () => {
    fc.assert(fc.property(arbLists, fc.integer(), (lists, seed) => {
      const shuffled = [...lists].sort((a, b) => ((a.source.charCodeAt(1) * 7919 + seed) % 13) - ((b.source.charCodeAt(1) * 7919 + seed) % 13));
      expect(fuse(shuffled, { now: NOW, limit: 1000 })).toEqual(fuse(lists, { now: NOW, limit: 1000 }));
    }), { numRuns: 200 });
  });
  it('diversity: never more than 2 titles from one collection in a row; limit respected', () => {
    fc.assert(fc.property(arbLists, fc.integer({ min: 1, max: 30 }), (lists, limit) => {
      const out = fuse(lists, { now: NOW, limit });
      expect(out.length).toBeLessThanOrEqual(limit);
      const n = new Map<string, number>();
      for (const m of out) if (m.collection) n.set(m.collection, (n.get(m.collection) ?? 0) + 1);
      for (const v of n.values()) expect(v).toBeLessThanOrEqual(2);
    }), { numRuns: 300 });
  });
  it('weights are monotone: raising one source’s weight never drops one of its titles below a title it does not list', () => {
    fc.assert(fc.property(arbLists, fc.nat(), fc.double({ min: 1.01, max: 5, noNaN: true }), (lists, pick, factor) => {
      const s = lists[pick % lists.length];
      const before = fuse(lists, { now: NOW, limit: 1000, maxPerCollection: 1000 });
      const after = fuse(lists.map((l) => (l === s ? { ...l, weight: l.weight * factor } : l)), { now: NOW, limit: 1000, maxPerCollection: 1000 });
      const inS = new Set(s.items.map((c) => c.key));
      const pos = (xs: typeof before) => new Map(xs.map((m, i) => [m.key, i]));
      const pb = pos(before);
      const pa = pos(after);
      for (const a of before) for (const b of before) {
        if (!inS.has(a.key) || inS.has(b.key)) continue;
        if (pb.get(a.key)! < pb.get(b.key)!) expect(pa.get(a.key)!).toBeLessThan(pa.get(b.key)!);
      }
    }), { numRuns: 200 });
  });
  it('a title on more lists (same ranks) never scores lower than on fewer', () => {
    fc.assert(fc.property(fc.integer({ min: 1, max: 20 }), fc.integer({ min: 2, max: 5 }), (rank, n) => {
      const filler = (s: string) => Array.from({ length: rank - 1 }, (_, i) => cand(1000 + i, { key: `movie:${s}${i}` }));
      const lists = Array.from({ length: n }, (_, i): SourceList => ({ source: `l${i}`, weight: 1, items: [...filler(`f${i}`), cand(1)] }));
      const many = fuse(lists, { now: NOW, limit: 1000 }).find((m) => m.key === 'movie:1')!.score;
      const one = fuse(lists.slice(0, 1), { now: NOW, limit: 1000 }).find((m) => m.key === 'movie:1')!.score;
      expect(many).toBeGreaterThan(one);
    }));
  });
});

describe('scoring rules', () => {
  const o = { now: NOW };
  it('RRF with k = 60 and the source weights', () => {
    const out = fuse([{ source: 'a', weight: 1.5, items: [cand(1), cand(2)] }, { source: 'b', weight: 1, items: [cand(2)] }], { ...o, freshDays: 0 });
    expect(out.map((m) => m.key)).toEqual(['movie:2', 'movie:1']);
    expect(out[0].score).toBeCloseTo(1.5 / 62 + 1 / 61, 10);
    expect(out[1].score).toBeCloseTo(1.5 / 61, 10);
  });
  it('penalties: low votes, no poster, non-preferred language (reversed for International); adult never shown', () => {
    expect(quality(cand(1, { voteCount: 299 }), o)).toBeCloseTo(0.55);
    expect(quality(cand(1, { kind: 'tv', key: 'tv:1', voteCount: 150 }), o)).toBe(1);
    expect(quality(cand(1, { hasPoster: false }), o)).toBeCloseTo(0.3);
    expect(quality(cand(1, { language: 'ko' }), o)).toBeCloseTo(0.6);
    expect(quality(cand(1, { language: 'ko' }), { ...o, strictLanguage: true })).toBe(0); // English by default: left out, not just demoted
    expect(quality(cand(1, { language: 'ko' }), { ...o, international: true })).toBe(1);
    expect(quality(cand(1, { language: 'en' }), { ...o, international: true })).toBeCloseTo(0.6);
    expect(fuse([{ source: 'a', weight: 1, items: [cand(1, { adult: true }), cand(2)] }], o).map((m) => m.key)).toEqual(['movie:2']);
  });
  it('freshness boost for releases under 120 days old', () => {
    expect(freshness(cand(1, { date: '2026-09-01' }), o)).toBeCloseTo(1.15);
    expect(freshness(cand(1, { date: '2026-01-01' }), o)).toBe(1);
    expect(freshness(cand(1, { date: '2027-01-01' }), o)).toBe(1);
  });
  it('providers and official ranks are carried for badges', () => {
    const out = fuse([
      { source: 'svc:hulu', weight: 1, service: 'hulu', items: [cand(3), cand(1)] },
      { source: 'svc:max', weight: 1, service: 'max', items: [cand(1)] },
      { source: 'nf', weight: 1.5, service: 'netflix', official: true, items: [cand(9), cand(8), cand(3)] },
    ], o);
    const m1 = out.find((m) => m.key === 'movie:1')!;
    expect(m1.providers).toEqual(['max', 'hulu']);
    const label = (id: string) => SERVICES.find((s) => s.id === id)!.label;
    expect(providerBadge(m1, label)).toBe('Popular on HBO Max · Hulu');
    expect(providerBadge(out.find((m) => m.key === 'movie:3')!, label)).toBe('#3 on Netflix');
  });
  it('official charts keep their published order', () => {
    const c = chart('nf', 'netflix', [cand(5, { hasPoster: false, voteCount: 1 }), cand(6), cand(5)]);
    expect(c.map((m) => [m.key, m.official.netflix])).toEqual([['movie:5', 1], ['movie:6', 2]]);
  });
  it('diversify keeps order and caps per collection', () => {
    expect(diversify([{ collection: 'a', n: 1 }, { collection: 'a', n: 2 }, { collection: 'a', n: 3 }, { n: 4 }], 2, 10).map((x) => x.n)).toEqual([1, 2, 4]);
  });
  it('page planner: a title in at most 2 row groups (Top 10 rows count once); earlier rows win; thin rows dropped', () => {
    const p = new PagePlanner(2, 2);
    const xs = [1, 2, 3, 4].map((i) => ({ key: `k${i}` }));
    expect(p.take(xs, 10, 'top10')?.length).toBe(4);
    expect(p.take(xs, 10, 'top10')?.length).toBe(4); // the Netflix chart: same group
    expect(p.take(xs, 10)?.length).toBe(4); // a category
    expect(p.take(xs, 10)).toBeNull(); // a second category would repeat them → nothing left
    expect(p.count('k1')).toBe(2);
    // service rows (round 8): capped like every row, unseen titles first; hidden unless ≥ minFresh titles are new
    expect(p.takeFresh([{ key: 'k1' }, { key: 'n1' }, { key: 'k2' }, { key: 'n2' }], 10)?.map((x) => x.key)).toEqual(['n1', 'n2']);
    expect(p.takeFresh([{ key: 'k3' }, { key: 'n9' }], 10)).toBeNull(); // one fresh title < 2 → no row
  });
});

// ---------- page plans against a fake backend ----------
class FakeBackend implements CatalogBackend {
  calls: DiscoverQuery[] = [];
  async discover(q: DiscoverQuery): Promise<Candidate[]> {
    this.calls.push(q);
    const base = (q.providers?.[0] ?? 0) * 1000 + (q.genres ? Number(q.genres.split('|')[0]) : 0) + (q.page ?? 1) * 100000;
    return Array.from({ length: 20 }, (_, i) => {
      const id = (base + i) % 7919;
      return { key: `${q.kind}:${id}`, kind: q.kind, tmdbId: id, title: `${q.kind} ${id}`, hasPoster: true, voteCount: 500, language: i % 5 === 0 ? 'ko' : 'en', genreIds: q.genres ? q.genres.split('|').map(Number) : [18], date: q.dateGte ?? '2020-01-01' };
    });
  }
  async trending(): Promise<Candidate[]> {
    return Array.from({ length: 20 }, (_, i) => ({ key: `movie:${7000 + i}`, kind: 'movie' as const, tmdbId: 7000 + i, title: `trend ${i}`, hasPoster: true, voteCount: 900, language: 'en', genreIds: [28] }));
  }
  async netflix() {
    const films = snapshot.us.films.map((t, i): Candidate => ({ key: `movie:${8000 + i}`, kind: 'movie', tmdbId: 8000 + i, title: t, hasPoster: true, voteCount: 50, language: 'en', genreIds: [i % 2 ? 35 : 28] }));
    const tv = snapshot.us.tv.map(([t], i): Candidate => ({ key: `tv:${8100 + i}`, kind: 'tv', tmdbId: 8100 + i, title: t, hasPoster: true, voteCount: 50, language: 'en', genreIds: [18] }));
    return { week: '2026-10-04', films, tv, nonEnglish: [] };
  }
}
const PROVIDERS = { netflix: [8], max: [1899], hulu: [15] };

describe('page plans', () => {
  it('Home: row order, Netflix chart as published, each title in ≤ 2 row groups, badges', async () => {
    const b = new FakeBackend();
    const rows = await planHome(b, PROVIDERS, { now: NOW });
    const ids = rows.map((r) => r.id);
    expect(ids.slice(0, 3)).toEqual(['top10-all', 'trending', 'new']); // Netflix's own chart lives on its service page
    const catIds = ids.filter((i) => i.startsWith('cat-'));
    expect(catIds).toEqual(CATEGORIES.map((c) => `cat-${c.id}`).filter((c) => catIds.includes(c))); // in spec order
    expect(ids.indexOf('svc-netflix')).toBeGreaterThan(ids.indexOf(catIds[catIds.length - 1]));
    expect(ids.some((i) => i.startsWith('netflix-top10'))).toBe(false);
    const groups = new Map<string, Set<string>>();
    for (const r of rows) {
      for (const m of r.items) {
        const g = r.layout === 'top10' ? 'top10' : r.id;
        groups.set(m.key, (groups.get(m.key) ?? new Set()).add(g));
      }
    }
    for (const g of groups.values()) expect(g.size).toBeLessThanOrEqual(2);
    expect(rows.find((r) => r.id === 'top10-all')!.items.length).toBe(10);
    // a service row only when it brings ≥ 4 titles not shown yet on the page (round 8 diversity cap)
    const svc = rows.filter((r) => r.id.startsWith('svc-'));
    for (const r of svc) {
      const before = new Set(rows.slice(0, rows.indexOf(r)).flatMap((x) => x.items.map((m) => m.key)));
      expect(r.items.filter((m) => !before.has(m.key)).length).toBeGreaterThanOrEqual(4);
    }
    // every per-service and category query carries the region, popularity sort and a quality floor
    for (const q of b.calls) {
      expect(q).toMatchObject({ region: 'US', sortBy: 'popularity.desc' });
      // …except the "coming soon" window, whose titles are not out yet and have no votes
      if (q.dateGte && q.dateGte > NOW.toISOString().slice(0, 10)) expect(q.dateLte! > q.dateGte).toBe(true);
      else expect(q.voteCountGte).toBeGreaterThan(0);
    }
    expect(b.calls.some((q) => q.dateGte && q.dateGte > NOW.toISOString().slice(0, 10))).toBe(true);
    expect(b.calls.some((q) => q.keywords === '210024')).toBe(true); // anime
    expect(b.calls.some((q) => q.genres === '10764' && q.kind === 'tv')).toBe(true); // reality is TV only
    expect(b.calls.some((q) => q.genres === '10764' && q.kind === 'movie')).toBe(false);
  });
  it('kids: certification ceiling on every query, only kids categories, no trending/Netflix charts', async () => {
    const b = new FakeBackend();
    const rows = await planHome(b, PROVIDERS, { now: NOW, kids: true });
    expect(b.calls.every((q) => q.certLte === (q.kind === 'movie' ? 'PG' : 'TV-PG'))).toBe(true);
    expect(rows.some((r) => r.id.startsWith('netflix-top10'))).toBe(false);
    expect(rows.filter((r) => r.id.startsWith('cat-')).map((r) => r.id).sort()).toEqual(['cat-animation', 'cat-family']);
  });
  it('Movies page: movie queries only', async () => {
    const b = new FakeBackend();
    const rows = await planHome(b, PROVIDERS, { now: NOW, kind: 'movie' });
    expect(b.calls.every((q) => q.kind === 'movie')).toBe(true);
    expect(rows.every((r) => r.items.every((m) => m.kind === 'movie'))).toBe(true);
    expect(rows[0].title).toBe('Top 10 Movies across your services');
  });
  it('service page: only that service’s provider ids', async () => {
    const b = new FakeBackend();
    const rows = await planService(b, PROVIDERS, 'max', { now: NOW });
    expect(rows[0]).toMatchObject({ id: 'max-top10', layout: 'top10' });
    expect(b.calls.every((q) => JSON.stringify(q.providers) === '[1899]')).toBe(true);
    expect(await planService(b, PROVIDERS, 'peacock', { now: NOW })).toEqual([]);
  });
  it('a failing backend list leaves the row out instead of failing the page', async () => {
    const b = new FakeBackend();
    b.trending = async () => {
      throw new Error('down');
    };
    const rows = await planHome(b, PROVIDERS, { now: NOW });
    expect(rows.find((r) => r.id === 'trending')).toBeUndefined();
    expect(rows.length).toBeGreaterThan(5);
  });
});

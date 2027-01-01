// Collections (shared/catalog/collections.ts + collections-plan.ts): the registry, seasonal windows in
// America/Phoenix (timezone edges, the New Year wrap), the daily rotation, page-level dedupe, kids safety, and the
// planner's fail-closed resolution — plus the demo snapshot behind every collection.
import { entityById } from '../../shared/catalog/owners';
import { describe, expect, it } from 'vitest';
import {
  availableCollections, capForPage, COLLECTIONS, sampleDayInWindow, collectionById, GROUPS, hubGroups, inWindow, localDay, parseDateOverride, rotation, seasonalNow, themeNow, validateRegistry,
  type CollectionDef,
} from '../../shared/catalog/collections';
import { kidsCeiling, planCollection, type CollectionBackend } from '../../shared/catalog/collections-plan';
import { BRANDS } from '../../shared/catalog/brands';
import type { Candidate } from '../../shared/catalog/merge';
import type { DiscoverQuery } from '../../shared/catalog/plan';
import { certLevel } from '../../shared/filters';
import { collectionDiscoverParams, pickTitle } from '../../server/src/catalog/collections';
import { COLLECTION_LISTS, unknownReferences } from '../../web/src/data/mock/collections-snapshot';
import { SnapshotBackend } from '../../web/src/data/mock/realtitles';

const utc = (s: string) => new Date(s);

describe('registry', () => {
  it('has ≥ 80 valid collections across every group', () => {
    expect(COLLECTIONS.length).toBeGreaterThanOrEqual(80);
    expect(validateRegistry()).toEqual([]);
    for (const g of GROUPS) expect(COLLECTIONS.some((c) => c.group === g.id), g.id).toBe(true);
  });
  it('covers the requested collections', () => {
    for (const id of ['superhero', 'animated', 'romance', 'rom-com', 'feel-good', 'mind-bending-scifi', 'true-crime', 'true-story', 'oscar-winners', 'critically-acclaimed', 'short-sweet', 'limited-series', 'anime', 'kids-family', 'documentaries', 'stand-up', 'date-night', 'comfort-rewatches', '80s', '90s', '2000s', 'mcu', 'dc', 'star-wars', 'pixar', 'wizarding-world', 'james-bond', 'fast-furious', 'ghibli', 'halloween', 'thanksgiving', 'christmas', 'new-year', 'valentines', 'heist', 'k-drama', 'nordic-noir', 'hidden-gems', 'a24', 'blumhouse', 'epic-3h'])
      expect(collectionById(id), id).toBeDefined();
  });
  it('rejects bad definitions', () => {
    const bad: CollectionDef[] = [
      { id: 'Bad Id', title: 'x', subtitle: 'y', group: 'genres', source: { movie: { genres: '18' } } },
      { id: 'no-source', title: 'x', subtitle: 'y', group: 'genres', source: { movie: {} } },
      { id: 'no-window', title: 'x', subtitle: 'y', group: 'seasonal', source: { movie: { genres: '18' } } },
      { id: 'kids-horror', title: 'x', subtitle: 'y', group: 'genres', kids: true, source: { movie: { genres: '27' } } },
      { id: 'tv-company', title: 'x', subtitle: 'y', group: 'studios', source: { tv: {}, companies: ['A24'] } },
    ];
    const errs = validateRegistry(bad);
    expect(errs.some((e) => e.includes('kebab'))).toBe(true);
    expect(errs.some((e) => e.includes('no source'))).toBe(true);
    expect(errs.some((e) => e.includes('window'))).toBe(true);
    expect(errs.some((e) => e.includes('horror'))).toBe(true);
    expect(errs.some((e) => e.includes('companies'))).toBe(true);
  });
  it('no keyword / company / collection id is hard-coded (names only, resolved at runtime)', () => {
    for (const c of COLLECTIONS) {
      for (const k of c.source.keywords ?? []) expect(k, c.id).not.toMatch(/^\d+$/);
      for (const k of c.source.companies ?? []) expect(k, c.id).not.toMatch(/^\d+$/);
    }
  });
});

describe('seasonal windows (America/Phoenix, UTC−7 all year)', () => {
  const halloween = collectionById('halloween')!.window!;
  const newYear = collectionById('new-year')!.window!;
  const christmas = collectionById('christmas')!.window!;
  it('Phoenix calendar day, not UTC', () => {
    // 2026-10-01 06:59 UTC is still Sep 30 in Phoenix; 07:00 UTC is Oct 1
    expect(localDay(utc('2026-10-01T06:59:00Z'))).toEqual({ y: 2026, m: 9, d: 30 });
    expect(inWindow(halloween, utc('2026-10-01T06:59:00Z'))).toBe(false);
    expect(inWindow(halloween, utc('2026-10-01T07:00:00Z'))).toBe(true);
    // the last day is Halloween itself: Oct 31 23:59 Phoenix = Nov 1 06:59 UTC; Nov 1 is already over
    expect(inWindow(halloween, utc('2026-11-01T06:59:00Z'))).toBe(true);
    expect(inWindow(halloween, utc('2026-11-01T07:00:00Z'))).toBe(false);
    // no DST in Arizona: the same offset in summer
    expect(localDay(utc('2026-07-01T06:30:00Z'))).toEqual({ y: 2026, m: 6, d: 30 });
  });
  it('New Year wraps the year', () => {
    // opens 14 days before New Year's Day (Edison, 14 Dec): 18 December
    expect(inWindow(newYear, utc('2026-12-17T20:00:00Z'))).toBe(false);
    expect(inWindow(newYear, utc('2026-12-18T20:00:00Z'))).toBe(true);
    expect(inWindow(newYear, utc('2026-12-31T23:30:00Z'))).toBe(true);
    expect(inWindow(newYear, utc('2027-01-01T05:00:00Z'))).toBe(true); // Dec 31 22:00 Phoenix
    // a holiday's rows leave with its card, the day after it (Edison, 14 Dec): New Year ends on 1 January, Christmas on the 25th
    expect(inWindow(newYear, utc('2027-01-02T06:59:00Z'))).toBe(true); // still 1 Jan in Phoenix
    expect(inWindow(newYear, utc('2027-01-02T07:00:00Z'))).toBe(false);
    expect(inWindow(christmas, utc('2026-12-26T06:59:00Z'))).toBe(true); // still the 25th in Phoenix
    expect(inWindow(christmas, utc('2026-12-26T07:00:00Z'))).toBe(false);
  });
  it('Feb 29 windows work in leap and common years', () => {
    const bhm = collectionById('black-history')!.window!;
    expect(inWindow(bhm, utc('2028-02-29T20:00:00Z'))).toBe(true);
    expect(inWindow(bhm, utc('2027-03-01T20:00:00Z'))).toBe(false);
  });
  it('?date= is noon in Phoenix; malformed values fall back', () => {
    const d = parseDateOverride('2026-10-20', new Date(0));
    expect(localDay(d)).toEqual({ y: 2026, m: 10, d: 20 });
    expect(parseDateOverride('2026-13-40', new Date(5)).getTime()).toBe(5);
    expect(parseDateOverride('soon', new Date(5)).getTime()).toBe(5);
    expect(parseDateOverride(undefined, new Date(5)).getTime()).toBe(5);
  });
  it('what is in season', () => {
    const oct = parseDateOverride('2026-10-20', new Date());
    expect(seasonalNow(oct).map((c) => c.id)).toEqual(expect.arrayContaining(['halloween', 'halloween-family', 'halloween-supernatural', 'hispanic-heritage'].filter((id) => inWindow(collectionById(id)!.window!, oct))));
    expect(themeNow(oct)).toBe('halloween');
    const dec = parseDateOverride('2026-12-20', new Date());
    expect(themeNow(dec)).toBe('christmas');
    expect(seasonalNow(dec).some((c) => c.id === 'halloween')).toBe(false);
    const jul = parseDateOverride('2026-07-04', new Date());
    expect(themeNow(jul)).toBe('patriotic'); // Fourth of July leads the long summer season
    expect(themeNow(parseDateOverride('2026-08-05', new Date()))).toBe('summer');
    expect(availableCollections(jul).some((c) => c.id === 'christmas')).toBe(false);
  });
});

describe('rotation and the hub', () => {
  const day = parseDateOverride('2026-10-20', new Date());
  it('stable for a day, the same for every profile (and install), different across days, never seasonal, groups interleaved', () => {
    const a = rotation(day, { count: 6, profileId: 'p1' }).map((c) => c.id);
    expect(rotation(day, { count: 6, profileId: 'p1' }).map((c) => c.id)).toEqual(a);
    expect(a).toHaveLength(6);
    expect(new Set(a).size).toBe(6);
    expect(a.some((id) => collectionById(id)!.window)).toBe(false);
    const next = rotation(parseDateOverride('2026-10-21', new Date()), { count: 6, profileId: 'p1' }).map((c) => c.id);
    const other = rotation(day, { count: 6, profileId: 'p2' }).map((c) => c.id);
    expect(next).not.toEqual(a);
    expect(other).toEqual(a);
    expect(rotation(day, { count: 6 }).map((c) => c.id)).toEqual(a);
    expect(new Set(a.map((id) => collectionById(id)!.group)).size).toBeGreaterThanOrEqual(5);
  });
  it('Movies / Shows: ~20 of their kind', () => {
    const m = rotation(day, { count: 20, kind: 'movie' });
    expect(m).toHaveLength(20);
    for (const c of m) expect(c.source.movie, c.id).toBeDefined();
    for (const c of rotation(day, { count: 20, kind: 'tv' })) expect(c.source.tv, c.id).toBeDefined();
  });
  it('kids: only kid-safe collections, everywhere', () => {
    for (const c of rotation(day, { count: 50, kids: true })) expect(c.kids, c.id).toBe(true);
    for (const g of hubGroups(day, { kids: true })) for (const c of g.items) expect(c.kids, c.id).toBe(true);
    expect(seasonalNow(day, { kids: true }).map((c) => c.id).sort()).toEqual(['fall-family', 'halloween-family']);
  });
  it('hub search filters by title / subtitle', () => {
    const r = hubGroups(day, { query: 'heist' }).flatMap((g) => g.items.map((c) => c.id));
    expect(r).toContain('heist');
    expect(hubGroups(day, { query: 'zzzz-nothing' })).toEqual([]);
  });
});

describe('page-level dedupe for lazy rows', () => {
  const it4 = (ids: string[]) => ids.map((id) => ({ title: { id } }));
  it('a title in at most 2 rows; a row below 4 is dropped', () => {
    const uses = new Map<string, number>([['a', 2], ['b', 1]]);
    const r = capForPage(it4(['a', 'b', 'c', 'd', 'e', 'a']), uses, 'col-x')!;
    expect(r.map((x) => x.title.id)).toEqual(['b', 'c', 'd', 'e']);
    expect(uses.get('b')).toBe(2);
    expect(capForPage(it4(['a', 'b', 'c', 'd']), uses, 'col-y')).toBeNull();
  });
});

// ---------- the planner ----------

const cand = (kind: 'movie' | 'tv', id: number, extra: Partial<Candidate> = {}): Candidate => ({ key: `${kind}:${id}`, kind, tmdbId: id, title: `T${id}`, hasPoster: true, voteCount: 5000, language: 'en', date: '2015-05-01', genreIds: [18], ...extra });

class FakeBackend implements CollectionBackend {
  queries: DiscoverQuery[] = [];
  constructor(private o: { keywords?: Record<string, number>; companies?: Record<string, number>; parts?: Candidate[]; network?: number } = {}) {}
  async discover(q: DiscoverQuery) {
    this.queries.push(q);
    const base = (q.company ?? q.network ?? 0) * 100 + (q.page ?? 1) * 1000;
    return Array.from({ length: 20 }, (_, i) => cand(q.kind, base + i, { language: q.language ?? 'en', cert: i % 2 ? 'PG' : 'R' }));
  }
  async trending() {
    return [];
  }
  async netflix() {
    return null;
  }
  async keyword(n: string) {
    return this.o.keywords?.[n] ?? null;
  }
  async company(n: string) {
    return this.o.companies?.[n] ?? null;
  }
  async seed() {
    return this.o.parts ? { parts: this.o.parts } : this.o.network ? { network: this.o.network } : null;
  }
  async titles() {
    return [cand('movie', 1, { cert: 'R' }), cand('movie', 2, { cert: 'PG-13' }), cand('movie', 3), cand('movie', 4), cand('movie', 5)];
  }
}

describe('planCollection', () => {
  const now = parseDateOverride('2026-10-20', new Date());
  it('keywords are resolved by name; an unresolved recipe is hidden (fail closed)', async () => {
    const ok = new FakeBackend({ keywords: { superhero: 9715 } });
    const row = await planCollection(ok, 'superhero', { now });
    expect(row?.id).toBe('col-superhero');
    expect(row!.items.length).toBeGreaterThanOrEqual(4);
    expect(ok.queries.every((q) => q.keywords === '9715')).toBe(true);
    expect(ok.queries.every((q) => q.dateLte === '2026-10-20')).toBe(true); // nothing unreleased
    expect(await planCollection(new FakeBackend(), 'superhero', { now })).toBeNull();
  });
  it('every brand page lists only collections that exist (so the start-up warm-up builds each one)', () => {
    for (const b of BRANDS) for (const id of b.collections) expect(collectionById(id), `${b.id} -> ${id}`).toBeDefined();
  });
  it('houses whose name search fails use verified TMDB company ids (live check 2026-10-31: NEON 90733, not 90333)', () => {
    // studio rows take their companies from the ownership catalog (shared/catalog/owners.ts)
    const co = (id: string) => entityById(collectionById(id)!.source.owner!)?.companies?.[0];
    expect(co('neon')).toBe('#90733|NEON|Neon');
    expect(co('disney-animation')).toBe('#6125');
    expect(BRANDS.find((b) => b.id === 'neon')?.tmdb?.id).toBe(90733);
  });
  it('companies: one list per company (films only); aliases tried in order', async () => {
    const b = new FakeBackend();
    await planCollection(b, 'dc', { now });
    // DC Films 128064, DC Comics 429, DC Entertainment 9993, DC Studios 184898 (owners.ts 'dc'): direct TMDB ids; without TMDB's own discover
    // (Seerr) a studio row is films only, one list per company
    expect(b.queries.map((q) => q.company).sort((x, y) => Number(x) - Number(y))).toEqual([429, 9993, 128064, 184898]);
    expect(b.queries.every((q) => q.kind === 'movie')).toBe(true);
    const p = new FakeBackend({ companies: { 'Pixar Animation Studios': 7 } });
    expect(await planCollection(p, 'pixar', { now })).not.toBeNull();
    // the TMDB id (#3) is used directly; the name alias is still resolved too
    expect(p.queries.map((q) => q.company)).toEqual(expect.arrayContaining([3, 7]));
  });
  it('sagas come from the seed title’s TMDB collection, released parts only, in release order', async () => {
    const parts = [cand('movie', 4, { date: '2005-01-01' }), cand('movie', 1, { date: '1977-05-25' }), cand('movie', 9, { date: '2099-01-01' }), cand('movie', 2, { date: '1980-05-21' }), cand('movie', 3, { date: '1983-05-25' }), cand('movie', 5, { date: undefined })];
    const b = new FakeBackend({ parts });
    const row = await planCollection(b, 'indiana-jones', { now });
    expect(row!.items.map((m) => m.tmdbId)).toEqual([1, 2, 3, 4]);
    expect(b.queries).toHaveLength(0);
  });
  it('languages: one list each and every result must match', async () => {
    const b = new FakeBackend();
    const row = await planCollection(b, 'nordic-noir', { now });
    expect(new Set(b.queries.map((q) => q.language))).toEqual(new Set(['sv', 'da', 'no', 'is', 'fi']));
    for (const m of row!.items) expect(['sv', 'da', 'no', 'is', 'fi']).toContain(m.language);
  });
  it('out of season → null; in season → a row', async () => {
    expect(await planCollection(new FakeBackend({ keywords: { christmas: 1 } }), 'christmas', { now })).toBeNull();
    expect(await planCollection(new FakeBackend({ keywords: { christmas: 1 } }), 'christmas', { now: parseDateOverride('2026-12-10', now) })).not.toBeNull();
  });
  it('kids: non-kids collections are never built; discover carries the ceiling; curated lists need a known cert', async () => {
    expect(await planCollection(new FakeBackend(), 'westerns', { now, kids: true })).toBeNull();
    const b = new FakeBackend();
    await planCollection(b, 'kids-family', { now, kids: true, kidsMaxCert: 'PG' });
    expect(b.queries.length).toBeGreaterThan(0);
    for (const q of b.queries) expect(q.certLte).toBe(q.kind === 'movie' ? 'PG' : 'TV-PG');
    expect(kidsCeiling('movie', 'G')).toBe('G');
    expect(kidsCeiling('tv', 'PG-13')).toBe('TV-14');
  });
  it('fewer than 4 titles → hidden', async () => {
    const b = new FakeBackend({ parts: [cand('movie', 1), cand('movie', 2), cand('movie', 3)] });
    expect(await planCollection(b, 'john-wick', { now })).toBeNull();
  });
});

describe('Seerr params and title matching (BFF)', () => {
  it('maps a collection query onto Seerr’s documented discover params', () => {
    const p = collectionDiscoverParams({ kind: 'movie', sortBy: 'popularity.desc', region: 'US', page: 2, genres: '35', keywords: '1|2', excludeKeywords: '3|4', company: 420, runtimeGte: 60, runtimeLte: 90, voteAverageGte: 7, voteCountGte: 300, voteCountLte: 1500, language: 'ko', dateGte: '1980-01-01', dateLte: '1989-12-31' });
    expect(p).toEqual({ page: 2, sortBy: 'popularity.desc', genre: '35', keywords: '1|2', excludeKeywords: '3,4', studio: 420, withRuntimeGte: 60, withRuntimeLte: 90, voteAverageGte: 7, voteCountGte: 300, voteCountLte: 1500, language: 'ko', primaryReleaseDateGte: '1980-01-01', primaryReleaseDateLte: '1989-12-31' });
    const tv = collectionDiscoverParams({ kind: 'tv', sortBy: 'popularity.desc', region: 'US', network: 49, company: 1 });
    expect(tv.network).toBe(49);
    expect(tv.studio).toBeUndefined();
  });
  it('picks the exact title, same kind, year ±1', () => {
    const rs = [
      { id: 1, mediaType: 'movie' as const, title: 'Star Wars Holiday', releaseDate: '1978-11-17' },
      { id: 2, mediaType: 'movie' as const, title: 'Star Wars', releaseDate: '1977-05-25' },
      { id: 3, mediaType: 'tv' as const, name: 'Star Wars', firstAirDate: '1977-01-01' },
    ];
    expect(pickTitle(rs, 'movie', 'Star Wars', 1977)?.id).toBe(2);
    expect(pickTitle(rs, 'movie', 'Star Wars', 1990)).toBeNull();
  });
});

describe('demo snapshot behind every collection', () => {
  it('every reference names a title; every collection has ≥ 4 real titles', () => {
    expect(unknownReferences()).toEqual([]);
    for (const c of COLLECTIONS) expect(COLLECTION_LISTS[c.id]?.length ?? 0, c.id).toBeGreaterThanOrEqual(4);
  });
  it('every seasonal collection has a day to look at it in any year, the World Cup\'s four years apart included', () => {
    for (let y = 2026; y < 2036; y++) for (const c of COLLECTIONS) if (c.window) expect(sampleDayInWindow(c, y), `${c.id} in ${y}`).toMatch(/^20\d\d-\d\d-\d\d$/);
  });
  it('every collection builds from the snapshot in season (≥ 4 titles), and kids only see certified titles within PG', async () => {
    const snap = new SnapshotBackend('all');
    for (const c of COLLECTIONS) {
      const at = c.window ? parseDateOverride(sampleDayInWindow(c, 2026), new Date()) : parseDateOverride('2026-10-20', new Date());
      const row = await planCollection(snap, c.id, { now: at });
      expect(row?.items.length ?? 0, c.id).toBeGreaterThanOrEqual(4);
      for (const m of row!.items) if (c.source.languages) expect(c.source.languages, `${c.id}: ${m.title}`).toContain(m.language);
      const kids = await planCollection(snap, c.id, { now: at, kids: true, kidsMaxCert: 'PG' });
      if (!c.kids) expect(kids, c.id).toBeNull();
      for (const m of kids?.items ?? []) {
        expect(m.cert, `${c.id}: ${m.title}`).toBeTruthy();
        expect(certLevel(m.cert), `${c.id}: ${m.title} ${m.cert}`).toBeLessThanOrEqual(certLevel('PG'));
      }
    }
  });
  it('the Kids profile still gets a Halloween row and the hub’s kid collections', async () => {
    const snap = new SnapshotBackend('all');
    const at = parseDateOverride('2026-10-20', new Date());
    expect((await planCollection(snap, 'halloween-family', { now: at, kids: true, kidsMaxCert: 'PG' }))?.items.length).toBeGreaterThanOrEqual(4);
  });
});

describe('relevance: a narrow recipe shows only its exact matches (never padded with same-genre titles)', () => {
  const mk = (n: number, genre: number, extra: Partial<Candidate> = {}): Candidate => ({ key: `movie:${n}`, kind: 'movie', title: `T${n}`, date: '2015-01-01', hasPoster: true, popularity: 50, voteAverage: 8, voteCount: 5000, genreIds: [genre], language: 'en', adult: false, data: undefined, ...extra }) as unknown as Candidate;
  it('8 exact matches stay 8; nothing from the wider genre list joins them', async () => {
    const exact = Array.from({ length: 8 }, (_, i) => mk(i + 1, 878));
    const wide = [...Array.from({ length: 40 }, (_, i) => mk(100 + i, 878)), ...Array.from({ length: 10 }, (_, i) => mk(200 + i, 35))];
    const b = {
      discover: async (q: DiscoverQuery) => (q.keywords ? exact : wide),
      trending: async () => [], netflix: async () => null,
      keyword: async () => 1,
    } as unknown as CollectionBackend;
    const def = collectionById('mind-bending-scifi')!;
    const row = await planCollection(b, def, { now: utc('2026-11-01T19:00:00Z'), kind: 'movie', limit: 120, pages: 1 });
    expect(row).not.toBeNull();
    const ids = row!.items.map((i) => (i as { key?: string }).key ?? '');
    expect(ids.sort()).toEqual(exact.map((c) => c.key).sort());
  });
});

describe('seasonal collections never come up thin (every season, not just today)', () => {
  it('a seasonal tile fed by a curated list holds at least 10 titles; one fed by discovery has a vote floor and a window', async () => {
    const { COLLECTIONS } = await import('../../shared/catalog/collections');
    const seasonal = COLLECTIONS.filter((c) => c.group === 'seasonal');
    expect(seasonal.length).toBeGreaterThan(60);
    for (const c of seasonal) {
      const titles = (c.source as { titles?: readonly unknown[] }).titles;
      if (titles) expect(titles.length, `${c.id} curated list`).toBeGreaterThanOrEqual(c.kids ? 8 : 10);
      expect(c.window, `${c.id} window`).toBeTruthy();
    }
  });
});

describe('festival dates are the published ones (not a day off)', () => {
  it('Diwali 2026 is Sunday 8 Nov: the five days run 6-10 Nov and every Diwali collection is open from 30 Oct through Diwali\'s last day, 10 Nov', async () => {
    const { diwali, eventSpans, fromDayNum } = await import('../../shared/catalog/season-calendar');
    const { COLLECTIONS, inWindow } = await import('../../shared/catalog/collections');
    expect(fromDayNum(diwali(2026))).toEqual({ y: 2026, m: 11, d: 8 });
    const [a, b] = eventSpans('diwali', 2026)[0]!;
    expect([fromDayNum(a).d, fromDayNum(b).d]).toEqual([6, 10]);
    const diwaliTiles = COLLECTIONS.filter((c) => c.window && 'event' in c.window && c.window.event === 'diwali');
    expect(diwaliTiles.length).toBeGreaterThanOrEqual(4);
    for (const c of diwaliTiles) {
      for (const day of ['2026-10-31', '2026-11-06', '2026-11-10']) expect(inWindow(c.window!, new Date(`${day}T19:00:00Z`)), `${c.id} on ${day}`).toBe(true);
      expect(inWindow(c.window!, new Date('2026-11-11T19:00:00Z')), `${c.id} on 11 Nov`).toBe(false);
    }
  });
  it('Lunar New Year 2028 is 26 Jan', async () => {
    const { lunarNewYear, fromDayNum } = await import('../../shared/catalog/season-calendar');
    expect(fromDayNum(lunarNewYear(2028))).toEqual({ y: 2028, m: 1, d: 26 });
  });
});

describe('a rule discover cannot express is met by reading deeper, not by a short row', () => {
  // TMDB's Japanese list is mostly anime: Japanese Live Action (no animation) used to keep ~10 of its first 40 titles and stop there
  const mk = (n: number, kind: 'movie' | 'tv', genre: number): Candidate => ({ key: `${kind}:${n}`, kind, title: `T${n}`, date: '2015-01-01', hasPoster: true, popularity: 50, voteAverage: 8, voteCount: 5000, genreIds: [genre], language: 'ja', adult: false, data: undefined }) as unknown as Candidate;
  const page = (kind: 'movie' | 'tv', p: number) => Array.from({ length: 40 }, (_, i) => mk(p * 100 + i, kind, i % 4 === 0 ? 18 : 16)); // a quarter live action
  it('reads further pages until the row is full, and only for such a recipe', async () => {
    const asked: DiscoverQuery[] = [];
    const b = { discover: async (q: DiscoverQuery) => (asked.push(q), (q.page ?? 1) <= 6 ? page(q.kind as 'movie' | 'tv', q.page ?? 1) : []), trending: async () => [], netflix: async () => null } as unknown as CollectionBackend;
    const row = await planCollection(b, 'japanese-live', { now: utc('2026-11-01T19:00:00Z'), limit: 40 });
    expect(row!.items.length).toBe(40);
    expect(row!.items.every((c) => !(c as Candidate).genreIds?.includes(16))).toBe(true);
    expect(Math.max(...asked.map((q) => q.page ?? 1))).toBeGreaterThan(1);
    // a recipe discover expresses fully (Spanish: language upstream) reads only the pages it was given
    asked.length = 0;
    await planCollection(b, 'spanish', { now: utc('2026-11-01T19:00:00Z'), limit: 40 });
    expect(Math.max(...asked.map((q) => q.page ?? 1))).toBe(1);
  });
  it('stops when TMDB has no more pages', async () => {
    const asked: DiscoverQuery[] = [];
    const b = { discover: async (q: DiscoverQuery) => (asked.push(q), (q.page ?? 1) === 1 ? page(q.kind as 'movie' | 'tv', 1) : []), trending: async () => [], netflix: async () => null } as unknown as CollectionBackend;
    const row = await planCollection(b, 'japanese-live', { now: utc('2026-11-01T19:00:00Z'), limit: 40 });
    expect(row!.items.length).toBe(20); // 10 films + 10 series that fit
    expect(asked.filter((q) => (q.page ?? 1) > 2).length).toBe(0); // page 2 came back empty: no page 3
  });
});

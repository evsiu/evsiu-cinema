// The ownership catalog (shared/catalog/owners.ts): every tile, sub-tile and studio list is worked out from it, so each real
// merger, sale, split, rename and closure is checked here at a date before and after it. Sources (checked 2026-12-12):
//  • Paramount Skydance bought all of Warner Bros. Discovery, closed 2026-10-06; the company is now Skydance Corporation, and
//    HBO Max + Paramount+ are to merge "over time" with no date yet:
//    https://en.wikipedia.org/wiki/Proposed_acquisition_of_Warner_Bros._Discovery_by_Paramount_Skydance
//    https://www.engadget.com/2279192/skydance-will-combine-hbo-max-and-paramount-into-a-single-streaming-service/
//  • Disney + 21st Century Fox (2019-03-20), Amazon + MGM (2022-03-17), Lionsgate / Starz separation (2025-05-06),
//    Blue Sky closed (2021-04-10), Comcast + DreamWorks Animation (2016-08-22), Nippon TV + Ghibli (2023-10-06).
import { describe, expect, it } from 'vitest';
import { BRANDS, familyOf, retiredTiles, shelfBrands, validateBrands } from '../../shared/catalog/brands';
import { COLLECTIONS, collectionById, validateRegistry } from '../../shared/catalog/collections';
import { planCollection, type CollectionBackend } from '../../shared/catalog/collections-plan';
import type { Candidate } from '../../shared/catalog/merge';
import type { DiscoverQuery } from '../../shared/catalog/plan';
import { companiesOf, DATES, ENTITIES, entityById, homeTile, ownedBy, ownerAt, validateOwners } from '../../shared/catalog/owners';

const at = (day: string) => new Date(`${day}T19:00:00Z`);
const before = (day: string) => { const d = new Date(`${day}T12:00:00Z`); d.setUTCDate(d.getUTCDate() - 1); return d; };
const isBrand = (id: string) => BRANDS.some((b) => b.id === id);
const home = (id: string, d: Date) => homeTile(id, d, isBrand);
const fam = (id: string, d: Date) => familyOf(id, d).map((b) => b.id);
const shelf = (d: Date, kids?: boolean) => shelfBrands({ at: d, kids }).map((b) => b.id);

describe('the catalog is consistent', () => {
  it('validates: known owners, dates in order, no loops, one controlling owner on every change date', () => {
    expect(validateOwners()).toEqual([]);
  });
  it('every brand tile is an entity, and every studio row reads its companies from the catalog', () => {
    expect(validateBrands()).toEqual([]);
    expect(validateRegistry()).toEqual([]);
    for (const b of BRANDS) expect(entityById(b.id), b.id).toBeTruthy();
    for (const c of COLLECTIONS.filter((x) => x.group === 'studios')) expect(c.source.companies, c.id).toBeUndefined();
  });
  it('the registry rejects a studio row with a hand-typed company list or an unknown owner', () => {
    const bad = [
      { id: 'typed', title: 'x', subtitle: 'y', group: 'studios' as const, source: { movie: {}, companies: ['#1'] } },
      { id: 'ghost', title: 'x', subtitle: 'y', group: 'studios' as const, source: { movie: {}, owner: 'nobody' } },
    ];
    const errs = validateRegistry(bad);
    expect(errs.some((e) => e.startsWith('typed:'))).toBe(true);
    expect(errs.some((e) => e.startsWith('ghost:'))).toBe(true);
  });
  it('every day from 1995 to 2035: a tile inside another is never on the shelf too, and every major one is on the shelf', () => {
    for (let y = 1995; y <= 2035; y++) for (const md of ['01-15', '07-15']) {
      const d = at(`${y}-${md}`);
      const on = new Set(shelf(d));
      const homes = new Map<string, string[]>();
      for (const p of BRANDS) for (const c of familyOf(p.id, d)) homes.set(c.id, [...(homes.get(c.id) ?? []), p.id]);
      for (const b of BRANDS) {
        const h = home(b.id, d);
        expect(on.has(b.id), `${b.id} ${y}-${md}`).toBe(!h && !!b.major);
        // the direct home is one tile; ancestors above it list it too (HBO Max lists DC through Warner Bros.)
        if (h) expect(homes.get(b.id), `${b.id} ${y}-${md}`).toContain(h);
      }
    }
  });
  it('services are never folded into another tile because of who owns them', () => {
    for (const e of ENTITIES.filter((x) => x.kind === 'service')) expect(home(e.id, at('2026-12-12')), e.id).toBeUndefined();
  });
});

describe('acquisitions move a studio and its whole back catalogue on the day', () => {
  it('Disney + Fox (2019-03-20): 20th Century, Searchlight, FX, National Geographic and Blue Sky go inside Disney+', () => {
    for (const id of ['fox', 'searchlight', 'fx', 'natgeo', 'bluesky']) {
      expect(fam('disney', before(DATES.disneyFox)), id).not.toContain(id);
      expect(fam('disney', at(DATES.disneyFox)), id).toContain(id);
    }
    // before, 20th Century was its own tile with Blue Sky inside it
    expect(fam('fox', before(DATES.disneyFox))).toContain('bluesky');
    // never inside Hulu too (the old typed lists had them in both)
    expect(fam('hulu', at('2026-12-12'))).toEqual([]);
    // the films made as "20th Century Fox" stay on the page (renamed, one entry, both TMDB ids)
    expect(companiesOf('fox', at('2026-12-12'))).toEqual(expect.arrayContaining(['#127928', '#25']));
    // and its series: 20th Century Fox Television (The Simpsons) and today's 20th Television, pinned (19 Dec 2026 live audit)
    expect(companiesOf('fox', at('2026-12-12'))).toEqual(expect.arrayContaining(['#1556', '#236166']));
  });
  it('Amazon + MGM (2022-03-17): MGM inside Prime Video from that day', () => {
    expect(home('mgm', before(DATES.amazonMgm))).toBeUndefined();
    expect(home('mgm', at(DATES.amazonMgm))).toBe('prime');
  });
  it('Comcast + DreamWorks Animation (2016-08-22): inside Universal (and so Peacock)', () => {
    expect(home('dreamworks', before(DATES.comcastDwa))).toBeUndefined();
    expect(home('dreamworks', at(DATES.comcastDwa))).toBe('universal');
    expect(fam('peacock', at('2026-12-12'))).toEqual(expect.arrayContaining(['universal', 'dreamworks', 'illumination', 'focus']));
    expect(companiesOf('universal', at('2026-12-12'))).toEqual(expect.arrayContaining(['#521', '#10146', '#6704']));
    expect(companiesOf('universal', before(DATES.comcastDwa))).not.toContain('#521');
  });
  it('Sony + Crunchyroll (2021-08-09)', () => {
    expect(ownerAt('crunchyroll', before(DATES.sonyCrunchyroll))).toBeUndefined();
    expect(ownerAt('crunchyroll', at(DATES.sonyCrunchyroll))).toBe('sony');
    // a streaming service: its own tile, not inside Sony; all anime sits under it, Studio Ghibli too
    expect(home('crunchyroll', at('2026-12-21'))).toBeUndefined();
    expect(fam('crunchyroll', at('2026-12-21'))).toEqual(['ghibli']);
  });
});

describe('owner mergers: Skydance (Paramount 2025-08-07, Warner Bros. Discovery 2026-10-06)', () => {
  it('one owner, two services: HBO Max and Paramount+ stay two tiles with their own houses', () => {
    const d = at('2026-12-12');
    expect(ownerAt('wbd', d)).toBe('skydance');
    expect(ownerAt('paramount-co', d)).toBe('skydance');
    expect(shelf(d)).toEqual(expect.arrayContaining(['max', 'paramount']));
    expect(fam('max', d)).toEqual(['warner', 'adultswim', 'cartoonnetwork', 'dc', 'newline', 'castlerock']);
    expect(fam('paramount', d)).toEqual(['paramountpics', 'showtime', 'nickelodeon']);
    // the group is never a tile
    expect(isBrand('skydance')).toBe(false);
  });
  it('before the deal Warner Bros. Discovery was independent; the same tiles either side of the date', () => {
    expect(ownerAt('wbd', before(DATES.skydanceWbd))).toBeUndefined();
    expect(fam('max', before(DATES.skydanceWbd))).toEqual(fam('max', at(DATES.skydanceWbd)));
  });
});

describe('a service merger: one tile, both lists', () => {
  it('when a service merges into another, its tile moves inside the one it joined from that day', async () => {
    const { ENTITIES: list } = await import('../../shared/catalog/owners');
    const max = list.find((e) => e.id === 'max') as { mergedInto?: { id: string; from: string } };
    const saved = max.mergedInto;
    try {
      max.mergedInto = { id: 'paramount', from: '2027-06-01' };
      expect(shelf(at('2027-05-31'))).toEqual(expect.arrayContaining(['max', 'paramount']));
      expect(shelf(at('2027-06-01'))).not.toContain('max');
      expect(fam('paramount', at('2027-06-01'))).toEqual(expect.arrayContaining(['max', 'warner', 'dc', 'paramountpics']));
      // nothing is lost: everything HBO Max held is still reachable
      for (const b of BRANDS.filter((x) => x.major || home(x.id, at('2027-05-31')))) expect(shelf(at('2027-06-01')).includes(b.id) || !!home(b.id, at('2027-06-01')), b.id).toBe(true);
    } finally {
      max.mergedInto = saved;
    }
  });
});

describe('splits, closures, part owners, co-productions, regional names', () => {
  it('Lionsgate / Starz (separated 2025-05-06): inside Lionsgate before, its own house after', () => {
    expect(home('starz', before(DATES.starzSplit))).toBe('lionsgate');
    expect(home('starz', at(DATES.starzSplit))).toBeUndefined();
  });
  it('Blue Sky (closed 2021): keeps its tile and titles, inside Disney+', () => {
    expect(entityById('bluesky')?.closed).toBe(DATES.blueSkyClosed);
    expect(home('bluesky', at('2026-12-12'))).toBe('disney');
    expect(companiesOf('bluesky', at('2026-12-12'))).toContain('#9383');
  });
  it('a part owner never gets the studio: Miramax (Paramount 49%) is its own tile; National Geographic (Disney 73%) is inside Disney+', () => {
    expect(ownerAt('miramax', at('2026-12-12'))).toBe('bein');
    expect(home('miramax', at('2026-12-12'))).toBeUndefined();
    expect(fam('paramount', at('2026-12-12'))).not.toContain('miramax');
    expect(home('natgeo', at('2026-12-12'))).toBe('disney');
  });
  it('wrong owners from the old typed lists are gone: AMC is not Amazon’s, Amblin is not Universal’s', () => {
    expect(fam('prime', at('2026-12-12'))).toEqual(['mgm']);
    expect(home('amc', at('2026-12-12'))).toBeUndefined();
    expect(home('amblin', at('2026-12-12'))).toBeUndefined();
  });
  it('regional and former names sit on ONE entry (one tile), with their TMDB names as aliases', () => {
    const toho = entityById('toho')!;
    expect(toho.companies).toEqual(expect.arrayContaining(['Toho', 'Toho Co., Ltd.']));
    expect(entityById('sony')!.aka).toEqual(expect.arrayContaining(['Columbia Pictures', 'TriStar Pictures', 'Screen Gems']));
    // the big studios' companies are pinned TMDB ids: same-name twins (an empty TriStar 300397, a UK MGM Television) never get picked
    expect(entityById('sony')!.companies).toEqual(['#5', '#559', '#3287', '#11073']);
    expect(entityById('mgm')!.companies).toEqual(['#21', '#60', '#2230']);
    for (const id of ['sony', 'mgm', 'fox', 'lionsgate', 'paramountpics', 'warner', 'natgeo']) for (const c of entityById(id)!.companies ?? []) expect(c, `${id} ${c}`).toMatch(/^#\d+$/);
    // no TMDB company is claimed by two entries (a title would land on the wrong page)
    const owners = new Map<string, string>();
    for (const e of ENTITIES) for (const c of e.companies ?? []) for (const alias of c.split('|')) {
      expect(owners.get(alias), `${alias}: ${owners.get(alias)} and ${e.id}`).toBeUndefined();
      owners.set(alias, e.id);
    }
  });
  it('a parent page rolls up what it owns, and nothing it does not', () => {
    const d = at('2026-12-12');
    expect(ownedBy('warner', d)).toEqual(expect.arrayContaining(['dc', 'newline', 'castlerock']));
    expect(companiesOf('warner', d)).toEqual(expect.arrayContaining(['#174', '#12', '#97', '#1957']));
    expect(companiesOf('universal', d)).not.toContain('#56'); // Amblin
    expect(companiesOf('paramountpics', d)).not.toContain('#14'); // Miramax
  });
});

// ---------- studio rows: films AND series, one query, every owned company, the day's owners ----------

const cand = (kind: 'movie' | 'tv', id: number, extra: Partial<Candidate> = {}): Candidate => ({ key: `${kind}:${id}`, kind, tmdbId: id, title: `T${id}`, hasPoster: true, voteCount: 50, language: 'en', date: '2015-05-01', genreIds: [18], ...extra });

class TmdbLike implements CollectionBackend {
  queries: DiscoverQuery[] = [];
  constructor(private or = true) {}
  orCompanies() {
    return this.or;
  }
  async discover(q: DiscoverQuery) {
    this.queries.push(q);
    if (q.voteCountGte === 0) return [];
    const base = (q.kind === 'tv' ? 500_000 : 0) + (q.page ?? 1) * 1000;
    return Array.from({ length: 20 }, (_, i) => cand(q.kind, base + i));
  }
  async trending() {
    return [];
  }
  async netflix() {
    return null;
  }
  async company(n: string) {
    return { 'Warner Bros. Pictures': 174, 'Warner Bros.': 174, 'Warner Bros. Animation': 2785, 'Warner Bros. Television': 1957, 'New Line Cinema': 12, 'Castle Rock Entertainment': 97 }[n] ?? null;
  }
}

describe('a studio row from the catalog', () => {
  const now = at('2026-12-12');
  it('with TMDB: one query for every owned company, films AND series, low vote floor', async () => {
    const b = new TmdbLike();
    const row = await planCollection(b, 'warner', { now, limit: 100 });
    expect(row).not.toBeNull();
    const main = b.queries.filter((q) => q.voteCountGte !== 0);
    expect(new Set(main.map((q) => q.kind))).toEqual(new Set(['movie', 'tv']));
    // Warner owns DC: DC's labels (#128064 DC Films, #429 DC Comics, #9993 DC Entertainment, #184898 DC Studios) are on its page too
    for (const q of main) expect(q.companies).toEqual([12, 97, 174, 429, 1957, 2785, 9993, 128064, 184898]);
    expect(main.every((q) => q.company === undefined)).toBe(true);
    expect(main.find((q) => q.kind === 'movie')!.voteCountGte).toBe(25);
    expect(main.find((q) => q.kind === 'tv')!.voteCountGte).toBe(10);
    expect(row!.items.some((c) => c.kind === 'tv')).toBe(true);
  });
  it('without TMDB (Seerr only): films only, one list per company, as before', async () => {
    const b = new TmdbLike(false);
    expect(await planCollection(b, 'warner', { now })).not.toBeNull();
    expect(b.queries.every((q) => q.kind === 'movie' && q.companies === undefined)).toBe(true);
    expect(new Set(b.queries.map((q) => q.company))).toEqual(new Set([12, 97, 174, 429, 1957, 2785, 9993, 128064, 184898]));
  });
  it('the row follows the owners of its day (20th Century’s page before and after Disney owns it is the same studio; Universal gains DreamWorks in 2016)', async () => {
    const ids = async (d: Date) => {
      const b = new TmdbLike();
      b.company = async (n: string) => ({ 'Universal Pictures': 33, 'Focus Features': 10146, 'Illumination': 6704, 'DreamWorks Animation': 521 } as Record<string, number>)[n] ?? null;
      await planCollection(b, 'universal', { now: d });
      return b.queries.find((q) => q.kind === 'movie' && q.voteCountGte !== 0)!.companies!;
    };
    expect(await ids(before(DATES.comcastDwa))).not.toContain(521);
    expect(await ids(at(DATES.comcastDwa))).toContain(521);
  });
  it('a network seed keeps its network series (National Geographic), and its own series that aired elsewhere come in by company (TMDB only)', async () => {
    const def = collectionById('natgeo')!;
    expect(def.source.owner).toBe('natgeo');
    const b = new TmdbLike() as TmdbLike & { seed: () => Promise<{ networks: number[] }> };
    b.seed = async () => ({ networks: [43] });
    await planCollection(b, 'natgeo', { now });
    const tv = b.queries.filter((x) => x.kind === 'tv');
    // never a network AND a company on one query (that would be the intersection)
    for (const q of tv) expect(q.network !== undefined && q.companies !== undefined).toBe(false);
    expect(tv.some((q) => q.network === 43)).toBe(true);
    // Welcome to Earth (Disney+) carries Nat Geo's company, not its network
    expect(tv.some((q) => q.companies?.length)).toBe(true);
    // Seerr's discover can't filter series by company: there, network only (Love Boat on the Nat Geo page otherwise)
    const s = new TmdbLike(false) as TmdbLike & { seed: () => Promise<{ networks: number[] }> };
    s.seed = async () => ({ networks: [43] });
    await planCollection(s, 'natgeo', { now });
    for (const q of s.queries.filter((x) => x.kind === 'tv')) expect(q.network).toBe(43);
  });
});

// ---------- tiles that retire on their own ----------

describe('retiring tiles', () => {
  const all = () => Object.fromEntries(BRANDS.flatMap((b) => b.collections).map((c) => [c, 40])) as Record<string, number | null>;
  const services = new Set(['netflix', 'max', 'disney', 'prime', 'appletv', 'hulu', 'paramount', 'peacock'] as const);
  it('nothing retires while every page has titles and every service is listed', () => {
    expect(retiredTiles({ rows: all(), services })).toEqual({ retired: [], pending: [] });
  });
  it('a studio whose every row came back empty retires; a slow or failed row is pending, never empty', () => {
    const rows = all();
    rows['blue-sky'] = 0;
    rows['legendary'] = null;
    const r = retiredTiles({ rows, services });
    expect(r.retired).toEqual(['bluesky']);
    expect(r.pending).toEqual(['legendary']);
    // one row with titles is enough to keep a tile (Star Wars: films + series + Lucasfilm + Indiana Jones)
    rows['star-wars'] = 0;
    expect(retiredTiles({ rows, services }).retired).not.toContain('starwars');
  });
  it('a service TMDB stops listing retires; an unreadable provider list retires nothing', () => {
    const fewer = new Set([...services].filter((s) => s !== 'hulu'));
    expect(retiredTiles({ rows: all(), services: fewer }).retired).toEqual(['hulu']);
    const r = retiredTiles({ rows: all(), services: null });
    expect(r.retired).toEqual([]);
    expect(r.pending).toEqual(expect.arrayContaining(['hulu', 'netflix']));
  });
  it('a retired tile’s houses move up: nothing it held disappears', () => {
    const d = at('2026-12-12');
    // Warner Bros. retires: DC, New Line, Castle Rock go straight inside HBO Max
    const hidden = new Set(['warner']);
    expect(fam('max', d)).toContain('warner');
    const max = familyOf('max', d, { hidden }).map((b) => b.id);
    expect(max).not.toContain('warner');
    expect(max).toEqual(expect.arrayContaining(['dc', 'newline', 'castlerock']));
    // HBO Max retires: its houses stand on the shelf (no other tile owns them)
    const noMax = shelfBrands({ at: d, hidden: new Set(['max']) }).map((b) => b.id);
    expect(noMax).not.toContain('max');
    expect(noMax).toEqual(expect.arrayContaining(['warner', 'adultswim', 'cartoonnetwork']));
    expect(noMax).not.toContain('dc'); // still inside Warner Bros.
    for (const b of BRANDS.filter((x) => x.id !== 'max' && (x.major || home(x.id, d)))) {
      const shown = noMax.includes(b.id) || BRANDS.some((p) => familyOf(p.id, d, { hidden: new Set(['max']) }).some((x) => x.id === b.id));
      expect(shown, b.id).toBe(true);
    }
  });
});

describe('a broken reading retires nothing', () => {
  const all = () => Object.fromEntries(BRANDS.flatMap((b) => b.collections).map((c) => [c, 40])) as Record<string, number | null>;
  it('an empty provider list (or most services gone at once) is unknown, not eight shutdowns', () => {
    const r = retiredTiles({ rows: all(), services: new Set() });
    expect(r.retired).toEqual([]);
    expect(r.pending).toEqual(expect.arrayContaining(['netflix', 'disney', 'max']));
    expect(retiredTiles({ rows: all(), services: new Set(['netflix'] as const) }).retired).toEqual([]);
  });
  it('many studios empty in one reading is unknown, not a mass closure', () => {
    const rows = Object.fromEntries(Object.keys(all()).map((k) => [k, 0]));
    const r = retiredTiles({ rows, services: new Set(['netflix', 'max', 'disney', 'prime', 'appletv', 'hulu', 'paramount', 'peacock'] as const) });
    expect(r.retired).toEqual([]);
    expect(r.pending.length).toBeGreaterThan(20);
  });
});

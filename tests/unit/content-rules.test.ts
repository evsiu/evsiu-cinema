// What a page shows must follow rules that stay right on their own (22 Dec 2026 audit): names find their own thing, theme pages are built from
// shelves and genres, seasons do not borrow each other's titles, award lists come from Wikidata.
import { describe, expect, it } from 'vitest';
import { Awards, parseAwards } from '../../server/src/catalog/awards';
import savedAwards from '../../server/src/catalog/awards.json';
import { COLLECTIONS, XMAS, collectionById, parseDateOverride, type TitleRef } from '../../shared/catalog/collections';
import { CollectionLookupError, planCollection, type CollectionBackend } from '../../shared/catalog/collections-plan';
import type { Candidate, MediaKind } from '../../shared/catalog/merge';
import { categoryHygiene, planHome, type DiscoverQuery } from '../../shared/catalog/plan';
import { CATEGORIES, resolveProviders } from '../../shared/catalog/services';
import { matchEntity, namesEntity } from '../../shared/search/entities';
import { THEMES, matchThemes } from '../../shared/search/themes';

const cand = (kind: MediaKind, id: number, o: Partial<Candidate> = {}): Candidate => ({ key: `${kind}:${id}`, kind, tmdbId: id, title: `T${id}`, date: '2010-07-01', voteCount: 9000, voteAverage: 8, popularity: 1000 - id, language: 'en', hasPoster: true, genreIds: [28], data: null, ...o }) as Candidate;

/** every keyword and company resolves (its place in the first-asked order is its id); discover answers from `answer` */
class Backend implements CollectionBackend {
  queries: DiscoverQuery[] = [];
  ids = new Map<string, number>();
  constructor(private answer: (q: DiscoverQuery) => Candidate[], private o: { parts?: Candidate[]; titles?: Candidate[]; award?: TitleRef[]; known?: (name: string) => boolean } = {}) {}
  id(name: string): number {
    if (!this.ids.has(name)) this.ids.set(name, this.ids.size + 1);
    return this.ids.get(name)!;
  }
  discover = async (q: DiscoverQuery) => (this.queries.push(q), q.page === 1 ? this.answer(q) : []);
  trending = async () => [];
  netflix = async () => null;
  keyword = async (n: string) => (this.o.known?.(n) === false ? null : this.id(n));
  company = async () => 1;
  orCompanies = () => true;
  seed = async () => (this.o.parts ? { parts: this.o.parts } : null);
  titles = async (list: readonly TitleRef[]) => this.o.titles ?? list.map((t) => cand(t[0] === 'm' ? 'movie' : 'tv', t[3] ?? t[2], { title: t[1], date: `${t[2]}-05-01` }));
  award = async () => this.o.award ?? [];
}
const five = (kind: MediaKind, o: Partial<Candidate> = {}) => [1, 2, 3, 4, 5].map((i) => cand(kind, i, o));

describe('search: a name finds its own thing', () => {
  it('a full brand or service name is that brand, not the words in it', () => {
    for (const [q, id] of [['Apple TV', 'appletv'], ['Prime Video', 'prime'], ['Indiana Jones', 'indiana-jones'], ['Cartoon Network', 'cartoon-network'], ['Focus Features', 'focus'], ['New Line Cinema', 'new-line']] as const) {
      expect(namesEntity(q), q).toBeTruthy();
      expect(JSON.stringify(matchEntity(q)), q).toContain(id);
    }
  });
  it('ordinary words are not a name', () => {
    for (const q of ['crime', 'apple', 'indian movies', 'funny cartoons']) expect(namesEntity(q), q).toBeFalsy();
  });
});

describe('theme pages', () => {
  it('every shelf a theme is built from exists, and a kids theme only uses kid-safe shelves', () => {
    for (const t of THEMES) for (const id of t.collections ?? []) {
      expect(collectionById(id), `${t.id}: ${id}`).toBeTruthy();
      if (t.kids) expect(collectionById(id)!.kids, `${t.id} is offered to kids: ${id}`).toBe(true);
    }
  });
  it('the International page is not a search for the word "international"', () => {
    const t = THEMES.find((x) => x.id === 'foreign-language')!;
    expect(t.aliasWords).toBe(false);
    expect(matchThemes('international').map((x) => x.theme.id)).toContain('foreign-language');
  });
});

describe('award searches', () => {
  it('ask for the winners list; a person called Oscar does not', () => {
    for (const q of ['oscar winners', 'Best Picture winners', 'oscar winning movies', 'academy award winners']) expect(matchThemes(q)[0], q).toMatchObject({ score: 1, theme: { id: 'oscar-winners' } });
    for (const q of ["palme d'or", 'cannes winners']) expect(matchThemes(q)[0], q).toMatchObject({ score: 1, theme: { id: 'cannes-winners' } });
    for (const q of ['oscar isaac', 'oscar wilde', 'oscar', 'academy', 'best', 'winners']) expect(matchThemes(q).map((x) => x.theme.id), q).not.toContain('oscar-winners');
  });
});

describe('collections', () => {
  const at = (d: string) => ({ now: parseDateOverride(d, new Date()) });
  it('every keyword TMDB has counts, not only the first; one it dropped is skipped', async () => {
    const b = new Backend((q) => five(q.kind, { genreIds: [99] }), { known: (n) => n !== 'ecology' });
    await planCollection(b, 'earth-month', at('2027-04-15'));
    const want = COLLECTIONS.find((c) => c.id === 'earth-month')!.source.keywords!.filter((k) => k !== 'ecology').map((k) => b.id(k));
    expect(b.queries[0]!.keywords!.split('|').map(Number).sort((x, y) => x - y)).toEqual(want.sort((x, y) => x - y));
  });
  it('no keyword entry hides aliases behind a "|" (only company names have them)', () => {
    for (const c of COLLECTIONS) for (const k of [...(c.source.keywords ?? []), ...(c.source.excludeKeywords ?? [])]) expect(k, c.id).not.toContain('|');
  });
  it('season shelves leave Christmas out; Christmas shelves and holidays do not', async () => {
    const excluded = async (id: string, day: string) => {
      const b = new Backend((q) => five(q.kind));
      await planCollection(b, id, at(day));
      const got = new Set((b.queries[0]!.excludeKeywords ?? '').split('|'));
      return XMAS.every((k) => got.has(String(b.id(k))));
    };
    expect(await excluded('summer-family', '2027-07-01')).toBe(true);
    expect(await excluded('snow-days', '2027-02-01')).toBe(true);
    expect(await excluded('spring-romcoms', '2027-04-01')).toBe(true);
    expect(await excluded('christmas', '2026-12-10')).toBe(false);
    expect(await excluded('pride', '2027-06-10')).toBe(false);
  });
  it('summer blockbusters opened from May to August, of any year', async () => {
    const dates = ['2010-04-30', '2010-05-01', '1999-06-15', '2008-07-18', '2014-08-01', '2012-08-31', '2015-12-18', undefined];
    const row = await planCollection(new Backend(() => dates.map((date, i) => cand('movie', i + 1, { date }))), 'summer', at('2027-07-01'));
    expect(row!.items.map((m) => m.tmdbId).sort()).toEqual([2, 3, 4, 5, 6]);
  });
  it('a shelf with a film rating asks TMDB for it; a Kids profile keeps the stricter of the two', async () => {
    const asked = async (o: object) => {
      const b = new Backend((q) => five(q.kind, { genreIds: [35, 10751], cert: q.kind === 'movie' ? 'PG' : 'TV-PG' }));
      await planCollection(b, 'cozy', { ...at('2026-12-23'), ...o });
      return Object.fromEntries(b.queries.map((q) => [q.kind, q.certLte]));
    };
    expect(await asked({})).toEqual({ movie: 'PG-13', tv: undefined });
    expect(await asked({ kids: true, kidsMaxCert: 'PG' })).toEqual({ movie: 'PG', tv: 'TV-PG' });
    expect(await asked({ kids: true, kidsMaxCert: 'R' })).toMatchObject({ movie: 'PG-13' });
  });
  it('award lists are every winner in order, whatever their language, and hidden when the list is missing', async () => {
    const award: TitleRef[] = [['m', 'Newest', 2025, 9], ['m', 'Parasite', 2019, 8], ['m', 'Third', 2018, 7], ['m', 'Fourth', 1972, 6]];
    const titles = award.map((t) => cand('movie', t[3]!, { language: t[3] === 8 ? 'ko' : 'en' }));
    expect((await planCollection(new Backend(() => [], { award, titles }), 'oscar-winners', at('2026-12-22')))!.items.map((m) => m.tmdbId)).toEqual([9, 8, 7, 6]);
    expect(await planCollection(new Backend(() => []), 'oscar-winners', at('2026-12-22'))).toBeNull();
  });
  it('a curated list with keywords beside it keeps its order and grows by what TMDB tags', async () => {
    const titles = [cand('movie', 50, { genreIds: [27] }), cand('movie', 40), cand('movie', 30), cand('movie', 20)];
    const row = await planCollection(new Backend((q) => five(q.kind, { genreIds: [10749] }), { titles }), 'valentines', at('2027-02-10'));
    expect(row!.items.slice(0, 4).map((m) => m.tmdbId)).toEqual([50, 40, 30, 20]);
    expect(row!.items.length).toBe(9);
  });
  it('Star Wars: the saga and the space operas beside it, in release order, no documentaries', async () => {
    const parts = [cand('movie', 11, { date: '1977-05-25' }), cand('movie', 12, { date: '1980-05-21' }), cand('movie', 13, { date: '1983-05-25' })];
    const b = new Backend(() => [parts[0]!, cand('movie', 14, { date: '2016-12-14' }), cand('movie', 15, { date: '2004-09-20', genreIds: [99] })], { parts });
    expect((await planCollection(b, 'may-the-fourth', at('2027-05-01')))!.items.map((m) => m.tmdbId)).toEqual([11, 12, 13, 14]);
  });
  it('a tag that cannot be asked is "unknown", never a shorter row', async () => {
    const b = new Backend((q) => five(q.kind));
    b.keyword = async (n) => { if (n === 'wildlife') throw new Error('timeout'); return 1; };
    await expect(planCollection(b, 'earth-month', at('2027-04-15'))).rejects.toBeInstanceOf(CollectionLookupError);
  });
});

describe('award winners (Wikidata)', () => {
  const row = (award: string, tmdb: string, released: string, won?: string) => ({ award: { value: `http://www.wikidata.org/entity/${award}` }, tmdb: { value: tmdb }, itemLabel: { value: `F${tmdb}` }, released: { value: `${released}T00:00:00Z` }, ...(won ? { won: { value: `${won}T00:00:00Z` } } : {}) });
  it('the saved copy holds every Best Picture winner to 2025, newest first, no repeats', () => {
    const films = savedAwards.filter((f) => f.award === 'best-picture');
    expect(films.length).toBeGreaterThanOrEqual(98);
    expect([films[0]!.title, films[1]!.title, films.at(-1)!.title]).toEqual(['One Battle After Another', 'Anora', 'Wings']);
    expect(new Set(films.map((f) => f.tmdb)).size).toBe(films.length);
    expect(savedAwards.filter((f) => f.award === 'palme-dor').length).toBeGreaterThanOrEqual(80);
  });
  it('rows without an id, a date or a known award are left out; the ceremony orders them, a bare year does not', () => {
    const got = parseAwards({ results: { bindings: [row('Q102427', '1', '2019-05-21', '2020-01-01'), row('Q102427', '2', '2022-03-11', '2023-01-01'), row('Q102427', '3', '2022-09-01', '2022-01-01'), row('Q102427', 'x', '2020-01-01'), row('Q999', '4', '2020-01-01'), { ...row('Q102427', '5', '2020-01-01'), released: undefined }] } });
    expect(got.map((f) => f.tmdb)).toEqual([2, 3, 1]);
  });
  it('a new winner joins on the weekly read; a thin or failed answer changes nothing', async () => {
    const answer = (bindings: unknown[]) => (async () => ({ ok: true, json: async () => ({ results: { bindings } }) })) as unknown as typeof fetch;
    const all = savedAwards.map((f) => row(f.award === 'best-picture' ? 'Q102427' : 'Q179808', String(f.tmdb), `${f.year}-05-01`, f.won));
    const grown = new Awards(null, answer([...all, row('Q102427', '777', '2026-10-01', '2027-03-14')]));
    await grown.refresh();
    expect(grown.winners('best-picture')[0]).toEqual(['m', 'F777', 2026, 777]);
    const thin = new Awards(null, answer(all.slice(0, 40)));
    await thin.refresh();
    expect(thin.winners('best-picture').length).toBeGreaterThanOrEqual(98);
  });
});

describe('rows on Home, Movies and Shows', () => {
  const cat = (id: string) => CATEGORIES.find((c) => c.id === id)!;
  it("kids' series stay in Family & Kids, Animation and Anime", () => {
    const bluey = cand('tv', 1, { genreIds: [16, 35, 10751, 10762] });
    for (const id of ['comedy', 'action', 'scifi', 'drama']) expect(categoryHygiene(cat(id))(bluey), id).toBe(false);
    for (const id of ['family', 'animation', 'anime']) expect(categoryHygiene(cat(id))(bluey), id).toBe(true);
    const gumball = cand('tv', 3, { genreIds: [16, 10751, 10765, 35] }); // no Kids genre on TMDB
    expect([categoryHygiene(cat('scifi'))(gumball), categoryHygiene(cat('family'))(gumball)]).toEqual([false, true]);
    expect(categoryHygiene(cat('scifi'))(cand('movie', 4, { genreIds: [16, 10751, 878] })), 'a family film').toBe(true);
    expect(categoryHygiene(cat('comedy'))(cand('tv', 2, { genreIds: [35] }))).toBe(true);
  });
  it('HBO Max is HBO Max, not the channel inside Prime Video (used only where the service itself is not listed)', () => {
    expect(resolveProviders([[{ id: 1899, name: 'HBO Max' }, { id: 1825, name: 'HBO Max Amazon Channel' }]]).max).toEqual([1899]);
    expect(resolveProviders([[{ id: 1825, name: 'HBO Max Amazon Channel' }]]).max).toEqual([1825]);
  });
  it('New This Month asks for a month; International asks for other languages and shows no English', async () => {
    const queries: DiscoverQuery[] = [];
    const now = new Date('2026-12-22T12:00:00Z');
    const rows = await planHome({
      discover: async (q) => (queries.push(q), q.language ? [...five('movie', { language: 'ko', genreIds: [18] }), cand('movie', 90, { language: 'en', genreIds: [18] })] : []),
      trending: async () => [],
      netflix: async () => null,
    }, { netflix: [8] }, { now, kind: 'movie' });
    expect(queries.find((q) => q.dateGte && q.dateLte === '2026-12-22')?.dateGte).toBe('2026-11-21');
    expect(rows.find((r) => r.id === 'cat-international')?.items.map((m) => m.tmdbId).sort()).toEqual([1, 2, 3, 4, 5]);
  });
});

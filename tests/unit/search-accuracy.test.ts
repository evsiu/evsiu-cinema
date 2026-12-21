// Search accuracy (Dec 2026 deep dive): a search names something real or matches real words. "marvel" lists Marvel, never every superhero
// film; "pixar" lists Pixar, never every animated title; "a24" never lists "24 Hours"; "tom hanks" lists his films; a nickname never
// makes a person the top hit. Driven through the real SearchService with fake Jellyfin / Seerr ports.
import { describe, expect, it } from 'vitest';
import type { TitleSummary } from '../../shared/types';
import { SearchIndex, type SearchDoc } from '../../shared/search/engine';
import { matchEntity, allEntities } from '../../shared/search/entities';
import { THEMES, matchThemes } from '../../shared/search/themes';
import { BRANDS } from '../../shared/catalog/brands';
import { COLLECTIONS } from '../../shared/catalog/collections';
import { fold } from '../../shared/search/text';
import { SearchService, isHouseName, type SearchPorts, type SearchSession } from '../../server/src/catalog/search-service';
import type { SeerrMovieResult, SeerrTvResult } from '../../server/src/upstream/seerr';

const ts = (id: string, title: string, o: Partial<TitleSummary> = {}): TitleSummary => ({
  id, kind: 'movie', title, year: 2010, genres: [], overview: '', popularity: 10,
  poster: { kind: 'proc', seed: id, label: title, variant: 'poster' }, backdrop: { kind: 'proc', seed: id, label: title, variant: 'backdrop' }, availability: { state: 'available' } as unknown as TitleSummary['availability'], ...o,
});
const mr = (id: number, title: string, o: Partial<SeerrMovieResult> = {}): SeerrMovieResult => ({ id, mediaType: 'movie', title, overview: '', posterPath: '/p.jpg', voteCount: 500, popularity: 10, ...o }) as SeerrMovieResult;
const page = <T>(results: T[]) => ({ page: 1, totalPages: 1, totalResults: results.length, results });

function service(o: {
  search?: Record<string, unknown[]>;
  keywords?: Record<string, { id: number; name: string }[]>;
  companies?: Record<string, { id: number; name: string }[]>;
  discover?: (p: Record<string, string | number>, kind: 'movie' | 'tv') => unknown[];
  /** a paged TMDB list (page, totalPages, totalResults) instead of one page */
  discoverPaged?: (p: Record<string, string | number>, kind: 'movie' | 'tv') => { page: number; totalPages: number; totalResults: number; results: unknown[] };
  collections?: Record<string, TitleSummary[]>;
  person?: Record<number, TitleSummary[]>;
}) {
  const cs = {
    search: async (q: string) => page(o.search?.[q.toLowerCase()] ?? []),
    searchKeyword: async (q: string) => page(o.keywords?.[q.toLowerCase()] ?? []),
    searchCompany: async (q: string) => page(o.companies?.[q.toLowerCase()] ?? []),
    discoverMovies: async (p: Record<string, string | number>) => o.discoverPaged?.(p, 'movie') ?? page(o.discover?.(p, 'movie') ?? []),
    discoverTv: async (p: Record<string, string | number>) => o.discoverPaged?.(p, 'tv') ?? page(o.discover?.(p, 'tv') ?? []),
  };
  const ports: SearchPorts = {
    jf: { libraryAll: async () => ({ items: [], total: 0, pages: 1, nonCatalog: 0 }) } as unknown as SearchPorts['jf'],
    cs: () => cs as unknown as ReturnType<SearchPorts['cs']>,
    tmdbIndex: async () => ({ has: () => true, get: () => undefined }) as unknown as Awaited<ReturnType<SearchPorts['tmdbIndex']>>,
    mapSeerr: async (rs: (SeerrMovieResult | SeerrTvResult)[]) => rs.map((r) => ts(`tmdb-${r.mediaType}-${r.id}`, ('title' in r && r.title) || ('name' in r && r.name) || '', { kind: r.mediaType === 'tv' ? 'show' : 'movie', popularity: r.popularity })),
    kidsSafe: async (_s, x) => x,
    cacheDir: `/tmp/evsiu-search-accuracy-test-${process.pid}`, // per run: a fixed folder kept an older run's keyword misses
    collectionTitles: async (_s, ids) => ids.flatMap((id) => o.collections?.[id] ?? []),
    personTitles: async (_s, id) => o.person?.[id] ?? [],
  };
  return new SearchService(ports);
}
const sess: SearchSession = { token: 't', userId: 'u', profile: { isKids: false } };
const titles = async (svc: SearchService, q: string) => (await svc.search(sess, { q, pageSize: 120 })).items.map((t) => t.title);

describe('entities: a name means that studio / franchise / service, exactly', () => {
  it('resolves the names people type', () => {
    expect(matchEntity('marvel')?.collections).toEqual(['mcu', 'marvel-studios']);
    expect(matchEntity('Marvel movies')?.id).toBe('marvel');
    expect(matchEntity('MCU')?.id).toBe('marvel');
    expect(matchEntity('dc')?.collections).toEqual(['dc', 'dc-tv']);
    expect(matchEntity('DC Comics')?.id).toBe('dc');
    expect(matchEntity('star wars')?.collections).toEqual(['star-wars', 'star-wars-tv']);
    expect(matchEntity('pixar')?.id).toBe('pixar');
    expect(matchEntity('studio ghibli')?.id).toBe('ghibli');
    expect(matchEntity('a24')?.id).toBe('a24');
    expect(matchEntity('harry potter')?.collections).toEqual(['wizarding-world']);
    expect(matchEntity('the lord of the rings')?.collections).toEqual(['middle-earth']);
    expect(matchEntity('james bond')?.collections).toEqual(['james-bond']);
    expect(matchEntity('hbo')?.service).toBe('max');
    expect(matchEntity('disney')?.service).toBe('disney');
  });
  it('never on a partial word, a longer phrase or an everyday word', () => {
    for (const q of ['marv', 'marvelous', 'marvel heroes cartoon', 'universal', 'focus', 'legendary', 'christmas', 'batman begins']) expect(matchEntity(q), q).toBeUndefined();
  });
  it('every entity points at real collections (or a service) and no two entities claim one name', () => {
    const ids = new Set(COLLECTIONS.map((c) => c.id));
    for (const e of allEntities()) {
      expect(e.service || e.collections.length, e.id).toBeTruthy();
      for (const c of e.collections) expect(ids.has(c), `${e.id} → ${c}`).toBe(true);
    }
  });
});

describe('themes never stand in for a brand, franchise or title', () => {
  const names = new Set([...BRANDS.flatMap((b) => [b.label, b.id]), ...COLLECTIONS.filter((c) => c.group === 'franchises' || c.group === 'studios').map((c) => c.title), 'marvel', 'dc', 'mcu', 'avengers', 'justice league', 'pixar', 'disney', 'ghibli', 'dreamworks', 'anime', 'godzilla', 'scream', 'terminator', 'matrix', 'bond', 'indiana jones'].map((x) => fold(x)));
  it('no theme alias or word is a brand / franchise name', () => {
    for (const t of THEMES) for (const w of [...t.aliases, ...(t.weak ?? []), ...t.strong]) expect(names.has(fold(w)), `${t.id}: ${w}`).toBe(fold(w) === 'anime' && (t.id === 'anime' || t.id === 'animation'));
  });
  it('"avengers" is not revenge, "marvel" not superhero, "pixar" not animation, "anime" is anime only', () => {
    expect(matchThemes('avengers').map((h) => h.theme.id)).not.toContain('revenge');
    expect(matchThemes('marvel')).toEqual([]);
    expect(matchThemes('pixar')).toEqual([]);
    expect(matchThemes('anime').map((h) => h.theme.id)).toEqual(['anime']);
  });
});

describe('engine: a word that only resembles the query matches names, never prose', () => {
  const r = (id: string, title: string) => ts(id, title);
  const d = (id: string, title: string, o: Partial<SearchDoc> = {}): SearchDoc => ({ id, kind: 'movie', title, genres: [], year: 2000, library: false, ref: r(id, title), ...o });
  const idx = new SearchIndex([
    d('a', 'Captain Marvel'), d('b', 'The Marvelous Mrs. Maisel'), d('c', 'Quiet Film', { overview: 'A marvelous story of two friends.' }),
    d('p', 'Percy Jackson', { overview: 'A star athlete goes to war with the gods.' }), d('s', 'Star Wars'), d('o', 'A Documentary', { overview: 'How Star Wars was made.' }),
  ]);
  it('typing "marve" finds the titles, not an overview that says "marvelous"', () => {
    const ids = idx.search('marve').map((h) => h.doc.id);
    expect(ids).toContain('a');
    expect(ids).not.toContain('c');
  });
  it('"star wars" in prose means the phrase', () => {
    const ids = idx.search('star wars').map((h) => h.doc.id);
    expect(ids).toEqual(expect.arrayContaining(['s', 'o']));
    expect(ids).not.toContain('p');
  });
});

describe('SearchService: grounded results', () => {
  it('"marvel" lists the Marvel collections plus titles named Marvel; nothing from DC, TMNT or anime', async () => {
    const svc = service({
      search: { marvel: [mr(1, 'Captain Marvel'), mr(2, 'The Marvelous Mrs. Maisel'), mr(3, 'Justice League'), { id: 4, mediaType: 'tv', name: "Marvel's Agents of S.H.I.E.L.D.", posterPath: '/x', voteCount: 900 }] },
      collections: { mcu: [ts('tmdb-movie-10', 'Iron Man'), ts('tmdb-movie-1', 'Captain Marvel')], 'marvel-studios': [ts('tmdb-movie-11', 'Black Panther')] },
    });
    const got = await titles(svc, 'marvel');
    expect(got).toEqual(expect.arrayContaining(['Iron Man', 'Black Panther', 'Captain Marvel', "Marvel's Agents of S.H.I.E.L.D."]));
    expect(got).not.toContain('Justice League');
    expect(got).not.toContain('The Marvelous Mrs. Maisel');
  });
  it('"a24" never lists what TMDB\'s fuzzy title lookup returned for "24"', async () => {
    const svc = service({ search: { a24: [mr(1, '24 Hours to Live'), mr(2, 'Storage 24'), mr(3, 'Untitled A24 Vampire Film')] }, collections: { a24: [ts('tmdb-movie-20', 'Hereditary'), ts('tmdb-movie-21', 'Midsommar')] } });
    const got = await titles(svc, 'a24');
    expect(got).toEqual(expect.arrayContaining(['Hereditary', 'Midsommar']));
    expect(got).not.toContain('24 Hours to Live');
    expect(got).not.toContain('Storage 24');
  });
  it('"tom hanks" leads with his films (credits), not only documentaries named after him', async () => {
    const svc = service({
      search: { 'tom hanks': [{ id: 31, mediaType: 'person', name: 'Tom Hanks', profilePath: null }, mr(1, 'Tom Hanks: A League of His Own')] },
      person: { 31: [ts('tmdb-movie-13', 'Forrest Gump', { popularity: 90 }), ts('tmdb-movie-862', 'Toy Story', { popularity: 80 })] },
    });
    const pg = await svc.search(sess, { q: 'tom hanks', pageSize: 60 });
    expect(pg.items.slice(0, 2).map((t) => t.title)).toEqual(['Forrest Gump', 'Toy Story']);
    expect(pg.top?.type).toBe('person');
  });
  it('a fuzzy text match with no art and no votes (a stub, a parody upload) and adult entries are dropped', async () => {
    const svc = service({ search: { 'harry potter': [mr(1, "Harry Potter and the Philosopher's Stone"), mr(2, 'Harry Potter und ein Stein', { posterPath: null, voteCount: 0 }), mr(3, 'Harry Potter parody', { adult: true } as Partial<SeerrMovieResult>)] }, collections: {} });
    const got = await titles(svc, 'harry potter');
    expect(got).toContain("Harry Potter and the Philosopher's Stone");
    expect(got).not.toContain('Harry Potter und ein Stein');
    expect(got).not.toContain('Harry Potter parody');
  });
  it('a nickname never makes a person the top hit: "top gun" is the film', async () => {
    const svc = service({ search: { 'top gun': [{ id: 7, mediaType: 'person', name: "Douglas 'Top Gun' Martins", profilePath: null }, mr(744, 'Top Gun', { popularity: 50 }), mr(361743, 'Top Gun: Maverick', { popularity: 80 })] } });
    const pg = await svc.search(sess, { q: 'top gun', pageSize: 60 });
    expect(pg.top?.type).toBe('title');
    expect(pg.top?.type === 'title' && pg.top.title.title).toBe('Top Gun');
  });
});

describe('studio name matching', () => {
  it('a house word around the name is fine, a longer name is not', () => {
    expect(isHouseName('Studio Ghibli', 'ghibli')).toBe(true);
    expect(isHouseName('Pixar Animation Studios', 'pixar')).toBe(true);
    expect(isHouseName('A24', 'a24')).toBe(true);
    expect(isHouseName('Marvel Knights', 'marvel')).toBe(false);
    expect(isHouseName('Batman Fan Films', 'batman')).toBe(false);
    expect(isHouseName('Neon Park', 'neon')).toBe(false);
  });
});

describe('holiday tiles only hold the holiday', () => {
  const th = (id: string) => THEMES.find((t) => t.id === id)!;
  it('Hanukkah is the TMDB "hanukkah" keyword, never every title tagged "jewish" (The Delta Force, Licorice Pizza)', () => {
    expect(th('hanukkah').keywords).toEqual(['hanukkah', 'chanukah']); // one holiday, two TMDB spellings
    expect(th('hanukkah').weak).not.toContain('jewish');
  });
  it('no holiday reads a broad culture or season word as the holiday', () => {
    const broad = ['jewish', 'bollywood', 'hindu', 'mandarin', 'cantonese', 'islam', 'muslim', 'mosque', 'ireland', 'irish', 'spring', 'patriot', 'fireworks', 'mother', 'father', 'dad', 'harvest', 'party'];
    for (const t of THEMES.filter((x) => x.group === 'holidays')) {
      for (const w of [...(t.keywords ?? []), ...(t.weak ?? [])]) expect(broad, `${t.id}: ${w}`).not.toContain(w);
    }
  });
  it('the curated Hanukkah and Ramadan lists hold no title unrelated to the holiday', () => {
    const titles = (id: string) => (COLLECTIONS.find((c) => c.id === id)!.source.titles ?? []).map((r) => r[1]);
    expect(titles('hanukkah')).not.toContain('The Prince of Egypt');
    expect(titles('hanukkah-family')).not.toContain('Hanukkah'); // a 2019 slasher, not a kids' film
    expect(titles('ramadan')).not.toContain('Black Panther');
  });
});

describe('Christmas tiles hold every Christmas film, not a sample', () => {
  const def = (id: string) => COLLECTIONS.find((c) => c.id === id)!;
  it('reads the narrower Christmas tags too (Die Hard is "christmas party", Carry-On "christmas eve"), never the generic "holiday"', () => {
    for (const id of ['christmas', 'christmas-all', 'christmas-family', 'christmas-romance']) {
      const kw = (def(id).source.keywords ?? []).join('|').split('|');
      expect(kw, id).toEqual(expect.arrayContaining(['christmas', 'christmas party', 'christmas eve', 'santa claus']));
      expect(kw, id).not.toContain('holiday');
    }
  });
  it('Every Christmas Movie reaches far down TMDB (a 40-vote floor: ~800 films, not the 165 most voted)', () => {
    expect(def('christmas-all').source.votes?.movie).toBeLessThanOrEqual(50);
    expect(def('christmas-all').group).toBe('seasonal');
  });
});

describe('a holiday search lists every title TMDB tags for it, not the first pages', () => {
  it('search reads the same Christmas tags as the Christmas tiles (no drift between search and the rows)', () => {
    const th = THEMES.find((t) => t.id === 'christmas')!;
    for (const id of ['christmas', 'christmas-all', 'christmas-family', 'christmas-romance']) {
      const kw = (COLLECTIONS.find((c) => c.id === id)!.source.keywords ?? []).join('|').split('|');
      expect(th.keywords, id).toEqual(expect.arrayContaining(kw));
    }
  });
  it('"christmas" pages past 600 titles and says how many TMDB has (1,000 here), with every keyword in the query', async () => {
    const asked = new Set<string>();
    const PER = 20, PAGES = 50; // 1,000 films: the old 30-page cap stopped at 600
    const svc = service({
      keywords: Object.fromEntries(THEMES.find((t) => t.id === 'christmas')!.keywords!.map((n, i) => [n, [{ id: 9000 + i, name: n }]])),
      discoverPaged: (p, kind) => {
        asked.add(String(p.keywords));
        if (kind === 'tv') return { page: 1, totalPages: 0, totalResults: 0, results: [] };
        const pg = Number(p.page ?? 1);
        return { page: pg, totalPages: PAGES, totalResults: PER * PAGES, results: pg > PAGES ? [] : Array.from({ length: PER }, (_, i) => mr(pg * 100 + i, `Xmas film ${pg}-${i}`, { popularity: 1000 - pg })) };
      },
    });
    const first = await svc.search(sess, { q: 'christmas', pageSize: 120 });
    expect(first.sources.upstreamTotal).toBe(1000);
    expect([...asked].some((k) => k.split('|').length === THEMES.find((t) => t.id === 'christmas')!.keywords!.length)).toBe(true);
    // Load more, page after page, the way the app asks: titles 841-960 on page 8, the last 40 on page 9, then the list says it is complete
    let pg = first;
    const seen = new Set(first.items.map((t) => t.id));
    for (let n = 2; n <= 9; n++) {
      pg = await svc.search(sess, { q: 'christmas', pageSize: 120, page: n });
      pg.items.forEach((t) => seen.add(t.id));
      if (n === 8) expect(pg.items.length).toBe(120);
    }
    expect(pg.items.length).toBe(40);
    expect(seen.size).toBe(1000);
    expect(pg.sources.complete).toBe(true);
  });
  it('"christmas" leads with the popular Christmas films, not a little-known special that has the word in its title', async () => {
    const svc = service({
      keywords: { christmas: [{ id: 207317, name: 'christmas' }] },
      search: { christmas: [mr(5, 'Christmas Cookie Challenge', { popularity: 2 })] },
      discover: (_p, kind) => (kind === 'movie' ? [mr(5, 'Christmas Cookie Challenge', { popularity: 2 }), mr(10719, 'Elf', { popularity: 80 }), mr(771, 'Home Alone', { popularity: 90 })] : []),
    });
    expect((await titles(svc, 'christmas')).slice(0, 3)).toEqual(['Home Alone', 'Elf', 'Christmas Cookie Challenge']);
  });
  it('Load more never repeats or skips a title, even when titles read later rank higher', async () => {
    const PER = 20, PAGES = 50;
    const svc = service({
      keywords: Object.fromEntries(THEMES.find((t) => t.id === 'christmas')!.keywords!.map((n, i) => [n, [{ id: 9100 + i, name: n }]])),
      // later TMDB pages carry MORE popular titles here: before the fix each read pushed them in ahead of what page 1 had shown
      discoverPaged: (p, kind) => {
        if (kind === 'tv') return { page: 1, totalPages: 0, totalResults: 0, results: [] };
        const pg = Number(p.page ?? 1);
        return { page: pg, totalPages: PAGES, totalResults: PER * PAGES, results: pg > PAGES ? [] : Array.from({ length: PER }, (_, i) => mr(pg * 100 + i, `Xmas ${pg}-${i}`, { popularity: pg * 10 + i })) };
      },
    });
    const seen: string[] = [];
    for (let n = 1; n <= 17; n++) seen.push(...(await svc.search(sess, { q: 'christmas', pageSize: 60, page: n })).items.map((t) => t.id));
    expect(seen.length).toBe(1000);
    expect(new Set(seen).size).toBe(1000);
  });
});


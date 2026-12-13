// Search spelling (Dec 2026): close-enough typing finds what was meant, like a web search. The cases are the ones that failed on the
// live app (8 Dec): nothing found for "hary potter" / "fronzen" / "teh office", junk on top for "interstelar" / "spiderman" / "batmen".
// A correction must find clearly better titles than the typed words before it replaces them; exact spellings are never touched.
import { describe, expect, it } from 'vitest';
import { Readable } from 'node:stream';
import type { TitleSummary } from '../../shared/types';
import { SpellDict } from '../../shared/search/spell';
import { readExport } from '../../server/src/catalog/spelling';
import { SearchService, type SearchPorts, type SearchSession } from '../../server/src/catalog/search-service';
import type { SeerrMovieResult, SeerrTvResult } from '../../server/src/upstream/seerr';

// popular titles (TMDB popularity) plus the junk uploads that carry the typos people make
const TITLES: [string, number][] = [
  ['Stranger Things', 300], ['Harry Potter and the Philosopher\'s Stone', 150], ['The Godfather', 120], ['Frozen', 100], ['Frozen II', 80],
  ['Breaking Bad', 400], ['The Avengers', 150], ['Avengers: Endgame', 200], ['The Office', 250], ['Interstellar', 140], ['Interstelar', 0.6],
  ['Spider-Man', 90], ['Spider-Man: No Way Home', 200], ['Spider-Man: Into the Spider-Verse', 100], ['Evil Spiderman', 0.5], ['Batman', 60],
  ['The Batman', 150], ['Batmens', 0.4], ['The Lord of the Rings: The Fellowship of the Ring', 120], ['Reigns', 1], ['The Thing', 30],
  ['Percy Jackson and the Olympians', 150], ['Toy Story', 120], ['Frieren: Beyond Journey\'s End', 60], ['Friend', 0.5],
  ['WALL·E', 60], ['X-Men', 40], ['La La Land', 70], ['Casablanca', 25], ['Money Heist (La Casa de Papel)', 120], ['Casa Blanca', 0.8], ['Blanca', 1],
];
const dict = () => {
  const d = new SpellDict();
  for (const [t, p] of TITLES) d.add(t, p);
  return d;
};

describe('SpellDict: the word that was meant, weighted by popularity', () => {
  const d = dict();
  const fix = (q: string) => d.correct(q)?.text.toLowerCase() ?? null;
  it('fixes words no title carries', () => {
    expect(fix('stranger thigns')).toBe('stranger things');
    expect(fix('hary potter')).toBe('harry potter');
    expect(fix('the godfahter')).toBe('the godfather');
    expect(fix('fronzen')).toBe('frozen');
    expect(fix('breking bad')).toBe('breaking bad');
    expect(fix('avngers')).toBe('avengers');
    expect(fix('teh office')).toBe('the office');
    expect(fix('lord of the rigns')).toBe('lord of the rings');
    expect(fix('percy jakson')).toBe('percy jackson');
    expect(fix('batmen')).toBe('batman');
    expect(d.correct('fronzen')?.sure).toBe(true);
  });
  it('a word only junk titles carry gives way to its popular twin (never a sure fix: the typed word exists)', () => {
    expect(fix('interstelar')).toBe('interstellar');
    // a short title typed without its space or mark comes back as written
    expect(fix('spiderman')).toBe('spider-man');
    expect(fix('toystory')).toBe('toy story');
    expect(d.correct('interstelar')?.sure).toBe(false);
  });
  it('a short title typed without its space or mark is found ("walle", "xmen", "lalaland")', () => {
    expect(fix('walle')).toBe('wall·e');
    expect(fix('xmen')).toBe('x-men');
    expect(fix('lalaland')).toBe('la la land');
    expect(fix('wall e')).toBeNull();
    expect(fix('la la land')).toBeNull();
  });
  it('a typed number is a sequel, never a slip ("rocky 4" is not Rocky V, "godfather 2" is not The Godfather)', () => {
    const n = new SpellDict();
    for (const [t, p] of [['Rocky IV', 9.3], ['Rocky V', 7.2], ['The Godfather', 53], ['The Godfather Part II', 30]] as [string, number][]) n.add(t, p);
    expect(n.correct('rocky 4')).toBeNull();
    expect(n.correct('godfather 2')).toBeNull();
  });
  it('one word typed as two ("casa blanca") is joined when the joined word names real titles', () => {
    expect(fix('casa blanca')).toBe('casablanca');
    expect(d.correct('casa blanca')?.sure).toBe(false);
    // never the other way round: "spider man" is not the junk "spiderman"
    expect(fix('spider man')).toBeNull();
  });
  it('leaves real words alone', () => {
    for (const q of ['frozen', 'the thing', 'interstellar', 'breaking bad', 'frieren', 'the office', 'spider-man']) expect(fix(q)).toBeNull();
  });
  it('a swapped three-letter word still fixes when an obscure title carries it ("Teh" titles, 13 Dec live)', () => {
    const n = dict();
    n.add('Pure Pwnage: Teh Movie', 0.9);
    n.add('Tow', 12);
    n.add('Two Weeks Notice', 60);
    expect(n.correct('teh office')?.text.toLowerCase()).toBe('the office');
    // a real word in its own right stays ("tow" is not "two")
    expect(n.correct('tow truck')).toBeNull();
  });
  it('keeps short words and numbers as typed', () => {
    expect(fix('up')).toBeNull();
    expect(fix('1917')).toBeNull();
  });
  it('an empty dictionary proposes nothing', () => {
    expect(new SpellDict().correct('fronzen')).toBeNull();
  });
});

describe('readExport: the most popular names of a TMDB daily list, bounded', () => {
  it('keeps the top names, skips adult entries and broken lines', async () => {
    const lines = [
      ...Array.from({ length: 50 }, (_, i) => JSON.stringify({ adult: false, id: i, original_title: `Film ${i}`, popularity: i, video: false })),
      JSON.stringify({ adult: true, id: 99, original_title: 'Adult', popularity: 1000 }),
      '{broken',
      '',
    ];
    const rows = await readExport(Readable.from(lines), 'original_title', 5);
    expect(rows.map((r) => r[0])).toEqual(['Film 49', 'Film 48', 'Film 47', 'Film 46', 'Film 45']);
  });
});

// ---------- through the real SearchService ----------
const ts = (id: string, title: string, o: Partial<TitleSummary> = {}): TitleSummary => ({
  id, kind: 'movie', title, year: 2010, genres: [], overview: '', popularity: 10,
  poster: { kind: 'proc', seed: id, label: title, variant: 'poster' }, backdrop: { kind: 'proc', seed: id, label: title, variant: 'backdrop' }, availability: { state: 'available' } as unknown as TitleSummary['availability'], ...o,
});
const mr = (id: number, title: string, popularity: number): SeerrMovieResult => ({ id, mediaType: 'movie', title, overview: '', posterPath: '/p.jpg', voteCount: 500, popularity }) as SeerrMovieResult;
const page = <T>(results: T[]) => ({ page: 1, totalPages: 1, totalResults: results.length, results });

// what TMDB's text search answers for each spelling (it matches letters, not meaning)
const SEARCH: Record<string, unknown[]> = {
  interstelar: [mr(1, 'Interstelar', 0.6)],
  interstellar: [mr(2, 'Interstellar', 140)],
  spiderman: [mr(3, 'Evil Spiderman', 0.5)],
  'spider-man': [mr(4, 'Spider-Man: No Way Home', 200), mr(5, 'Spider-Man', 90)],
  'spider man': [mr(4, 'Spider-Man: No Way Home', 200), mr(5, 'Spider-Man', 90)],
  'harry potter': [mr(6, 'Harry Potter and the Philosopher\'s Stone', 150)],
  frozen: [mr(7, 'Frozen', 100), mr(8, 'Frozen II', 80)],
  batmens: [mr(9, 'Batmens', 0.4)],
  batman: [mr(10, 'The Batman', 150), mr(11, 'Batman', 60)],
  'casa blanca': [mr(12, 'Casa Blanca', 0.8)],
  casablanca: [mr(13, 'Casablanca', 25)],
  'karate kid': [mr(30, 'The Karate Kid', 40), mr(31, 'Karate Kid', 25)],
  // TMDB's lookup: nothing for the squashed spelling, the film for its own; alternative titles; sequel numbers written two ways
  walle: [],
  'wall·e': [mr(20, 'WALL·E', 60)],
  'live die repeat': [mr(21, 'Edge of Tomorrow', 16)],
  'frozen 2': [mr(22, 'A Frozen Christmas 2', 1), mr(23, 'Frozen Stupid 2', 0.5), mr(8, 'Frozen II', 80)],
  'e.t.': [mr(24, 'E.T.', 0.3), mr(25, 'E.T. the Extra-Terrestrial', 18)],
  '기생충': [mr(26, 'Parasite', 38)],
  // TMDB does not know Spain's title "Bajo la misma luna", only "La misma luna" (Under the Same Moon)
  'la misma luna': [{ ...mr(29, 'Under the Same Moon', 2.4), originalTitle: 'La misma luna' }],
  // "Dark" the series (and an obscure film) for a word that is also a mood
  // as TMDB answers live: a far more popular title that holds the word first, then the exact ones (one well known, one obscure)
  dark: [mr(32, 'Dark Shadows', 180), mr(27, 'Dark', 50), mr(28, 'Dark', 0.8)],
  heat: [mr(33, 'WWE Heat', 79), mr(34, 'Heat', 22.7), mr(35, 'The Heat', 7.3), mr(37, 'Heat', 0.5)],
  'godfather 2': [mr(240, 'The Godfather', 53), mr(241, 'Il rombo di un pugno - parte III', 0.2), mr(242, 'The Godfather', 0.8), mr(243, 'The Godfather Part II', 30)],
  'la chica del tren': [mr(38, 'The Girl on the Train', 10)],
  'la chica del': [mr(39, 'La chica del teibol', 2)],
  'chica del tren': [mr(39, 'La chica del teibol', 2)],
};

function service(spell = true, extra: Record<string, unknown> = {}, library: unknown[] = []) {
  const asked = new Set<string>();
  const cs = {
    search: async (q: string) => (asked.add(q.toLowerCase()), page(SEARCH[q.toLowerCase()] ?? [])),
    searchKeyword: async () => page([]),
    searchCompany: async () => page([]),
    discoverMovies: async () => page([]),
    discoverTv: async () => page([]),
    ...extra,
  };
  const d = dict();
  const ports: SearchPorts = {
    jf: { libraryAll: async () => ({ items: library, total: library.length, pages: 1, nonCatalog: 0 }) } as unknown as SearchPorts['jf'],
    cs: () => cs as unknown as ReturnType<SearchPorts['cs']>,
    tmdbIndex: async () => ({ has: () => true, get: () => undefined }) as unknown as Awaited<ReturnType<SearchPorts['tmdbIndex']>>,
    mapSeerr: async (rs: (SeerrMovieResult | SeerrTvResult)[]) => rs.map((r) => ts(`tmdb-${r.mediaType}-${r.id}`, ('title' in r && r.title) || '', { popularity: r.popularity, ...((r as { originalTitle?: string }).originalTitle ? { originalTitle: (r as { originalTitle?: string }).originalTitle } : {}) })),
    kidsSafe: async (_s, x) => x,
    cacheDir: '/tmp/evsiu-search-spelling-test',
    ...(spell ? { spelling: { dict: d, ready: async () => undefined, learn: (t?: string, p?: number) => t && d.add(t, p) } } : {}),
  };
  return { svc: new SearchService(ports), asked };
}
const sess: SearchSession = { token: 't', userId: 'u', profile: { isKids: false } };

describe('search with spelling: what was meant comes first', () => {
  it('a typo nothing matches shows the corrected search ("Showing results for")', async () => {
    const { svc } = service();
    const pg = await svc.search(sess, { q: 'hary potter' });
    expect(pg.corrected).toBe('harry potter');
    expect(pg.items[0]?.title).toBe('Harry Potter and the Philosopher\'s Stone');
    expect(pg.query).toBe('hary potter');
  });
  it('popular titles beat a junk title spelt exactly like the typo', async () => {
    const { svc } = service();
    const a = await svc.search(sess, { q: 'interstelar' });
    expect(a.corrected).toBe('interstellar');
    expect(a.items[0]?.title).toBe('Interstellar');
    const b = await svc.search(sess, { q: 'spiderman' });
    expect(b.corrected).toBe('Spider-Man');
    expect(b.items.map((t) => t.title)).toContain('Spider-Man');
    expect(b.items.map((t) => t.title)).not.toContain('Evil Spiderman');
  });
  it('a title typed as two words ("casa blanca") shows the one-word title', async () => {
    const { svc } = service();
    const pg = await svc.search(sess, { q: 'casa blanca' });
    expect(pg.corrected).toBe('casablanca');
    expect(pg.items[0]?.title).toBe('Casablanca');
  });
  it('a short title typed without its mark ("walle") shows that title', async () => {
    const { svc } = service();
    const pg = await svc.search(sess, { q: 'walle' });
    expect(pg.corrected).toBe('WALL·E');
    expect(pg.items[0]?.title).toBe('WALL·E');
  });
  it('an alternative or original-script title TMDB knows finds the film though no word matches', async () => {
    const { svc } = service();
    expect((await svc.search(sess, { q: 'live die repeat' })).items[0]?.title).toBe('Edge of Tomorrow');
    expect((await svc.search(sess, { q: '기생충' })).items[0]?.title).toBe('Parasite');
  });
  it('a sequel number written either way is the same title ("frozen 2" = Frozen II)', async () => {
    const { svc } = service();
    expect((await svc.search(sess, { q: 'frozen 2' })).items[0]?.title).toBe('Frozen II');
  });
  it('an obscure title of exactly the typed name never leads a far better-known one with the same words', async () => {
    const { svc } = service();
    expect((await svc.search(sess, { q: 'e.t.' })).items[0]?.title).toBe('E.T. the Extra-Terrestrial');
  });
  it('a one-word title that is also a mood ("dark") is a title search: Dark the series first, not the dark-mood list', async () => {
    // the mood's own TMDB keyword list answers with popular crime films, as it does live
    const { svc } = service(true, {
      searchKeyword: async (q: string) => page([{ id: 900 + q.length, name: q }]),
      discoverMovies: async () => page([mr(40, 'Wildwood', 90), mr(41, 'Anatomy of a Fall', 70), mr(42, 'Se7en', 60)]),
    });
    expect(await svc.facetSpec(sess, 'dark')).toBeNull();
    const dk = await svc.search(sess, { q: 'dark' });
    expect(dk.items[0]?.title).toBe('Dark');
    expect(dk.items[0]?.popularity).toBe(50);
  });
  it('a sequel number typed as a digit leads with that sequel ("godfather 2" = The Godfather Part II)', async () => {
    const { svc } = service();
    expect((await svc.search(sess, { q: 'godfather 2' })).items[0]?.title).toBe('The Godfather Part II');
  });
  it('a well-known exact title leads a more popular one that only holds the word ("heat": Heat, not WWE Heat)', async () => {
    const { svc } = service();
    expect((await svc.search(sess, { q: 'heat' })).items[0]?.title).toBe('Heat');
  });
  it('nothing that reads like the whole title: the words less an extra first or last word are tried ("bajo la misma luna" found only Coco)', async () => {
    // live, the typed words found only Coco, a library title, by its plot
    const coco = { Id: 'jf9', Name: 'Coco', Type: 'Movie', Tags: [], Overview: 'Miguel, bajo la misma luna de los muertos', ProductionYear: 2017 };
    const { svc } = service(true, {}, [coco]);
    const pg = await svc.search(sess, { q: 'bajo la misma luna' });
    expect(pg.items[0]?.title).toBe('Under the Same Moon');
    expect(pg.corrected).toBe('la misma luna');
  });
  it('a title TMDB found by a translated name keeps the typed words ("la chica del tren" is The Girl on the Train)', async () => {
    const { svc } = service();
    const pg = await svc.search(sess, { q: 'la chica del tren' });
    expect(pg.items[0]?.title).toBe('The Girl on the Train');
    expect(pg.corrected).toBeUndefined();
  });
  it('"In your library" lists only titles that hold the words: "karate kid" is not Inside Out 2 (a kid in its tags)', async () => {
    const lib = (id: string, name: string, tags: string[], overview = '') => ({ Id: id, Name: name, Type: 'Movie', Tags: tags, Overview: overview, ProductionYear: 2024 });
    const { svc } = service(true, {}, [lib('jf1', 'Inside Out 2', ['kid', 'emotions']), lib('jf2', 'Percy Jackson and the Olympians', ['kid', 'greek mythology']), lib('jf3', 'Cobra Kai', ['karate'])]);
    const pg = await svc.search(sess, { q: 'karate kid' });
    const titles = pg.items.map((t) => t.title);
    expect(titles).toContain('The Karate Kid');
    expect(titles).not.toContain('Inside Out 2');
    expect(titles).not.toContain('Percy Jackson and the Olympians');
  });
  it('"Search instead" (exact) answers the words as typed', async () => {
    const { svc } = service();
    const pg = await svc.search(sess, { q: 'interstelar', exact: true });
    expect(pg.corrected).toBeUndefined();
    expect(pg.items[0]?.title).toBe('Interstelar');
  });
  it('a correct spelling is searched once and never corrected', async () => {
    const { svc, asked } = service();
    const pg = await svc.search(sess, { q: 'frozen' });
    expect(pg.corrected).toBeUndefined();
    expect(pg.didYouMean).toBeUndefined();
    expect(pg.items.map((t) => t.title)).toEqual(['Frozen', 'Frozen II']);
    expect([...asked]).toEqual(['frozen']);
  });
  it('without a dictionary search behaves as before', async () => {
    const { svc } = service(false);
    const pg = await svc.search(sess, { q: 'interstelar' });
    expect(pg.corrected).toBeUndefined();
    expect(pg.items[0]?.title).toBe('Interstelar');
  });
});

describe('SpellDict while typing', () => {
  it('a word still being typed is completed to the best-known word or title it begins (a proposal, never sure)', () => {
    const d = dict();
    expect(d.correct('interst')).toEqual({ text: 'interstellar', sure: false });
    expect(d.correct('stranger thi')?.text).toBe('Stranger Things');
    expect(d.correct('breaki')?.text).toBe('breaking');
    // ... but a finished typo is fixed even when some obscure word starts with it
    d.add('Haryana Diaries', 0.3);
    expect(d.correct('hary potter')?.text).toBe('harry potter');
    expect(d.correct('hary')?.text).toBe('harry');
  });
});

describe('SpellDict: one or two letters off', () => {
  const d = dict();
  d.add('Breaking in Badly', 2);
  d.add('Avatar', 400);
  d.add('Waman Avtar', 1);
  d.add('Ram-Avtar', 2);
  d.add('Titanic', 100);
  d.add('Titans', 40);
  d.add('The Dark Knight', 150);
  d.add('Dark Night', 0.7);
  d.add('Forrest Gump', 90);
  d.add('Jurassic Park', 80);
  d.add('Game of Thrones', 300);
  d.add('Margot Robbie', 40);
  d.add('Fight Club', 70);
  const fix = (q: string) => d.correct(q)?.text ?? null;
  it('a whole title a letter or two off, even when every typed word is a real word', () => {
    expect(fix('breakin bad')).toBe('Breaking Bad');
    expect(fix('the dark night')).toBe('The Dark Knight');
    expect(fix('dark night')).toBe('The Dark Knight');
    expect(fix('forest gump')).toBe('Forrest Gump');
    expect(fix('jurassic prk')).toBe('Jurassic Park');
    expect(fix('gam of thrones')).toBe('Game of Thrones');
    expect(fix('game of trones')).toBe('Game of Thrones');
    expect(fix('fight clb')).toBe('Fight Club');
    expect(fix('margot robie')).toBe('Margot Robbie');
  });
  it('a real word one slip from a far better-known one; equal distance prefers keeping every typed letter', () => {
    expect(fix('avtar')).toBe('avatar');
    expect(fix('titanc')).toBe('titanic');
  });
  it('the words of a real title stay as typed', () => {
    for (const q of ['breaking bad', 'the dark knight', 'game of thrones', 'avatar', 'titans', 'fight club']) expect(fix(q)).toBeNull();
  });
  it('dotted and starred titles with a typo ("la confiential" is L.A. Confidential)', () => {
    d.add('L.A. Confidential', 40);
    d.add('S.W.A.T.', 60);
    d.add('Confidential Assignment', 5);
    expect(fix('la confiential')).toBe('L.A. Confidential');
    expect(fix('la confidential')).toBe('L.A. Confidential');
    expect(fix('swat')).toBe('S.W.A.T.');
  });
  it('the start of a title while its last word is typed', () => {
    expect(fix('game of thr')).toBe('Game of Thrones');
  });
});

describe('SpellDict learning', () => {
  it('a word learned after the lookups were built is found', () => {
    const d = dict();
    d.warm();
    expect(d.correct('wednesdya')).toBeNull();
    d.add('Wednesday', 200);
    expect(d.correct('wednesdya')?.text).toBe('wednesday');
    expect(d.correct('wednes')?.text).toBe('wednesday');
  });
});

describe('a title named exactly what was typed leads', () => {
  it('beats an obscure film in the same word\'s TMDB keyword list (its alternative title)', async () => {
    const asked: string[] = [];
    const cs = {
      search: async (q: string) => (asked.push(q), page(q.toLowerCase() === 'severance' ? [{ id: 95396, mediaType: 'tv', name: 'Severance', overview: '', posterPath: '/p.jpg', voteCount: 3000, popularity: 57 }, mr(5072, 'Severance', 3.5)] : [])),
      searchKeyword: async (q: string) => page(q.toLowerCase() === 'severance' ? [{ id: 777, name: 'severance' }] : []),
      searchCompany: async () => page([]),
      discoverMovies: async (p: Record<string, string | number>) => page(p.keywords ? [mr(1149246, 'Nine to Forever', 0.2), mr(5072, 'Severance', 3.5)] : []),
      discoverTv: async () => page([]),
    };
    const ports: SearchPorts = {
      jf: { libraryAll: async () => ({ items: [], total: 0, pages: 1, nonCatalog: 0 }) } as unknown as SearchPorts['jf'],
      cs: () => cs as unknown as ReturnType<SearchPorts['cs']>,
      tmdbIndex: async () => ({ has: () => true, get: () => undefined }) as unknown as Awaited<ReturnType<SearchPorts['tmdbIndex']>>,
      mapSeerr: async (rs: (SeerrMovieResult | SeerrTvResult)[]) => rs.map((r) => ts(`tmdb-${r.mediaType}-${r.id}`, ('title' in r && r.title) || ('name' in r && (r as { name?: string }).name) || '', { kind: r.mediaType === 'tv' ? 'show' : 'movie', popularity: r.popularity })),
      kidsSafe: async (_s, x) => x,
      cacheDir: '/tmp/evsiu-search-spelling-test',
    };
    const pg = await new SearchService(ports).search(sess, { q: 'severance' });
    // and the keyword list's film that holds none of the words (Nine to Forever) is not listed beside a well-known exact title at all
    expect(pg.items.map((t) => t.id)).toEqual(['tmdb-tv-95396', 'tmdb-movie-5072']);
  });
});

describe('a title stays on top while its last word is being typed', () => {
  const tv = (id: number, name: string, popularity: number) => ({ id, mediaType: 'tv', name, overview: '', posterPath: '/p.jpg', voteCount: 500, popularity });
  const run = async (q: string, results: unknown[]) => {
    const cs = {
      search: async () => page(results),
      searchKeyword: async () => page([]),
      searchCompany: async () => page([]),
      discoverMovies: async () => page([]),
      discoverTv: async () => page([]),
    };
    const ports: SearchPorts = {
      jf: { libraryAll: async () => ({ items: [], total: 0, pages: 1, nonCatalog: 0 }) } as unknown as SearchPorts['jf'],
      cs: () => cs as unknown as ReturnType<SearchPorts['cs']>,
      tmdbIndex: async () => ({ has: () => true, get: () => undefined }) as unknown as Awaited<ReturnType<SearchPorts['tmdbIndex']>>,
      mapSeerr: async (rs: (SeerrMovieResult | SeerrTvResult)[]) => rs.map((r) => ts(`tmdb-${r.mediaType}-${r.id}`, ('title' in r && r.title) || ('name' in r && (r as { name?: string }).name) || '', { kind: r.mediaType === 'tv' ? 'show' : 'movie', popularity: r.popularity })),
      kidsSafe: async (_s, x) => x,
      cacheDir: '/tmp/evsiu-search-typing-test',
    };
    return new SearchService(ports).search(sess, { q });
  };
  it('"the offic" and "the off" keep The Office first, with its card', async () => {
    for (const q of ['the off', 'the offi', 'the offic', 'the office']) {
      const pg = await run(q, [tv(1, 'The Off Season', 1.7), tv(2316, 'The Office', 437), mr(9, 'The Office Party', 2)]);
      expect(pg.items[0]?.id, q).toBe('tmdb-tv-2316');
      expect(pg.top?.type === 'title' && pg.top.title.id, q).toBe('tmdb-tv-2316');
    }
  });
  it('never over a far better-known title that holds the words as typed ("star" is not Stargate)', async () => {
    const pg = await run('star', [mr(11, 'Star Wars', 90), mr(2164, 'Stargate', 20)]);
    expect(pg.items[0]?.id).toBe('tmdb-movie-11');
  });
});

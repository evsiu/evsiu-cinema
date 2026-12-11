// What a search MEANS when it is not (only) a title: "kdrama", "korean thrillers", "90s action", "horror comedy", "a24 horror",
// "tom hanks comedies", "bollywood", "jdrama", "telenovelas", "reality shows", "top rated anime". The query is split into facets
// (origin, genres, moods, kind, years, runtime, sort) plus whatever words are left (`residual`). The server turns the facets into ONE
// TMDB discover filter (every facet at once, so "korean thrillers" is Korean AND Thriller, never "anything Korean or anything thrilling"),
// resolves the residual words against TMDB's own data (a person, a studio / network, a keyword, a franchise) and checks every title it
// shows against the facets. Pure; unit-tested in tests/unit/search-intent.test.ts with the edge-case table.
//
// The vocabulary below is TMDB's fixed taxonomy (ISO country / language codes, TMDB genre ids) and the words people use for it; the titles
// themselves always come from TMDB at query time, so the answer stays current without any hardcoded title list.
import { GENRES, MOODS, genreById } from '../genres';
import { editDistance, normalize } from './fuzzy';
import { parseQuery } from './parse';
import type { TitleKind } from '../types';

export interface Origin {
  id: string;
  label: string;
  /** ISO 3166-1 origin countries (TMDB with_origin_country), any of them */
  countries: string[];
  /** ISO 639-1 original languages (TMDB with_original_language), any of them; used when countries can't be asked (Seerr) and to check titles */
  langs: string[];
  /** the language is part of the meaning ("bollywood" is Hindi, "tollywood" Telugu): asked together with the country */
  strictLang?: boolean;
}

export interface Intent {
  raw: string;
  kind?: TitleKind;
  /** a word that names series ("kdrama", "telenovela"): series come first, films stay in */
  preferKind?: TitleKind;
  /** canonical genre ids, every one required */
  genres: string[];
  /** a mood: any one of these genres */
  anyGenres: string[];
  /** TV-only TMDB genres (Reality 10764, Soap 10766, Talk 10767, News 10763): any of them, series only */
  tvGenres: number[];
  /** what never belongs (a K-drama is never a variety, talk or news show, nor a cartoon): canonical genre names or TV genre ids */
  notGenres?: string[];
  notTvGenres?: number[];
  /** among the series, the ones of this genre first ("kdrama": the dramas, then the comedies like Reply 1988) */
  leadGenre?: string;
  /** titles TMDB also tags with this keyword come first ("romcom": the ones tagged "romantic comedy", before Forrest Gump and Shrek 2) */
  leadKeyword?: string;
  /** origins (any one) */
  origins: Origin[];
  yearFrom?: number;
  yearTo?: number;
  minRuntime?: number;
  maxRuntime?: number;
  sort?: 'popular' | 'newest' | 'score';
  /** a person named with "with" / "starring" / "directed by" */
  person?: string;
  personRole?: 'cast' | 'director' | 'any';
  /** the words no facet explained ('' when the whole query was facets) */
  residual: string;
  /** chips for "Showing Korean · Drama · Shows" */
  labels: string[];
  /** facets that make this a facet search on their own (a year alone, "1917", is a title) */
  strong: boolean;
  /** a weaker facet (a kind, a sort, a soft word): a facet search only when the residual words resolve to a person / studio / keyword */
  weak: boolean;
}

const O = (id: string, label: string, names: string[], countries: string[], langs: string[], strictLang = false): { o: Origin; names: string[] } => ({ o: { id, label, countries, langs, ...(strictLang ? { strictLang } : {}) }, names });
const LATAM = ['MX', 'AR', 'CO', 'CL', 'PE', 'VE', 'UY', 'EC', 'BO', 'PY', 'CU', 'DO', 'PR', 'GT', 'CR', 'BR'];
const NORDIC = ['SE', 'DK', 'NO', 'FI', 'IS'];
const ORIGINS = [
  O('kr', 'Korean', ['korean', 'south korean', 'korea', 'south korea', 'hallyu'], ['KR'], ['ko']),
  O('jp', 'Japanese', ['japanese', 'japan'], ['JP'], ['ja']),
  O('cn', 'Chinese', ['chinese', 'china', 'mandarin'], ['CN', 'TW', 'HK'], ['zh', 'cn']),
  O('hk', 'Hong Kong', ['hong kong', 'cantonese', 'hk'], ['HK'], ['cn', 'zh']),
  O('tw', 'Taiwanese', ['taiwanese', 'taiwan'], ['TW'], ['zh']),
  O('th', 'Thai', ['thai', 'thailand'], ['TH'], ['th']),
  O('vn', 'Vietnamese', ['vietnamese', 'vietnam'], ['VN'], ['vi']),
  O('ph', 'Filipino', ['filipino', 'philippine', 'philippines', 'pinoy', 'tagalog'], ['PH'], ['tl']),
  O('id', 'Indonesian', ['indonesian', 'indonesia'], ['ID'], ['id']),
  O('my', 'Malaysian', ['malaysian', 'malaysia'], ['MY'], ['ms']),
  O('in', 'Indian', ['indian', 'india', 'desi'], ['IN'], ['hi', 'ta', 'te', 'ml', 'kn', 'bn', 'mr', 'pa']),
  O('bollywood', 'Bollywood', ['bollywood', 'hindi'], ['IN'], ['hi'], true),
  O('tollywood', 'Telugu', ['tollywood', 'telugu'], ['IN'], ['te'], true),
  O('kollywood', 'Tamil', ['kollywood', 'tamil'], ['IN'], ['ta'], true),
  O('mollywood', 'Malayalam', ['mollywood', 'malayalam'], ['IN'], ['ml'], true),
  O('sandalwood', 'Kannada', ['sandalwood', 'kannada'], ['IN'], ['kn'], true),
  O('pk', 'Pakistani', ['pakistani', 'pakistan', 'urdu'], ['PK'], ['ur']),
  O('tr', 'Turkish', ['turkish', 'turkey', 'turkiye'], ['TR'], ['tr']),
  O('ir', 'Iranian', ['iranian', 'iran', 'persian', 'farsi'], ['IR'], ['fa']),
  O('il', 'Israeli', ['israeli', 'israel', 'hebrew'], ['IL'], ['he']),
  O('ar', 'Arabic', ['arabic', 'arab'], ['EG', 'SA', 'AE', 'LB', 'SY', 'JO', 'MA', 'TN', 'DZ', 'IQ', 'KW', 'QA'], ['ar']),
  O('eg', 'Egyptian', ['egyptian', 'egypt'], ['EG'], ['ar']),
  O('ng', 'Nigerian', ['nigerian', 'nigeria', 'nollywood'], ['NG'], ['en', 'yo', 'ig', 'ha']),
  O('za', 'South African', ['south african', 'south africa'], ['ZA'], ['en', 'af', 'zu', 'xh']),
  O('es', 'Spanish-language', ['spanish', 'spanish language', 'espanol', 'en espanol'], [], ['es']),
  O('spain', 'Spain', ['spain', 'from spain'], ['ES'], ['es']),
  O('mx', 'Mexican', ['mexican', 'mexico'], ['MX'], ['es']),
  O('ar-c', 'Argentine', ['argentine', 'argentinian', 'argentina'], ['AR'], ['es']),
  O('co', 'Colombian', ['colombian', 'colombia'], ['CO'], ['es']),
  O('cl', 'Chilean', ['chilean', 'chile'], ['CL'], ['es']),
  O('latam', 'Latin American', ['latin american', 'latin america', 'latino', 'latina', 'latinx', 'latin'], LATAM, ['es', 'pt']),
  O('br', 'Brazilian', ['brazilian', 'brazil'], ['BR'], ['pt']),
  O('pt', 'Portuguese', ['portuguese', 'portugal'], ['PT'], ['pt']),
  O('fr', 'French', ['french', 'france'], ['FR'], ['fr']),
  O('de', 'German', ['german', 'germany'], ['DE'], ['de']),
  O('it', 'Italian', ['italian', 'italy'], ['IT'], ['it']),
  O('nl', 'Dutch', ['dutch', 'netherlands', 'holland'], ['NL'], ['nl']),
  O('be', 'Belgian', ['belgian', 'belgium'], ['BE'], ['nl', 'fr']),
  O('nordic', 'Nordic', ['nordic', 'scandinavian', 'scandi', 'scandinavia'], NORDIC, ['sv', 'da', 'no', 'nb', 'fi', 'is']),
  O('se', 'Swedish', ['swedish', 'sweden'], ['SE'], ['sv']),
  O('dk', 'Danish', ['danish', 'denmark'], ['DK'], ['da']),
  O('no', 'Norwegian', ['norwegian', 'norway'], ['NO'], ['no', 'nb']),
  O('fi', 'Finnish', ['finnish', 'finland'], ['FI'], ['fi']),
  O('is', 'Icelandic', ['icelandic', 'iceland'], ['IS'], ['is']),
  O('pl', 'Polish', ['polish', 'poland'], ['PL'], ['pl']),
  O('ru', 'Russian', ['russian', 'russia', 'soviet'], ['RU', 'SU'], ['ru']),
  O('ua', 'Ukrainian', ['ukrainian', 'ukraine'], ['UA'], ['uk']),
  O('gr', 'Greek', ['greek', 'greece'], ['GR'], ['el']),
  O('cz', 'Czech', ['czech'], ['CZ'], ['cs']),
  O('hu', 'Hungarian', ['hungarian', 'hungary'], ['HU'], ['hu']),
  O('ro', 'Romanian', ['romanian', 'romania'], ['RO'], ['ro']),
  O('gb', 'British', ['british', 'uk', 'brit', 'brits', 'england', 'english made', 'united kingdom', 'scottish', 'welsh'], ['GB'], ['en']),
  O('ie', 'Irish', ['irish', 'ireland'], ['IE'], ['en', 'ga']),
  O('us', 'American', ['american', 'usa', 'us made', 'hollywood'], ['US'], ['en']),
  O('ca', 'Canadian', ['canadian', 'canada'], ['CA'], ['en', 'fr']),
  O('au', 'Australian', ['australian', 'australia', 'aussie'], ['AU'], ['en']),
  O('nz', 'New Zealand', ['new zealand', 'kiwi'], ['NZ'], ['en', 'mi']),
];
const originById = (id: string): Origin => ORIGINS.find((x) => x.o.id === id)!.o;

/** shorthand that is an origin AND a kind of title ("kdrama" = Korean drama series) */
interface Combo { names: string[]; origin?: string; genres?: string[]; anyGenres?: string[]; tvGenres?: number[]; notGenres?: string[]; notTvGenres?: number[]; leadGenre?: string; kind?: TitleKind; preferKind?: TitleKind; label: string }
/** scripted series of every kind: a K-drama is a Korean series (Reply 1988 is filed as a comedy), never a reality, talk or news show */
const SCRIPTED = ['drama', 'comedy', 'crime', 'mystery', 'action', 'fantasy', 'scifi', 'history', 'war', 'family'];
/** a regional drama: scripted, dramas first, never reality / talk / news (Running Man is filed Comedy + Reality) nor animation */
// every scripted series, best known first: a K-drama is Reply 1988 (a comedy on TMDB) as much as Itaewon Class
const SERIES_DRAMA = { anyGenres: SCRIPTED, notGenres: ['animation'], notTvGenres: [10764, 10767, 10763], leadGenre: 'drama', preferKind: 'show' as TitleKind };
/** a romantic comedy is neither a cartoon nor an action, fantasy, sci-fi, war, crime, horror, thriller or family film (Shrek 2, The Mask) */
const ROMCOM_NOT = ['animation', 'fantasy', 'scifi', 'war', 'action', 'thriller', 'crime', 'horror', 'family'];
const DRAMA = (prefix: string[], origin: string, label: string): Combo => ({
  names: prefix.flatMap((p) => [`${p}drama`, `${p}dramas`, `${p} drama`, `${p} dramas`]), origin, ...SERIES_DRAMA, label,
});
const COMBOS: Combo[] = [
  DRAMA(['k', 'korean'], 'kr', 'K-drama'),
  DRAMA(['j', 'japanese'], 'jp', 'J-drama'),
  DRAMA(['c', 'chinese'], 'cn', 'C-drama'),
  DRAMA(['tw', 'taiwanese'], 'tw', 'Taiwanese drama'),
  DRAMA(['hk'], 'hk', 'Hong Kong drama'),
  DRAMA(['thai', 't'], 'th', 'Thai drama'),
  DRAMA(['turkish'], 'tr', 'Turkish drama'),
  DRAMA(['pinoy', 'filipino'], 'ph', 'Filipino drama'),
  DRAMA(['indian'], 'in', 'Indian drama'),
  { names: ['lakorn', 'lakorns'], origin: 'th', ...SERIES_DRAMA, label: 'Thai drama' },
  { names: ['dizi', 'dizis'], origin: 'tr', ...SERIES_DRAMA, label: 'Turkish drama' },
  { names: ['kmovie', 'kmovies', 'k movie', 'k movies', 'k film', 'k films'], origin: 'kr', kind: 'movie', label: 'Korean' },
  { names: ['kshow', 'kshows', 'k show', 'k shows', 'k variety', 'korean variety', 'korean variety shows'], origin: 'kr', kind: 'show', tvGenres: [10764], label: 'Korean variety' },
  { names: ['jmovie', 'jmovies', 'j movie', 'j movies'], origin: 'jp', kind: 'movie', label: 'Japanese' },
  { names: ['donghua'], origin: 'cn', genres: ['animation'], label: 'Chinese animation' },
  { names: ['telenovela', 'telenovelas', 'novela', 'novelas'], origin: 'latam', anyGenres: ['drama'], tvGenres: [10766], kind: 'show', label: 'Telenovelas' },
  { names: ['spaghetti western', 'spaghetti westerns'], origin: 'it', genres: ['western'], kind: 'movie', label: 'Spaghetti westerns' },
  { names: ['nordic noir', 'scandi noir', 'scandinavian noir'], origin: 'nordic', genres: ['crime'], label: 'Nordic noir' },
  { names: ['britcom', 'britcoms', 'british sitcom', 'british sitcoms'], origin: 'gb', genres: ['comedy'], kind: 'show', label: 'British comedy' },
  { names: ['wuxia'], origin: 'cn', genres: ['action'], label: 'Wuxia' },
];

/** genres and TV-only genres under the names people type (beyond GENRES' own synonyms) */
interface GenreWord { names: string[]; genres?: string[]; anyGenres?: string[]; tvGenres?: number[]; notGenres?: string[]; kind?: TitleKind; preferKind?: TitleKind; label?: string; leadKeyword?: string }
const GENRE_WORDS: GenreWord[] = [
  { names: ['romcom', 'romcoms', 'rom com', 'rom coms', 'romantic comedy', 'romantic comedies'], genres: ['romance', 'comedy'], notGenres: ROMCOM_NOT, preferKind: 'movie' },
  { names: ['dramedy', 'dramedies'], genres: ['drama', 'comedy'] },
  // a musical is a story told in song (La La Land is Comedy / Drama / Romance on TMDB), not a film about music (Whiplash): TMDB's own tag leads
  { names: ['musical', 'musicals', 'musical movies', 'musical films'], anyGenres: ['music', 'comedy', 'drama', 'romance', 'family', 'animation', 'fantasy'], leadKeyword: 'musical', label: 'Musicals' },
  { names: ['sitcom', 'sitcoms'], genres: ['comedy'], kind: 'show' },
  { names: ['reality', 'reality tv', 'reality show', 'reality shows', 'reality series'], tvGenres: [10764], kind: 'show', label: 'Reality' },
  { names: ['soap', 'soaps', 'soap opera', 'soap operas'], tvGenres: [10766], kind: 'show', label: 'Soap' },
  { names: ['talk show', 'talk shows', 'late night', 'late night shows'], tvGenres: [10767], kind: 'show', label: 'Talk' },
  { names: ['news', 'news shows'], tvGenres: [10763], kind: 'show', label: 'News' },
  { names: ['science fiction', 'sci fi', 'scifi', 'sci-fi'], genres: ['scifi'] },
  { names: ['docuseries', 'docu series', 'documentary series'], genres: ['documentary'], kind: 'show' },
  { names: ['cartoon', 'cartoons', 'animated', 'animation'], genres: ['animation'] },
  { names: ['action adventure'], genres: ['action', 'adventure'] },
  { names: ['crime drama', 'crime dramas'], genres: ['crime', 'drama'] },
  { names: ['period drama', 'period dramas', 'costume drama', 'costume dramas'], genres: ['history', 'drama'] },
  { names: ['war movie', 'war movies', 'war film', 'war films'], genres: ['war'], kind: 'movie' },
];

function norm(s: string): string {
  return normalize(s.replace(/[’']/g, '').replace(/[-_/.]+/g, ' ')).replace(/-/g, ' ').replace(/\s+/g, ' ').trim();
}

interface Phrase { name: string; apply: (i: Intent) => void }
let PHRASES: Phrase[] | null = null;
function phrases(): Phrase[] {
  if (PHRASES) return PHRASES;
  const out: Phrase[] = [];
  const addOrigin = (i: Intent, id: string) => {
    const o = originById(id);
    if (!i.origins.some((x) => x.id === o.id)) i.origins.push(o);
  };
  for (const c of COMBOS) {
    for (const n of c.names) {
      out.push({
        name: norm(n),
        apply: (i) => {
          if (c.origin) addOrigin(i, c.origin);
          for (const g of c.genres ?? []) if (!i.genres.includes(g)) i.genres.push(g);
          for (const g of c.anyGenres ?? []) if (!i.anyGenres.includes(g)) i.anyGenres.push(g);
          if (c.notGenres) i.notGenres = [...new Set([...(i.notGenres ?? []), ...c.notGenres])];
          if (c.notTvGenres) i.notTvGenres = [...new Set([...(i.notTvGenres ?? []), ...c.notTvGenres])];
          if (c.leadGenre) i.leadGenre = c.leadGenre;
          for (const g of c.tvGenres ?? []) if (!i.tvGenres.includes(g)) i.tvGenres.push(g);
          if (c.kind) i.kind = c.kind;
          if (c.preferKind) i.preferKind = c.preferKind;
          if (c.origin) i.labels = i.labels.filter((l) => l !== originById(c.origin!).label);
          i.labels.push(c.label);
        },
      });
    }
  }
  for (const { o, names } of ORIGINS) for (const n of names) out.push({ name: norm(n), apply: (i) => { const had = i.origins.some((x) => x.id === o.id); addOrigin(i, o.id); if (!had) i.labels.push(o.label); } });
  for (const g of GENRE_WORDS) {
    for (const n of g.names) {
      out.push({
        name: norm(n),
        apply: (i) => {
          for (const x of g.genres ?? []) if (!i.genres.includes(x)) i.genres.push(x);
          for (const x of g.anyGenres ?? []) if (!i.anyGenres.includes(x)) i.anyGenres.push(x);
          for (const x of g.tvGenres ?? []) if (!i.tvGenres.includes(x)) i.tvGenres.push(x);
          if (g.kind && !i.kind) i.kind = g.kind;
          if (g.leadKeyword) i.leadKeyword = g.leadKeyword;
          if (g.notGenres) i.notGenres = [...new Set([...(i.notGenres ?? []), ...g.notGenres])];
          if (g.preferKind && !i.preferKind) i.preferKind = g.preferKind;
          i.labels.push(g.label ?? (g.genres ?? []).map((x) => genreById(x)?.name ?? x).join(' '));
        },
      });
    }
  }
  for (const [mood, gs] of Object.entries(MOODS)) out.push({ name: norm(mood), apply: (i) => { for (const g of gs) if (!i.anyGenres.includes(g)) i.anyGenres.push(g); i.labels.push(mood.replace(/-/g, ' ')); } });
  for (const g of GENRES) {
    for (const n of [g.name, ...g.synonyms]) {
      out.push({ name: norm(n), apply: (i) => { if (!i.genres.includes(g.id)) i.genres.push(g.id); i.labels.push(g.name); } });
    }
  }
  // longest first: "korean drama" before "korean" and "drama", "romantic comedy" before "comedy"
  const seen = new Set<string>();
  PHRASES = out.filter((p) => p.name && !seen.has(p.name) && !!seen.add(p.name)).sort((a, b) => b.name.length - a.name.length);
  return PHRASES;
}

/** single words the typo pass may correct to: origin adjectives and genre names */
let TV_: Set<string> | null = null;
function TYPO_VOCAB(): Set<string> {
  return (TV_ ??= new Set([...ORIGINS.flatMap((x) => x.names), ...GENRES.flatMap((g) => [g.name, ...g.synonyms]), 'documentary', 'documentaries', 'telenovela', 'telenovelas', 'bollywood']
    .map(norm).filter((n) => !n.includes(' ') && n.length >= 6)));
}
const COMMON = new Set(['movies', 'series', 'season', 'seasons', 'shows', 'dreams', 'dramas', 'action', 'family', 'stories', 'people', 'minutes', 'americans', 'koreans', 'friends', 'heroes', 'horrors', 'comics', 'comedian', 'actress', 'actors', 'director', 'starring', 'featuring', 'directed', 'german', 'france', 'french', 'thrillers', 'animated', 'animation', 'cartoon', 'cartoons', 'western', 'westerns', 'mystery', 'romance', 'fantasy', 'history', 'musical', 'musicals', 'sports', 'comedy', 'comedies', 'documentary', 'documentaries', 'horror', 'thriller', 'crime', 'drama']);

/** genre words that are also everyday words in titles: they count as a genre only next to another facet ("Family Guy", "War Dogs", "Kids") */
const SOFT = new Set(['family', 'families', 'kids', 'kid', 'children', 'childrens', 'war', 'music', 'period', 'history', 'crime', 'news', 'soap', 'soaps', 'reality', 'latin', 'kiwi', 'desi', 'hollywood', 'uk', 'us made', 'hk', 'dark', 'gritty', 'cozy', 'tense', 'funny', 'laughs', 'creepy', 'haunted', 'frontier', 'doc', 'docs', 'sport', 'sports', 'animated', 'arab', 'brit', 'brits', 'turkey', 'china', 'india', 'japan', 'france', 'italy', 'chile', 'holland', 'poland', 'iran', 'israel', 'egypt', 'brazil', 'spain', 'russia', 'ireland', 'canada', 'australia', 'mexico', 'korea', 'vietnam', 'iceland', 'norway', 'sweden', 'denmark', 'finland', 'greece', 'hungary', 'romania', 'ukraine', 'portugal', 'germany', 'colombia', 'argentina', 'thailand', 'taiwan', 'malaysia', 'indonesia', 'philippines', 'pakistan', 'nigeria', 'belgium', 'netherlands', 'england', 'scottish', 'welsh', 'english made', 'late night', 'wholesome', 'period piece', 'romantic', 'dramatic', 'suspense', 'love story']);
const FILL = new Set(['the', 'a', 'an', 'some', 'any', 'all', 'good', 'great', 'best', 'top', 'show', 'shows', 'me', 'find', 'please', 'from', 'in', 'of', 'and', 'with', 'by', 'to', 'watch', 'stuff', 'titles', 'content', 'made', 'language', 'lang', 'only', 'on', 'that', 'are', 'is']);
const KIND_ONLY = /^(movies?|films?|cinema|features?|tv|tv shows?|tv series|shows?|series|seasons?)$/;

/**
 * The facets of a query. `strong` is false when nothing but a title-like query is left ("1917", "frozen", "war dogs"): the caller then
 * searches titles as before. Typos of origin and genre words are accepted (one edit in words of six letters or more: "korien drama").
 */
export function parseIntent(raw: string): Intent {
  const i: Intent = { raw, genres: [], anyGenres: [], tvGenres: [], origins: [], residual: '', labels: [], strong: false, weak: false };
  let work = ` ${norm(raw)} `;
  // typo-tolerant pass: a word close to an origin / genre word (6+ letters) is that word ("korien", "thriler", "documentry"); never a word
  // that is itself common ("movies", "series", "dreams")
  // five letters only one letter short of the word, and only beside another word ("koren thrillers")
  const several = work.trim().split(' ').length >= 2;
  work = work.replace(/[a-z]{5,}/g, (w) => {
    if (TYPO_VOCAB().has(w) || COMMON.has(w)) return w;
    if (w.length === 5) {
      if (!several || SOFT.has(w) || phrases().some((p) => p.name === w)) return w;
      for (const v of TYPO_VOCAB()) if (v.length === 6 && v.slice(0, 3) === w.slice(0, 3) && editDistance(w, v, 1) === 1) return v;
      return w;
    }
    let best = '';
    let bd = 3;
    for (const v of TYPO_VOCAB()) {
      if (Math.abs(v.length - w.length) > 2 || v.slice(0, 2) !== w.slice(0, 2)) continue;
      const d = editDistance(w, v, 2);
      const ok = d === 1 || (d === 2 && w.length >= 6 && v.slice(0, 3) === w.slice(0, 3));
      if (ok && d < bd) (bd = d, best = v);
    }
    return best || w;
  });
  let facetWords = 0;
  let softOnly = 0;
  for (const p of phrases()) {
    const needle = ` ${p.name} `;
    if (!work.includes(needle)) continue;
    work = work.replace(needle, ' ');
    p.apply(i);
    if (SOFT.has(p.name)) softOnly++;
    else facetWords++;
  }
  // years, decades, kind, sort, runtime, people: parseQuery already knows them
  const rest = work.replace(/\s+/g, ' ').trim();
  const pq = parseQuery(rest);
  if (pq.kind) i.kind = pq.kind;
  if (pq.decade) {
    i.yearFrom = pq.decade;
    i.yearTo = pq.decade + 9;
    i.labels.push(`${pq.decade}s`);
  }
  if (pq.year) {
    i.yearFrom = i.yearTo = pq.year;
    i.labels.push(String(pq.year));
  }
  if (pq.yearFrom) {
    // "movies from 2010" is that year; "since 2010" / "after 2010" are open ranges
    if (new RegExp(`\\bfrom ${pq.yearFrom}\\b`).test(norm(raw)) && !/\b(to|until|till|through|onwards?)\b/.test(norm(raw))) {
      i.yearFrom = i.yearTo = pq.yearFrom;
      i.labels.push(String(pq.yearFrom));
    } else {
      i.yearFrom = pq.yearFrom;
      i.labels.push(`since ${pq.yearFrom}`);
    }
  }
  if (pq.yearTo) {
    i.yearTo = pq.yearTo - 1;
    i.labels.push(`before ${pq.yearTo}`);
  }
  if (pq.maxRuntime) i.maxRuntime = pq.maxRuntime;
  if (pq.minRuntime) i.minRuntime = pq.minRuntime;
  if (pq.sort) i.sort = pq.sort;
  if (pq.person) {
    i.person = pq.person;
    i.personRole = pq.personRole;
  }
  // parseQuery's own genre words in what was left (typos it knows, "thriler")
  for (const g of pq.genres) if (!i.genres.includes(g)) (i.genres.push(g), i.labels.push(genreById(g)?.name ?? g), facetWords++);
  const leftover = (pq.isNatural ? pq.text : rest).split(' ').filter((w) => w && !FILL.has(w)).join(' ');
  i.residual = KIND_ONLY.test(leftover) ? '' : leftover.replace(/\b(movies?|films?|series|shows?|tv)\b/g, ' ').replace(/\s+/g, ' ').trim();
  // "best" / "top rated" / "newest" with a facet: the sort
  if (!i.sort && /\b(best|top rated|top|highest rated|greatest|acclaimed)\b/.test(` ${norm(raw)} `)) i.sort = 'score';
  if (!i.sort && /\b(newest|latest|new|recent)\b/.test(` ${norm(raw)} `)) i.sort = 'newest';
  if (i.sort === 'score' || i.sort === 'newest') i.residual = i.residual.replace(/\b(best|top|rated|highest|greatest|acclaimed|newest|latest|new|recent)\b/g, ' ').replace(/\s+/g, ' ').trim();
  if (i.kind) i.labels.push(i.kind === 'movie' ? 'Movies' : 'Shows');
  const years = i.yearFrom !== undefined || i.yearTo !== undefined;
  const decade = !!pq.decade || !!pq.yearFrom || !!pq.yearTo;
  // what makes it a facet search: an origin / genre / mood word, a decade, or a year WITH a kind ("2023 movies"; "2012" alone is a film).
  // Soft words ("family", "war", "crime", "korea") count only beside another facet or a kind ("war movies", "korea" alone is a title search).
  const hard = facetWords > 0 || i.tvGenres.length > 0 && !!i.kind || decade || (years && !!i.kind);
  const soft = softOnly > 0 && (!!i.kind || years || facetWords > 0 || !!i.residual === false && softOnly > 1);
  i.strong = hard || soft;
  i.weak = !i.strong && (!!i.kind || !!i.sort || softOnly > 0 || years || !!i.person);
  if (!i.strong && !i.weak) {
    // nothing that changes the meaning: a plain title search
    return { raw, genres: [], anyGenres: [], tvGenres: [], origins: [], residual: norm(raw), labels: [], strong: false, weak: false };
  }
  return i;
}

/** the label shown above the results ("Korean · Drama · Shows") */
export function describeIntent(i: Intent, resolved?: string): string {
  const out: string[] = [];
  for (const l of [...i.labels, ...(resolved ? [resolved] : [])]) if (l && !out.some((x) => x.toLowerCase() === l.toLowerCase())) out.push(l);
  if (i.sort === 'score') out.push('Top rated');
  if (i.sort === 'newest') out.push('Newest');
  return out.join(' · ');
}

/** anything a title can be checked by */
export interface Checkable {
  kind: TitleKind;
  year: number;
  genres: string[];
  language?: string;
  countries?: string[];
  runtimeMin?: number;
}

const genreName = (id: string) => (genreById(id)?.name ?? id).toLowerCase();
const TV_GENRE_NAME: Record<number, string> = { 10764: 'reality', 10766: 'soap', 10767: 'talk', 10763: 'news' };

/**
 * Does this title satisfy the facets by its own data? `unknown` facets (no language / country on a library title) are left to the caller:
 * it returns 'unknown' instead of a guess, so a library title is only kept when a TMDB list vouched for it.
 */
export function satisfies(t: Checkable, i: Intent): boolean | 'unknown' {
  if (i.kind && t.kind !== i.kind) return false;
  if (i.tvGenres.length && t.kind !== 'show') return false;
  if (i.yearFrom !== undefined && !(t.year >= i.yearFrom)) return false;
  if (i.yearTo !== undefined && !(t.year && t.year <= i.yearTo)) return false;
  if (i.maxRuntime && t.runtimeMin && t.runtimeMin > i.maxRuntime) return false;
  if (i.minRuntime && t.runtimeMin && t.runtimeMin < i.minRuntime) return false;
  const gs = new Set(t.genres.map((g) => g.toLowerCase()));
  if (i.notGenres?.some((g) => gs.has(genreName(g))) || i.notTvGenres?.some((x) => gs.has(TV_GENRE_NAME[x] ?? ''))) return false;
  // TV lists file Horror / Romance / Thriller under keywords, not genres: a series is checked by what it has
  for (const g of i.genres) {
    const def = genreById(g);
    if (gs.has(genreName(g))) continue;
    if (t.kind === 'show' && def && !def.tmdbTvId) return 'unknown';
    return false;
  }
  if (i.anyGenres.length && !i.anyGenres.some((g) => gs.has(genreName(g))) && !(i.tvGenres.length && i.tvGenres.some((x) => gs.has(TV_GENRE_NAME[x] ?? '')))) return false;
  if (i.tvGenres.length && !i.anyGenres.length && !i.tvGenres.some((x) => gs.has(TV_GENRE_NAME[x] ?? ''))) return 'unknown';
  if (i.origins.length) {
    const byCountry = t.countries?.length ? i.origins.some((o) => o.countries.some((c) => t.countries!.includes(c))) : undefined;
    const byLang = t.language ? i.origins.some((o) => o.langs.includes(t.language!)) : undefined;
    if (byCountry === undefined && byLang === undefined) return 'unknown';
    if (byCountry === false && byLang !== true) return false;
    if (byCountry === undefined && byLang === false) return false;
    // a strict-language origin ("bollywood" = Hindi): the language must match when it is known
    if (t.language && i.origins.every((o) => o.strictLang) && !i.origins.some((o) => o.langs.includes(t.language!))) return false;
  }
  return true;
}

/** every TMDB origin country name Jellyfin writes ("South Korea", "United States of America") → ISO code */
let COUNTRY: Map<string, string> | null = null;
export function countryCode(name: string): string | undefined {
  if (!COUNTRY) {
    COUNTRY = new Map();
    try {
      const dn = new Intl.DisplayNames(['en'], { type: 'region' });
      for (let a = 65; a <= 90; a++) for (let b = 65; b <= 90; b++) {
        const code = String.fromCharCode(a, b);
        const n = dn.of(code);
        if (n && n !== code && !COUNTRY.has(norm(n))) COUNTRY.set(norm(n), code);
      }
    } catch { /* no Intl region names: countries stay unknown */ }
    for (const [n, c] of [['united states of america', 'US'], ['usa', 'US'], ['korea', 'KR'], ['republic of korea', 'KR'], ['south korea', 'KR'], ['uk', 'GB'], ['great britain', 'GB'], ['soviet union', 'SU'], ['russian federation', 'RU'], ['czech republic', 'CZ'], ['hong kong sar china', 'HK'], ['taiwan province of china', 'TW']] as const) COUNTRY.set(n, c);
  }
  return COUNTRY.get(norm(name));
}

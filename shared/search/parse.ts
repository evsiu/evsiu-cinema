// Natural-language search parsing: "90s sci-fi", "movies with Hana Morikawa", "directed by Mara Okonkwo-Reyes",
// "short comedies", "4K thrillers on my NAS". Pure function; unit-tested in tests/unit/parse.test.ts.
import { GENRES, MOODS } from '../genres';
import { editDistance, fuzzyScore, normalize } from './fuzzy';
import type { BrowseFilters, TitleKind } from '../types';

export interface ParsedQuery {
  raw: string;
  /** residual free text after removing recognised filters ('' when the query was purely a filter) */
  text: string;
  kind?: TitleKind;
  genres: string[]; // canonical genre ids
  decade?: number;
  year?: number;
  yearFrom?: number;
  yearTo?: number;
  person?: string;
  personRole?: 'cast' | 'director' | 'any';
  runtime?: 'short' | 'long';
  maxRuntime?: number;
  minRuntime?: number;
  is4k?: boolean;
  where?: 'nas' | 'ondemand';
  sort?: 'newest' | 'score' | 'popular';
  /** true when anything beyond plain text was recognised */
  isNatural: boolean;
}

const FILLER = [
  'show me', 'find me', 'find', 'search for', 'search', 'i want to watch', 'i want', 'something', 'anything', 'some', 'any',
  'good', 'great', 'please', 'to watch', 'watch', 'that are', 'that is', 'from the', 'in the', 'only', 'all', 'a', 'an', 'the', 'stuff', 'titles', 'content',
];
const TRAILING_CONNECTORS = /\s+(in|on|from|and|with|that|set|during|for|of|the|by)\s*$/;

function decadeFrom(m: RegExpMatchArray): number {
  if (m[1] && m[2]) return Number(m[1] + m[2] + '0');
  const d = Number(m[3]);
  return d <= 2 ? 2000 + d * 10 : 1900 + d * 10;
}

export interface ParseOptions {
  /** known people names, to recognise "hana morikawa movies" without a "with" */
  people?: string[];
}

export function parseQuery(raw: string, opts: ParseOptions = {}): ParsedQuery {
  const out: ParsedQuery = { raw, text: '', genres: [], isNatural: false };
  let work = ' ' + normalize(raw.replace(/[’']/g, "'")).replace(/'/g, '') + ' ';
  work = work.replace(/^ (show me|find me|i want to watch|i want|play me|give me|search for|find|look for) /, ' ');
  let strong = 0; // strong NL signals (genre, decade, person, runtime, 4k, where)
  const take = (re: RegExp, fn: (m: RegExpMatchArray) => void, isStrong = true): void => {
    const m = work.match(re);
    if (m) {
      fn(m);
      work = work.replace(re, ' ');
      if (isStrong) strong++;
    }
  };

  // availability / quality
  take(/\b(in |on )?(4k|uhd|ultra hd|hdr|dolby vision)\b/, () => (out.is4k = true));
  take(/\b(on demand|not (yet )?downloaded|not on (my )?(nas|evsiu)|to request)\b/, () => (out.where = 'ondemand'));
  take(/\b(on (my |the )?(nas|evsiu|server)|in my library|downloaded|ready to (watch|play)|available now|already have)\b/, () => (out.where = 'nas'));

  // runtime
  take(/\bunder (\d+) ?(min|mins|minutes)\b/, (m) => (out.maxRuntime = Number(m[1])));
  take(/\bunder (\d+|an|one|two) ?(hours?|hrs?)\b/, (m) => (out.maxRuntime = 60 * (Number(m[1]) || (m[1] === 'two' ? 2 : 1))));
  take(/\bover (\d+|an|one|two|three) ?(hours?|hrs?)\b/, (m) => (out.minRuntime = 60 * (Number(m[1]) || ({ two: 2, three: 3 } as Record<string, number>)[m[1]] || 1)));

  // decades & years
  take(/\b(?:the )?(?:(19|20)(\d)0|(\d)0)s\b/, (m) => (out.decade = decadeFrom(m)));
  take(/\b(?:from|since|after) ((?:19|20)\d\d)\b/, (m) => (out.yearFrom = Number(m[1])));
  take(/\bbefore ((?:19|20)\d\d)\b/, (m) => (out.yearTo = Number(m[1])));
  take(/\b(?:in |from )?((?:19|20)\d\d)\b/, (m) => (out.year = Number(m[1])));

  // person (after removing filters so trailing "in 4k" etc is gone)
  take(/\b(?:directed by|director|from director|by director|films by|movies by)\s+([a-z][a-z\- ]+?)\s*$/, (m) => {
    out.person = m[1].replace(TRAILING_CONNECTORS, '').trim();
    out.personRole = 'director';
  });
  if (!out.person) {
    // person names never contain genre words, so cut the capture at the first genre/kind word
    const m = work.match(/\b(?:with|starring|featuring|feat|actor|actress)\s+([a-z][a-z\- ]+?)\s*$/);
    if (m) {
      const words = m[1].split(' ');
      const nameWords: string[] = [];
      for (const w of words) {
        if (isGenreWord(w) || KIND_WORDS.has(w)) break;
        nameWords.push(w);
      }
      if (nameWords.length) {
        out.person = nameWords.join(' ').replace(TRAILING_CONNECTORS, '').trim();
        out.personRole = 'cast';
        work = work.replace(m[0], ' ' + words.slice(nameWords.length).join(' ') + ' ');
        strong++;
      }
    }
  }

  // kind
  take(/\b(tv shows?|tv series|shows?|series|tv|docuseries|seasons?)\b/, (m) => {
    out.kind = 'show';
    if (m[1] === 'docuseries') out.genres.push('documentary');
  }, false);
  take(/\b(movies?|films?|features?|cinema)\b/, () => (out.kind = out.kind ?? 'movie'), false);

  // moods then genres (multi-word synonyms first)
  for (const [mood, gs] of Object.entries(MOODS)) {
    const re = new RegExp(`\\b${escapeRe(mood)}\\b`);
    if (re.test(work)) {
      for (const g of gs) if (!out.genres.includes(g)) out.genres.push(g);
      work = work.replace(re, ' ');
      strong++;
    }
  }
  const syns = GENRES.flatMap((g) => g.synonyms.map((s) => ({ s, id: g.id }))).sort((a, b) => b.s.length - a.s.length);
  for (const { s, id } of syns) {
    const re = new RegExp(`(^|\\s)${escapeRe(s)}(?=\\s|$)`);
    if (re.test(work)) {
      if (!out.genres.includes(id)) out.genres.push(id);
      work = work.replace(re, ' ');
      strong++;
    }
  }
  // "short"/"long" are weak signals ("The Long Meridian" is a title, "long dramas" is a filter)
  if (strong > 0 || out.kind) {
    take(/\b(short|quick)\b/, () => {
      out.runtime = 'short';
      out.maxRuntime = out.maxRuntime ?? 95;
    });
    take(/\b(long|lengthy|epic length)\b/, () => {
      out.runtime = 'long';
      out.minRuntime = out.minRuntime ?? 150;
    });
  }

  // typo-tolerant genre words ("thriler", "comdies") — only for longer words
  work = work
    .split(' ')
    .map((w) => {
      if (w.length < 5 || RESERVED.has(w)) return w;
      for (const { s, id } of syns) {
        if (s.includes(' ') || s.length < 5) continue;
        if (editDistance(w, s, 1) <= 1) {
          if (!out.genres.includes(id)) out.genres.push(id);
          strong++;
          return '';
        }
      }
      return w;
    })
    .join(' ');

  // sort words only count alongside other signals ("new" may be part of a title)
  const sortRe = /\b(newest|latest|new|recent|best|top rated|highest rated|acclaimed|popular|trending)\b/;
  const sm = work.match(sortRe);
  if (sm && (strong > 0 || out.kind)) {
    out.sort = /best|top|highest|acclaimed/.test(sm[1]) ? 'score' : /popular|trending/.test(sm[1]) ? 'popular' : 'newest';
    work = work.replace(sortRe, ' ');
  }

  let text = work.replace(/\s+/g, ' ').trim();
  if (strong > 0 || (out.kind && text.split(' ').length <= 3)) {
    for (const f of FILLER) text = (' ' + text + ' ').replace(new RegExp(`\\s${escapeRe(f)}(?=\\s)`, 'g'), ' ').trim();
    text = text.replace(TRAILING_CONNECTORS, '').replace(/^(in|on|from|with|of|by)\s+/, '').trim();
  }

  // "hana morikawa movies" — residual text that is a known person's name
  if (!out.person && opts.people?.length && text) {
    let best = 0;
    let who = '';
    for (const p of opts.people) {
      const s = fuzzyScore(text, p);
      if (s > best) {
        best = s;
        who = p;
      }
    }
    if (best >= 0.85 && normalize(text).split(' ').length >= 2) {
      out.person = who;
      out.personRole = 'any';
      text = '';
      strong++;
    }
  }

  out.text = strong > 0 || out.kind ? text : normalize(raw);
  out.isNatural = strong > 0 || (!!out.kind && text.length === 0);
  if (!out.isNatural) {
    // plain query: keep everything as text (but the kind hint is still useful)
    out.text = normalize(raw);
    out.genres = [];
  }
  return out;
}

const RESERVED = new Set(['short', 'shorts', 'quick', 'long', 'newest', 'latest', 'recent', 'trending', 'popular', 'series', 'movies', 'films', 'shows', 'starring']);
const KIND_WORDS = new Set(['movie', 'movies', 'film', 'films', 'show', 'shows', 'series', 'tv']);

function isGenreWord(w: string): boolean {
  return GENRES.some((g) => g.synonyms.includes(w)) || Object.keys(MOODS).includes(w);
}

function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export function describeQuery(p: ParsedQuery): string {
  const parts: string[] = [];
  if (p.decade) parts.push(`${p.decade}s`);
  if (p.year) parts.push(String(p.year));
  if (p.yearFrom) parts.push(`since ${p.yearFrom}`);
  if (p.yearTo) parts.push(`before ${p.yearTo}`);
  for (const g of p.genres) parts.push(GENRES.find((x) => x.id === g)?.name ?? g);
  if (p.kind) parts.push(p.kind === 'movie' ? 'Movies' : 'Shows');
  if (p.runtime === 'short' || (p.maxRuntime && !p.runtime)) parts.push(`under ${p.maxRuntime} min`);
  if (p.runtime === 'long' || (p.minRuntime && !p.runtime)) parts.push(`over ${Math.round((p.minRuntime ?? 0) / 60 * 10) / 10} h`);
  if (p.is4k) parts.push('4K');
  if (p.where === 'nas') parts.push('On your NAS');
  if (p.where === 'ondemand') parts.push('On demand');
  if (p.person) parts.push(p.personRole === 'director' ? `Directed by ${titleCase(p.person)}` : `With ${titleCase(p.person)}`);
  if (p.sort === 'newest') parts.push('Newest');
  if (p.sort === 'score') parts.push('Top rated');
  if (p.text && p.isNatural) parts.push(`“${p.text}”`);
  return parts.join(' · ');
}

export function titleCase(s: string): string {
  return s.replace(/(^|[\s-])([a-z])/g, (_, a: string, b: string) => a + b.toUpperCase());
}

/** Convert a parsed query into browse filters (used by MockSource and the BFF for library filtering). */
export function toBrowseFilters(p: ParsedQuery): BrowseFilters {
  return {
    kind: p.kind ?? 'all',
    genre: p.genres[0],
    decade: p.decade,
    maxRuntime: p.maxRuntime,
    minRuntime: p.minRuntime,
    is4k: p.is4k,
    where: p.where ?? 'all',
    sort: p.sort === 'newest' ? 'newest' : p.sort === 'score' ? 'score' : 'popular',
  };
}

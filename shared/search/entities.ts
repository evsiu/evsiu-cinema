// Named things a search can mean exactly: a studio ("pixar", "a24"), a franchise ("marvel", "star wars", "james bond") or a
// streaming service ("netflix", "hbo"). A query that IS one of these names lists that entity's real catalogue (the same
// TMDB-backed collections its brand page shows: company ids, TMDB collections, the service's provider list) plus titles
// that carry the name as whole words. It is never widened to a theme, a genre or a fuzzy guess: "marvel" is Marvel, not
// every superhero film, and "pixar" is Pixar, not every animated title.
//
// Pure data, derived from shared/catalog/brands.ts and shared/catalog/collections.ts (one source of truth with the pages).
import { BRANDS } from '../catalog/brands';
import { COLLECTIONS, collectionById } from '../catalog/collections';
import type { ServiceId } from '../catalog/services';
import { fold } from './text';

export interface SearchEntity {
  id: string;
  label: string;
  /** the collections whose titles are this entity's catalogue (franchises in release order, studios by popularity) */
  collections: string[];
  /** a streaming service: its catalogue is what TMDB lists on that service in the household's region */
  service?: ServiceId;
  /** the names that select it (folded) */
  names: string[];
  /** a studio brand: what it released counts too (Wikidata), not only what TMDB credits it with making */
  studio?: boolean;
  /** a franchise: its catalogue reads in release order. Any other entity (a studio, a network, a company) lists its best-known titles first */
  ordered?: boolean;
}

/** names people type for an entity beyond its own label (keys: brand id, else collection id) */
const EXTRA: Record<string, string[]> = {
  marvel: ['marvel', 'marvel studios', 'mcu', 'marvel cinematic universe', 'marvel universe'],
  dc: ['dc', 'dc comics', 'dc studios', 'dceu', 'dc universe', 'dc extended universe'],
  starwars: ['star wars', 'starwars'],
  ghibli: ['ghibli', 'studio ghibli'],
  pixar: ['pixar', 'pixar animation studios'],
  dreamworks: ['dreamworks', 'dreamworks animation'],
  disneyanim: ['walt disney animation', 'walt disney animation studios', 'disney animation'],
  disney: ['disney', 'disney plus', 'disney+'],
  max: ['hbo', 'hbo max', 'max'],
  prime: ['prime video', 'amazon prime', 'amazon prime video', 'amazon video'],
  appletv: ['apple tv', 'apple tv+', 'apple tv plus'],
  paramount: ['paramount+', 'paramount plus'],
  natgeo: ['national geographic', 'nat geo', 'natgeo'],
  warner: ['warner bros', 'warner brothers', 'warner'],
  universal: ['universal pictures', 'universal studios'],
  paramountpics: ['paramount pictures'],
  sony: ['sony pictures', 'columbia pictures'],
  fox: ['20th century fox', '20th century studios', 'twentieth century fox'],
  searchlight: ['searchlight', 'searchlight pictures', 'fox searchlight'],
  focus: ['focus features'],
  legendary: ['legendary pictures', 'legendary entertainment'],
  newline: ['new line', 'new line cinema'],
  castlerock: ['castle rock', 'castle rock entertainment'],
  bluesky: ['blue sky', 'blue sky studios'],
  sonyanimation: ['sony animation', 'sony pictures animation'],
  adultswim: ['adult swim'],
  cartoonnetwork: ['cartoon network'],
  'wizarding-world': ['harry potter', 'wizarding world', 'fantastic beasts'],
  'james-bond': ['james bond', '007', 'bond'],
  'fast-furious': ['fast and furious', 'fast & furious', 'fast furious', 'the fast and the furious'],
  'middle-earth': ['lord of the rings', 'the lord of the rings', 'lotr', 'middle earth', 'tolkien'],
  'mission-impossible': ['mission impossible'],
  jurassic: ['jurassic park', 'jurassic world', 'jurassic'],
  'toy-story': ['toy story'],
  'john-wick': ['john wick'],
  'indiana-jones': ['indiana jones'],
  lucasfilm: ['lucasfilm'],
};
/** a brand hub that also carries neighbours (Star Wars → Indiana Jones): what its NAME means in a search */
const ONLY: Record<string, string[]> = { starwars: ['star-wars', 'star-wars-tv'] };
/** brands whose own label is an everyday word ("Universal", "Focus", "Legendary"): selected only by their full names above */
const LABEL_ONLY_BY_EXTRA = new Set(['universal', 'focus', 'legendary', 'fox', 'paramount', 'disney', 'appletv', 'prime', 'max']);

/** collections whose title alone is an everyday word ("Legendary") */
const GENERIC_TITLES = new Set(['legendary', 'universal', 'focus']);
/** words around a name that do not change what is meant ("pixar movies", "the marvel films") */
const NOISE = new Set(['the', 'movie', 'movies', 'film', 'films', 'show', 'shows', 'series', 'tv', 'collection', 'franchise', 'saga', 'all']);
export function entityKey(s: string): string {
  return fold(s).split(' ').filter((w) => w && !NOISE.has(w)).join(' ');
}

/** every entity by its bare name, and the full names as people write them ("apple tv", whose bare name is "apple") */
function build(): { by: Map<string, SearchEntity>; full: Map<string, SearchEntity> } {
  const by = new Map<string, SearchEntity>();
  const full = new Map<string, SearchEntity>();
  const put = (e: SearchEntity, names: string[]) => {
    e.names = [...new Set(names.map(entityKey).filter(Boolean))];
    for (const n of e.names) if (!by.has(n)) by.set(n, e);
    for (const n of names.map(fold)) if (!full.has(n)) full.set(n, e);
  };
  for (const b of BRANDS) {
    const names = [...(EXTRA[b.id] ?? []), ...(LABEL_ONLY_BY_EXTRA.has(b.id) ? [] : [b.label, b.id])];
    const collections = b.service ? [] : (ONLY[b.id] ?? b.collections).filter((c) => !!collectionById(c));
    if (!b.service && !collections.length) continue;
    put({ id: b.id, label: b.label, collections, ...(b.service ? { service: b.service } : {}), ...(b.kind === 'studio' ? { studio: true } : {}), ...(b.kind === 'franchise' ? { ordered: true } : {}), names: [] }, names);
  }
  for (const c of COLLECTIONS) {
    if (c.group !== 'franchises' && c.group !== 'studios') continue;
    const names = [...(EXTRA[c.id] ?? []), ...(GENERIC_TITLES.has(c.id) ? [] : [c.title])];
    put({ id: c.id, label: c.title, collections: [c.id], ...(c.group === 'franchises' ? { ordered: true } : {}), names: [] }, names);
  }
  return { by, full };
}
let built: ReturnType<typeof build> | null = null;
const index = () => (built ??= build());

/** the entity a whole query names, if any ("Marvel", "pixar movies", "the lord of the rings"); never a partial or fuzzy match */
export function matchEntity(q: string): SearchEntity | undefined {
  const { by, full } = index();
  return full.get(fold(q)) ?? by.get(entityKey(q));
}

/** the whole query is an entity's full name: "apple tv" is the service, not shows about apples; "a24 movies" is A24 narrowed to films */
export function namesEntity(q: string): boolean {
  return index().full.has(fold(q));
}

export function allEntities(): SearchEntity[] {
  return [...new Set(index().by.values())];
}

/**
 * The entity a query names with a slip in one word ("studio gibli", "pixr", "dremworks"): the same number of words, every word as typed
 * but one, and that one word (5+ letters) one letter off. Never an entity named exactly (matchEntity), never a word of fewer letters.
 * The caller keeps it only when the typed words find no title of their own.
 */
export function nearEntity(q: string): SearchEntity | undefined {
  const k = entityKey(q);
  const { by } = index();
  if (!k || by.has(k)) return undefined;
  const ws = k.split(' ');
  for (const [name, e] of by) {
    const ns = name.split(' ');
    if (ns.length !== ws.length) continue;
    let off = -1;
    let ok = true;
    for (let i = 0; i < ws.length && ok; i++) {
      if (ws[i] === ns[i]) continue;
      if (off >= 0) ok = false;
      else off = i;
    }
    if (!ok || off < 0) continue;
    const a = ws[off]!;
    const b = ns[off]!;
    if (Math.min(a.length, b.length) >= 4 && Math.max(a.length, b.length) >= 5 && slipOne(a, b)) return e;
  }
  return undefined;
}

/** one letter added, dropped, changed, or two neighbours swapped */
function slipOne(a: string, b: string): boolean {
  if (a === b || Math.abs(a.length - b.length) > 1 || a[0] !== b[0]) return false;
  if (a.length === b.length) {
    const d = [...a].map((c, i) => (c === b[i] ? -1 : i)).filter((i) => i >= 0);
    return d.length === 1 || (d.length === 2 && d[1] === d[0]! + 1 && a[d[0]!] === b[d[1]!] && a[d[1]!] === b[d[0]!]);
  }
  const [s, l] = a.length < b.length ? [a, b] : [b, a];
  for (let i = 0; i < l.length; i++) if (l.slice(0, i) + l.slice(i + 1) === s) return true;
  return false;
}

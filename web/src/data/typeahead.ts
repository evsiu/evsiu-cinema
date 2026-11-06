// Instant local typeahead (library titles + people + recent TMDB results) and a small cache for remote search.
// The index is built once, at idle time after the home page settles, so the first keypress is answered locally
// within a frame; the full remote search follows after a 150 ms debounce and is cached per query.
import { personKicker } from '../../../shared/people-label';
import { LocalIndex, type IndexEntry } from '../../../shared/search/local-index';
import type { CinemaSource, SearchResults } from '../../../shared/types';

let index: LocalIndex | null = null;
let loading: Promise<LocalIndex> | null = null;

export function warmTypeahead(source: CinemaSource): Promise<LocalIndex> {
  return (loading ??= source
    .typeaheadEntries()
    .then((e) => (index = new LocalIndex(e)))
    .catch(() => {
      loading = null;
      return (index ??= new LocalIndex());
    }));
}

export function typeaheadNow(q: string, limit = 8): IndexEntry[] | null {
  return index ? index.query(q, limit) : null;
}

/** add results the user has actually seen so the next search for them is instant */
function learn(r: SearchResults): void {
  if (!index) return;
  index.add([
    ...[...r.movies, ...r.shows].slice(0, 20).map((t) => ({ id: t.id, label: t.title, kind: t.kind, sub: `${t.kind === 'movie' ? 'Movie' : 'Series'} · ${t.year}`, weight: 50 })),
    ...r.people.slice(0, 10).map((p) => ({ id: p.id, label: p.name, kind: 'person' as const, sub: personKicker(p), weight: 40 })),
  ]);
}

const cache = new Map<string, { at: number; p: Promise<SearchResults> }>();
const TTL = 10 * 60_000;
export const SEARCH_DEBOUNCE_MS = 150;

export function cachedSearch(source: CinemaSource, q: string): Promise<SearchResults> {
  const key = q.trim().toLowerCase();
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < TTL) return hit.p;
  const p = source.search(q);
  p.then(learn, () => cache.delete(key));
  cache.set(key, { at: Date.now(), p });
  if (cache.size > 80) cache.delete(cache.keys().next().value as string);
  return p;
}

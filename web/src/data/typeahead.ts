// Instant local typeahead (library titles + people).
// The index is built once, at idle time after the home page settles, so the first keypress is answered locally
// within a frame; the full remote search follows after a 150 ms debounce.
import { LocalIndex, type IndexEntry } from '../../../shared/search/local-index';
import type { CinemaSource } from '../../../shared/types';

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

export const SEARCH_DEBOUNCE_MS = 150;


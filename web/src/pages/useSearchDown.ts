// Is search down on the server? Asked while a page shows something that would have to be fetched, so nobody waits for a copy that can't
// be looked for. It goes away by itself once the server found its way back (server/src/pipeline/prowlarr-keeper.ts).
import { useEffect, useState } from 'react';
import type { SearchState } from '../../../shared/search-state';

const EVERY_MS = 30_000;

export function useSearchDown(source: unknown, on: boolean): boolean {
  const [down, setDown] = useState(false);
  useEffect(() => {
    const api = source as { searchState?: () => Promise<SearchState> };
    if (!on || !api.searchState) return setDown(false);
    let live = true;
    const ask = () => {
      if (document.hidden) return;
      // (no answer says nothing about search)
      api.searchState!().then((s) => live && setDown(!!s.downSince), () => undefined);
    };
    ask();
    const t = setInterval(ask, EVERY_MS);
    return () => {
      live = false;
      clearInterval(t);
    };
  }, [source, on]);
  return down;
}

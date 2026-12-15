// One favourite switch for a live channel, shared by the guide's star, the Channels tiles and the play bar's star.
// It must work every time (14 Dec 2026, Edison): the star flips at once (no wait on the server), quick repeated presses end on what
// was pressed last (requests go one at a time and the last wish is the one that is sent), and a failed save puts the star back and
// says so. The list's own `favorite` takes over again once nothing is pending (another device, a refreshed guide).
import { useCallback, useEffect, useRef, useState } from 'react';
import { useApp } from '../app/context';

export function useChannelFav(id: string, name: string, favorite: boolean | undefined): { on: boolean; toggle: () => void } {
  const { source, bump, toast } = useApp();
  const [on, setOn] = useState(!!favorite);
  const cur = useRef(!!favorite); // what the star shows now
  const saved = useRef(!!favorite); // what the server last confirmed
  const want = useRef<boolean | null>(null); // a wish not sent yet
  const busy = useRef(false);
  useEffect(() => {
    // the list changed under us (refresh, another device): follow it unless a press is still being saved
    if (busy.current || want.current !== null) return;
    cur.current = saved.current = !!favorite;
    setOn(!!favorite);
  }, [favorite, id]);
  const flush = useCallback(async () => {
    busy.current = true;
    try {
      while (want.current !== null) {
        const v = want.current;
        want.current = null;
        if (v === saved.current) continue;
        await source.setChannelFavorite(id, v);
        saved.current = v;
      }
      bump();
    } catch {
      want.current = null;
      cur.current = saved.current;
      setOn(saved.current);
      toast(`Couldn’t change favorites for ${name}`, 'err');
    } finally {
      busy.current = false;
    }
  }, [source, id, name, bump, toast]);
  const toggle = useCallback(() => {
    const v = !cur.current;
    cur.current = v;
    setOn(v);
    want.current = v;
    if (!busy.current) void flush();
  }, [flush]);
  return { on, toggle };
}

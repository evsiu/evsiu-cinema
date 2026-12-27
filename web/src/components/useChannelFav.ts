// One favourite switch for a live channel, shared by the guide's star, the Channels tiles and the play bar's star.
// It must work every time (14 Dec 2026, Edison): the star flips at once (no wait on the server), quick repeated presses end on what
// was pressed last (requests go one at a time and the last wish is the one that is sent), and a failed save puts the star back and
// says so. The list's own `favorite` takes over again once nothing is pending (another device, a refreshed guide): favSwitch.ts.
import { useCallback, useEffect, useRef, useState } from 'react';
import { useApp } from '../app/context';
import { FavSwitch } from './favSwitch';

export function useChannelFav(id: string, name: string, favorite: boolean | undefined): { on: boolean; toggle: () => void } {
  const { source, bump, toast } = useApp();
  const [on, setOn] = useState(!!favorite);
  const sw = useRef<{ id: string; s: FavSwitch } | null>(null);
  // another channel in the same place gets a switch of its own: the last one's pending press must not colour it
  if (sw.current?.id !== id) {
    sw.current?.s.dispose();
    const s: FavSwitch = new FavSwitch(!!favorite, (v) => { if (sw.current?.s === s) setOn(v); });
    sw.current = { id, s };
  }
  useEffect(() => { sw.current!.s.list(!!favorite); }, [favorite, id]);
  useEffect(() => () => sw.current?.s.dispose(), []);
  const toggle = useCallback(() => {
    sw.current!.s.press((v) => source.setChannelFavorite(id, v), bump, () => toast(`Couldn’t change favorites for ${name}`, 'err'));
  }, [source, id, name, bump, toast]);
  return { on, toggle };
}

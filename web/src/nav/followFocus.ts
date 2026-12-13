// A list whose focus keys are positions (`CHT-0`, `LPS-3`) can reorder under the ring: the 24 h guide replacing the 6 h one, a
// background refresh, a channel starred (favourites are listed first) or going dead. The ring then stayed on the same position, now a
// different item, and OK opened that one (13 Dec 2026, Edison: "sometimes clicking a live channel opens a different one").
// This moves the ring to wherever the item it was on went.
import { useEffect, useRef } from 'react';
import { doesFocusableExist, getCurrentFocusKey, setFocus } from './spatial';

/** the new position of the item that sat at `oldIndex` in `prev`, or -1 (unchanged, gone, or not that item) */
export function followedIndex(prev: readonly string[], next: readonly string[], oldIndex: number): number {
  const id = prev[oldIndex];
  if (id === undefined || next[oldIndex] === id) return -1;
  return next.indexOf(id);
}

export function useFocusFollowsItem(prefix: string, ids: readonly string[]): void {
  const prev = useRef(ids);
  useEffect(() => {
    const before = prev.current;
    prev.current = ids;
    if (before === ids) return;
    const cur = getCurrentFocusKey();
    if (!cur || !cur.startsWith(prefix)) return;
    const i = Number(cur.slice(prefix.length));
    if (!Number.isInteger(i)) return;
    const to = followedIndex(before, ids, i);
    if (to >= 0 && doesFocusableExist(`${prefix}${to}`)) setFocus(`${prefix}${to}`);
  }, [ids, prefix]);
}

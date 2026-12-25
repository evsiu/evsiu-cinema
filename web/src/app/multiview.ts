// What this visit chose for Multiview ("Add to Multiview" on a held channel or game). Kept for the tab only: a set of live games is about today.
import { multiviewMax, type MediaCaps } from '../../../shared/quality/caps';

const KEY = 'evsiu.mv.picks';

export function mvPicks(): string[] {
  try {
    const v = JSON.parse(sessionStorage.getItem(KEY) ?? '[]') as unknown;
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [];
  } catch {
    return [];
  }
}
export function saveMvPicks(ids: string[]): void {
  try {
    sessionStorage.setItem(KEY, JSON.stringify(ids));
  } catch {
    /* private mode */
  }
}
export const mvPath = (ids: string[]) => `/multiview?ids=${ids.map(encodeURIComponent).join(',')}`;

/** put a channel (or a recording) into Multiview; says what happened and offers to open it */
export function addToMultiview(id: string, name: string, caps: Pick<MediaCaps, 'cls' | 'tvEngine'>, toast: (text: string, kind?: 'ok' | 'info' | 'err', action?: { label: string; run: () => void; ms?: number }) => void, go: (path: string) => void): void {
  const max = multiviewMax(caps);
  const cur = mvPicks();
  const open = { label: 'Open Multiview', run: () => go(mvPath(mvPicks())) };
  if (cur.includes(id)) return toast(`${name} is already in Multiview`, 'info', open);
  if (cur.length >= max) return toast(`Multiview is full. This device plays ${max} at once: swap one there`, 'info', open);
  const next = [...cur, id];
  saveMvPicks(next);
  toast(next.length === 1 ? `${name} added. Add another to watch side by side` : `${name} added. ${next.length} in Multiview`, 'ok', open);
}

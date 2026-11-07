// Titles the person just took out of Up Next / Recently played / Ready to play. The three lists are one list for removal: taking a title out of any
// of them takes it out of all three (the server stores one marker for all). This keeps the card from flashing back from a snapshot that was read
// before the marker landed: it is hidden here at once and stays hidden for a couple of minutes, after which the server's answer decides.
import type { Row, TitleSummary } from '../../../shared/types';

export const LIST_ROW_IDS = ['upnext', 'continue', 'recent', 'ready'];
const TTL_MS = 120_000;
const gone = new Map<string, number>();

const keysOf = (t: Pick<TitleSummary, 'id' | 'kind' | 'tmdbId' | 'jellyfinId'>): string[] => {
  const k = [`id:${t.id}`];
  if (t.tmdbId) k.push(`tmdb:${t.kind === 'movie' ? 'movie' : 'show'}:${t.tmdbId}`);
  if (t.jellyfinId) k.push(`id:jf-${t.jellyfinId}`, `jf:${t.jellyfinId}`);
  return k;
};

export function markRemoved(t: TitleSummary, now = Date.now()): void {
  for (const k of keysOf(t)) gone.set(k, now);
}
export function unmarkRemoved(t: TitleSummary): void {
  for (const k of keysOf(t)) gone.delete(k);
}
export function isRemoved(t: TitleSummary, now = Date.now()): boolean {
  for (const k of keysOf(t)) {
    const at = gone.get(k);
    if (at === undefined) continue;
    if (now - at > TTL_MS) gone.delete(k);
    else return true;
  }
  return false;
}
/** the three list rows without what was just removed (a row left empty is dropped); every other row is returned as it came */
export function withoutRemoved(rows: Row[], now = Date.now()): Row[] {
  if (!gone.size) return rows;
  const out: Row[] = [];
  for (const r of rows) {
    if (!LIST_ROW_IDS.includes(r.id)) {
      out.push(r);
      continue;
    }
    const items = r.items.filter((i) => !isRemoved(i.title, now));
    if (items.length) out.push(items.length === r.items.length ? r : { ...r, items });
  }
  return out;
}
export const clearRemovedForTests = (): void => gone.clear();

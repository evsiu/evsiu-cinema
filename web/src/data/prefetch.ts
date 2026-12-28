// Title-detail prefetch on focus dwell (300 ms): by the time Enter is pressed the page data is usually in hand.
import type { CinemaSource, TitleDetail, TitleKind, TitleSummary } from '../../../shared/types';
import { pageKeys, peekTitle, rememberPage, warmChunk } from './pages';
import { prefetchTitleArt, prefetchTitleLogo, pressTitleArt } from '../components/titleArt';

const TTL = 60_000;
const cache = new Map<string, { p: Promise<TitleDetail>; at: number; v: number }>();
let version = 0;
let timer: ReturnType<typeof setTimeout> | undefined;

export function invalidateTitles(): void {
  version++;
}

/** drop one title's cached detail (a page refreshing its own availability; the rest of the cache stays) */
export function invalidateTitle(kind: TitleKind, id: string): void {
  cache.delete(`${kind}:${id}`);
}

export function getTitleCached(source: CinemaSource, kind: TitleKind, id: string): Promise<TitleDetail> {
  const key = `${kind}:${id}`;
  const hit = cache.get(key);
  if (hit && hit.v === version && Date.now() - hit.at < TTL) return hit.p;
  const p = source.getTitle(kind, id);
  const v = version;
  // resolved details also go to the page cache: a title opened after a dwell renders in the same frame
  p.then((d) => v === version && rememberPage(pageKeys.title(kind, id), d), () => cache.delete(key));
  cache.set(key, { p, at: Date.now(), v: version });
  if (cache.size > 60) cache.delete(cache.keys().next().value as string);
  return p;
}

/**
 * Call on every focus; only the title still focused after `ms` is fetched. The same dwell tells the BFF to put the
 * title's head + tail into the NAS's RAM head store and pre-compute its PlaybackInfo (so Play starts from RAM).
 */
export function dwellPrefetch(source: CinemaSource, kind: TitleKind, id: string, ms = 300, episodeId?: string): void {
  clearTimeout(timer);
  timer = setTimeout(() => {
    warmChunk('/title/');
    // batch 9: its backdrop too, at the width the title page will ask for (from the card's summary at once; an episode card has none: from the detail)
    const peek = peekTitle(kind, id);
    prefetchTitleArt(peek);
    getTitleCached(source, kind, id).then((d) => { if (!peek) prefetchTitleArt(d); prefetchTitleLogo(d); }, () => {});
    source.hintPlay?.(id, episodeId);
  }, ms);
}


/** a title card goes down: its page's code, details and big picture start now, about 0.1 s before the press opens it (a phone has no resting before a press) */
export function pressPrefetch(source: CinemaSource, kind: TitleKind, id: string, card?: TitleSummary): void {
  warmChunk('/title/', true);
  pressTitleArt(card ?? peekTitle(kind, id));
  void getTitleCached(source, kind, id).then((d) => prefetchTitleLogo(d), () => {});
}

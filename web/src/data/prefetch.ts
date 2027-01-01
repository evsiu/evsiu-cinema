// Title-detail prefetch on focus dwell (300 ms, the details alone sooner): by the time Enter is pressed the page data is usually in hand.
import type { CinemaSource, TitleDetail, TitleKind, TitleSummary } from '../../../shared/types';
import { pageKeys, peekTitle, rememberPage, warmChunk } from './pages';
import { prefetchTitleArt, prefetchTitleLogo, pressTitleArt } from '../components/titleArt';
import { busyNow, expected, keyIsUp, mayAsk, mayRead, stopWait, type Sign } from '../nav/intent';
import { linkSampler } from './link';

const TTL = 60_000;
const cache = new Map<string, { p: Promise<TitleDetail>; at: number; v: number; /** the answer, once it is in */ d?: TitleDetail }>();
let version = 0;
let timer: ReturnType<typeof setTimeout> | undefined;
let sooner: ReturnType<typeof setTimeout> | undefined;

export function invalidateTitles(): void {
  version++;
}

/** drop one title's cached detail (a page refreshing its own availability; the rest of the cache stays) */
export function invalidateTitle(kind: TitleKind, id: string): void {
  cache.delete(`${kind}:${id}`);
}

const held = (kind: TitleKind, id: string) => {
  const hit = cache.get(`${kind}:${id}`);
  return hit && hit.v === version && Date.now() - hit.at < TTL ? hit : undefined;
};

/** `guess`: nobody has pressed or pointed at it (the server and the line do everything else first) */
export function getTitleCached(source: CinemaSource, kind: TitleKind, id: string, guess = false): Promise<TitleDetail> {
  const key = `${kind}:${id}`;
  const hit = held(kind, id);
  if (hit) return hit.p;
  const p = guess ? source.getTitle(kind, id, true) : source.getTitle(kind, id);
  const v = version;
  const e: { p: Promise<TitleDetail>; at: number; v: number; d?: TitleDetail } = { p, at: Date.now(), v };
  // resolved details also go to the page cache: a title opened after a dwell renders in the same frame
  p.then((d) => {
    e.d = d;
    if (v === version) rememberPage(pageKeys.title(kind, id), d);
  }, () => cache.delete(key));
  cache.set(key, e);
  if (cache.size > 60) cache.delete(cache.keys().next().value as string);
  return p;
}

/**
 * Call on every focus; only the title still focused after `ms` is fetched. The same dwell tells the BFF to put the
 * title's head + tail into the NAS's RAM head store and pre-compute its PlaybackInfo (so Play starts from RAM).
 * Its details, a small answer, are asked for sooner: once the ring has rested longer than this person rests between two steps (nav/intent.ts).
 */
export function dwellPrefetch(source: CinemaSource, kind: TitleKind, id: string, ms = 300, episodeId?: string): void {
  clearTimeout(timer);
  clearTimeout(sooner);
  const stop = stopWait();
  if (stop < ms && !held(kind, id)) sooner = setTimeout(() => keyIsUp() && mayAsk('stop') && void getTitleCached(source, kind, id).catch(() => {}), stop);
  timer = setTimeout(() => {
    warmChunk('/title/');
    // batch 9: its backdrop too, at the width the title page will ask for, and its logo: the details' own ones, after the details (31 Dec 2026).
    // The card's picture is another file for a title that is not on the NAS: it was fetched here, the page then fetched its own, and on a line
    // away from home the two pictures held up the details as well
    getTitleCached(source, kind, id).then((d) => (prefetchTitleArt(d), prefetchTitleLogo(d)), () => {});
    source.hintPlay?.(id, episodeId);
  }, ms);
}

/** a title card goes down: its page's code, details and big picture start now, about 0.1 s before the press opens it (a phone has no resting before a press) */
export function pressPrefetch(source: CinemaSource, kind: TitleKind, id: string, card?: TitleSummary): void {
  const sign = expected();
  if (sign) return expectTitle(source, kind, id, sign);
  warmChunk('/title/');
  // with the details in hand the page opens on their picture, not on the card's; on a slow line their logo goes ahead of a big one: the page waits for
  // the logo, and the picture, 1-2 s away, would take its share of the line from the start (the page asks for it a moment later)
  const d = held(kind, id)?.d;
  pressTitleArt(d ?? card ?? peekTitle(kind, id), !!d?.logo && linkSampler.slow);
  void getTitleCached(source, kind, id).then((x) => prefetchTitleLogo(x), () => {});
}

/** not pressed yet, only likely to be: its details and its logo, and its picture where a mouse stands, on a line with room for it */
function expectTitle(source: CinemaSource, kind: TitleKind, id: string, sign: Sign): void {
  if (!held(kind, id) && !mayAsk(sign === 'rest' ? 'aim' : sign)) return;
  warmChunk('/title/');
  void getTitleCached(source, kind, id, sign === 'guess').then((d) => {
    // (with the details in hand the page waits for its logo only: away from home that was 0.2 s of looking at the old page, 1 Jan 2027)
    if (sign !== 'guess' || mayRead('guess', busyNow())) prefetchTitleLogo(d);
    if (sign === 'rest' && !linkSampler.slow && mayAsk('rest')) prefetchTitleArt(d);
  }, () => {});
}

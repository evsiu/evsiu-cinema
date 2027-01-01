// One coherent reveal per page (9 Dec 2026, "pages load in chunks: the logo pops up a bit after").
//
// A page used to come in as pieces: its text with the page's entry fade, the backdrop a moment later, the title logo last
// with its own 280 ms fade (on a title page the logo landed ~200-280 ms after everything else; the Home hero came in three steps).
//
// Now a NEW page whose eager art (backdrop, hero picture, title logo) is not decoded yet holds its entry animation at its first
// frame (invisible) until that art has decoded, for at most HOLD_MS, then the whole page fades in as one. Art that is already
// decoded (a peek's backdrop and logo, a dwell-prefetched title, a hero slide warmed ahead) needs no hold and paints at once.
// Art that misses the budget fades in on its own afterwards (art.tsx), as before.
//
// Cost: one class on the page element (no styles on html/body, no per-image animations added); a page whose art is warm is never held.

import { fastMode } from '../app/fast';
import { loadApart } from './apart';
import { fadeHoldMs, fadeWaiting, setRevealWaiter } from '../nav/pageFade';

/** the longest a page waits for its pictures before it shows anyway (first paint is never pushed past this) */
export const HOLD_MS = 380;
/** the Fire TV app (html.native-tv): pictures take longer to arrive and decode on a stick, and a page with no entry fade shows every late
 *  piece as a pop, so it waits a little longer for them (12 Dec 2026: the Home logo landed ~200-400 ms after the 380 ms budget) */
export const HOLD_TV_MS = 650;
/** wider than this, a title's picture takes a slow line 0.5-2.5 s: no page holds for it there (components/art.tsx) */
export const HEAVY_W = 1280;
/** Fast mode: only as long as a picture that is already here takes to decode, so it comes with its page. Nothing waits for the network */
export const HOLD_FAST_MS = 80;
const holdMs = (): number => (fastMode() ? HOLD_FAST_MS : typeof document !== 'undefined' && document.documentElement?.classList?.contains('native-tv') ? HOLD_TV_MS : HOLD_MS);

type Group = { page: HTMLElement; pending: Set<object>; timer: ReturnType<typeof setTimeout>; open: boolean; at: number };
const now = () => (typeof performance !== 'undefined' ? performance.now() : Date.now());
const groupOf = new WeakMap<object, Group>();
const seen = new WeakSet<HTMLElement>();
let batch: { token: object; el: HTMLElement }[] = [];
/** a page has been on screen since the last navigation: nothing may be hidden again until the next one (a page element that is replaced
 *  while its route is showing, e.g. cached data then fresh data, must not blink out) */
let shownSinceNav = false;

let lastPath: string | undefined;
/**
 * the app navigated (App's layout effect for each location): the next new page may hold its reveal. A location change that keeps the
 * pathname (a query or state replace, e.g. `?layout=` tidied away) is not a new page: what is showing must not be hidden again
 * (12 Dec 2026, Fire TV app: Home showed, went blank for half a second, then came back).
 */
export function navigated(pathname?: string): void {
  if (pathname !== undefined && pathname === lastPath) return;
  lastPath = pathname;
  shownSinceNav = false;
  deadline = 0;
  if (typeof requestAnimationFrame === 'undefined' || typeof document === 'undefined') return;
  // a page that showed without holding (no art to wait for) counts as shown once it has painted
  requestAnimationFrame(() => requestAnimationFrame(() => {
    if (document.querySelector('.page:not(.rv-hold)')) shownSinceNav = true;
  }));
}
let flushQueued = false;
/** one hold budget per navigation: a page that takes over from a held page (a title page replacing its unseen peek) only gets what is left */
let deadline = 0;

/** decoded picture URLs (as asked for: sized, WebP on TV): an Art mounting with one of these paints it in its first frame */
const decoded = new Set<string>();
export function noteDecoded(url: string | undefined): void {
  if (!url) return;
  if (decoded.has(url)) decoded.delete(url);
  decoded.add(url);
  if (decoded.size > 300) decoded.delete(decoded.values().next().value as string);
}
/** the banner's picture and logo as public/boot-hints.js asked for them, before the app's code was here: `ok` once decoded. main.tsx lets go of them
 *  when the start is over */
type LaunchArt = { url: string; im: HTMLImageElement; ok?: boolean };
export const atLaunch = (url: string | undefined): LaunchArt | undefined => (globalThis as { __evsiuArt?: LaunchArt[] }).__evsiuArt?.find((a) => a.url === url);
export const isDecoded = (url: string | undefined): boolean => !!url && (decoded.has(url) || !!atLaunch(url)?.ok);

/** keep a few warmed pictures referenced so their decoded bitmaps stay in the memory cache until the page that needs them mounts */
const kept: { url: string; ready: Promise<void> }[] = [];
/** fetch and decode a picture ahead of the page that will show it (a title's logo on a dwell, the Home hero's next slide, the big picture of the tab
 *  in focus). Resolves once it can be painted at once (or failed); null when it already can */
export function warmPicture(url: string | undefined): Promise<void> | null {
  if (!url || decoded.has(url) || typeof Image === 'undefined') return null;
  const on = kept.find((k) => k.url === url);
  if (on) return on.ready;
  if (aheadNow?.url === url) takeAhead();
  const im = new Image();
  im.decoding = 'async';
  const ready = new Promise<void>((res) => {
    const ok = () => {
      noteDecoded(url);
      res();
    };
    im.onload = () => (typeof im.decode === 'function' ? im.decode().then(ok, ok) : ok());
    im.onerror = () => res();
  });
  im.src = url;
  kept.push(Object.assign({ url, ready }, { im }));
  if (kept.length > 4) kept.shift();
  return ready;
}

/** fetch a picture for a page that may be opened later: into the browser's cache only, not decoded and not kept (a phone's memory).
 *  One at a time, and a press takes the line back (dropPictures), so a slow line never works on a page nobody opened. */
const fetchedAhead = new Set<string>();
const aheadLine: string[] = [];
let aheadNow: { url: string; im: HTMLImageElement; /** it loads in a frame of its own (art/apart.ts) */ drop?: () => void } | undefined;
function nextAhead(): void {
  const url = aheadNow ? undefined : aheadLine.shift();
  if (!url) return;
  if (decoded.has(url)) return nextAhead();
  const im = new Image();
  const mine: typeof aheadNow = (aheadNow = { url, im });
  const next = () => {
    if (aheadNow !== mine) return;
    aheadNow = undefined;
    nextAhead();
  };
  mine.drop = loadApart(url, {}, next, next);
  if (mine.drop) return;
  im.setAttribute('fetchpriority', 'low');
  im.onload = im.onerror = next;
  im.src = url;
}
export function fetchPicture(url: string | undefined): void {
  if (!url || decoded.has(url) || fetchedAhead.has(url) || typeof Image === 'undefined') return;
  if (fetchedAhead.size > 60) fetchedAhead.clear();
  fetchedAhead.add(url);
  aheadLine.push(url);
  nextAhead();
}
/** the page this picture was fetched for is opening: its own request joins the one under way, so leave that alone */
function takeAhead(): void {
  aheadNow?.drop?.();
  aheadNow = undefined;
}
/** something was pressed: stop fetching pictures for other pages */
function dropPictures(): void {
  for (const u of aheadLine.splice(0)) fetchedAhead.delete(u);
  const now = aheadNow;
  aheadNow = undefined;
  if (!now) return;
  fetchedAhead.delete(now.url);
  now.drop?.();
  now.im.onload = now.im.onerror = null;
  now.im.src = '';
}
// after the press's own handlers, which take the picture they need first
if (typeof window !== 'undefined') window.addEventListener('click', () => setTimeout(dropPictures), true);

/** the page and the parts of it with an entry animation of their own (the hero text rises) */
const parts = (page: HTMLElement): HTMLElement[] => [page, ...Array.from(page.querySelectorAll<HTMLElement>('.hero-content'))];

function release(g: Group): void {
  if (g.open) return;
  g.open = true;
  shownSinceNav = true;
  clearTimeout(g.timer);
  // a page that waited a while makes up for it with a shorter entry fade: the wait is not added to the time it takes to appear
  const quick = now() - g.at > 120;
  g.page.classList.remove('rv-hold');
  for (const el of parts(g.page)) {
    el.style.opacity = '';
    el.style.animationPlayState = '';
    if (quick) el.style.animationDuration = '180ms';
  }
  if (quick) g.page.classList.add('rv-quick');
  held.delete(g);
  if (!held.size) settle();
}

/** pages holding right now, and who waits for them all to show (nav/pageFade.ts captures the new screen then) */
const held = new Set<Group>();
let settlers: (() => void)[] = [];
function settle(): void {
  const s = settlers;
  settlers = [];
  for (const f of s) f();
}
/** resolves once no new page is holding its reveal (checked after this commit's pictures have registered) */
export function whenRevealed(): Promise<void> {
  return new Promise((res) => {
    queueMicrotask(() => {
      if (!held.size && !flushQueued) return res();
      settlers.push(res);
      if (flushQueued) queueMicrotask(() => !held.size && settle());
    });
  });
}
setRevealWaiter(whenRevealed);

/** a page counts as new while its entry animation has not started moving (it was mounted in this commit) */
function freshPage(page: HTMLElement): boolean {
  if (page.classList.contains('no-enter')) return false;
  // a page that comes in by the cross-fade (nav/pageFade.ts), also one replacing its skeleton while the fade waits: it has no
  // entry animation of its own (the fade adopts it before the screen is captured) and is new for this one check
  if (page.dataset?.pfFresh || (fadeWaiting() && !page.dataset?.pfSeen)) {
    if (page.dataset?.pfFresh) delete page.dataset.pfFresh;
    return true;
  }
  if (page.classList.contains('after-skeleton')) return false;
  const ga = (page as HTMLElement & { getAnimations?: () => { currentTime: number | null; playState: string }[] }).getAnimations;
  if (typeof ga !== 'function') return false;
  const own = ga.call(page);
  return own.length > 0 && own.every((a) => a.playState !== 'finished' && (a.currentTime ?? 0) < 34);
}

function flush(): void {
  flushQueued = false;
  const items = batch;
  batch = [];
  const groups = new Map<HTMLElement, Group>();
  for (const { token, el } of items) {
    if (!el.isConnected) continue;
    const page = el.closest<HTMLElement>('.page');
    if (!page) continue;
    let g = groups.get(page);
    if (!g) {
      if (seen.has(page)) continue;
      seen.add(page);
      if (shownSinceNav || !freshPage(page)) {
        shownSinceNav = true;
        continue;
      }
      // a page coming in by the cross-fade (nav/pageFade.ts) keeps the old screen up meanwhile: the fade's own budget, not the
      // longer Fire TV hold (that one is for a page that would otherwise show as a blank screen)
      const left = deadline ? deadline - now() : fadeWaiting() ? fadeHoldMs() : holdMs();
      if (!deadline) deadline = now() + left;
      if (left < 40) {
        shownSinceNav = true;
        continue;
      }
      page.classList.add('rv-hold');
      // inline on the page element itself (never html/body), so the hold costs no initial CSS: invisible, entry animation paused at its first frame
      for (const el of parts(page)) {
        el.style.opacity = '0';
        el.style.animationPlayState = 'paused';
      }
      g = { page, pending: new Set(), timer: setTimeout(() => release(g!), left), open: false, at: now() };
      groups.set(page, g);
      held.add(g);
    }
    g.pending.add(token);
    groupOf.set(token, g);
  }
  // every picture may have finished (or failed) between registering and this flush
  for (const g of groups.values()) if (!g.pending.size) release(g);
}

/**
 * An eager picture that is about to download: its page may hold its reveal for it. Call from a layout effect (the batch is
 * flushed in a microtask, after the commit's layout effects and before the frame is painted).
 */
export function holdReveal(token: object, el: HTMLElement | null): void {
  if (!el || typeof document === 'undefined') return;
  batch.push({ token, el });
  if (!flushQueued) {
    flushQueued = true;
    queueMicrotask(flush);
  }
}

/** the picture has decoded (or failed / unmounted). Returns true when its page was still held: it shows with the page, no fade of its own */
export function revealDone(token: object): boolean {
  const i = batch.findIndex((b) => b.token === token);
  if (i >= 0) {
    batch.splice(i, 1);
    return true;
  }
  const g = groupOf.get(token);
  if (!g) return false;
  groupOf.delete(token);
  const wasHeld = !g.open;
  g.pending.delete(token);
  if (!g.pending.size) release(g);
  return wasHeld;
}

/**
 * A held page is being replaced before it was ever shown (a title page's peek by the full page): its hold ends without counting as
 * shown, so the page that replaces it may hold for its own pictures, within what is left of the navigation's budget.
 */
export function handOver(token: object): void {
  const g = groupOf.get(token);
  if (!g) return;
  groupOf.delete(token);
  g.pending.delete(token);
  if (g.open) return;
  g.open = true;
  clearTimeout(g.timer);
  held.delete(g);
  // a cross-fade waiting for the new screen (nav/pageFade.ts) waits on: the page taking over registers its pictures in this same commit
  if (!held.size) queueMicrotask(() => (flushQueued ? queueMicrotask(() => !held.size && settle()) : !held.size && settle()));
}

/** the page this element belongs to is held right now (not shown yet) */
export function isHeld(el: Element | null): boolean {
  return !!el?.closest?.('.page')?.classList.contains('rv-hold');
}

/** measured logo widths, so a logo can be warmed at exactly the size its page will ask for */
/** the width a title page on this screen asked its big picture at (an upright phone's is cropped, so it can't be worked out beforehand) */
const TBW = 'evsiu.cinema.tbw';
const screenKey = () => `${window.innerWidth}x${window.innerHeight}${fastMode() ? 'f' : ''}`;
let titleArt: { key: string; w: number; /** the logo's */ l?: number } | undefined;
export function noteTitleArtWidth(w: number): void {
  noteTitleWidths({ w });
}
/** the same for its logo: the first title opened after a launch fetched it twice, once at a guessed 1600 px (31 Dec 2026) */
export function noteTitleLogoWidth(l: number): void {
  logoWidth.title = l;
  noteTitleWidths({ l });
}
function noteTitleWidths(now: { w?: number; l?: number }): void {
  const was = titleWidths();
  const next = { w: 0, ...was, ...now, key: screenKey() };
  if (was && was.w === next.w && was.l === next.l) return;
  titleArt = next;
  try {
    localStorage.setItem(TBW, JSON.stringify(titleArt));
  } catch {
    /* storage unavailable */
  }
}
function titleWidths(): typeof titleArt {
  try {
    titleArt ??= JSON.parse(localStorage.getItem(TBW) ?? 'null') ?? undefined;
  } catch {
    /* storage unavailable */
  }
  return titleArt?.key === screenKey() ? titleArt : undefined;
}
export const titleArtWidth = (): number | undefined => titleWidths()?.w || undefined;
export const titleLogoWidth = (): number | undefined => logoWidth.title || titleWidths()?.l;

export const logoWidth: { title: number; hero: number } = { title: 0, hero: 0 };

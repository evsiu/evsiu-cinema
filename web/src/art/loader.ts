// The app-wide image loading machinery: one LoadQueue (concurrency cap by device), one ScrollGate fed by a passive capture listener
// (every scroller in the app, rails included), and shared IntersectionObservers (one per scroller, not one per picture).
import { LoadQueue } from './loadQueue';
import { ScrollGate } from './scrollGate';
import { DecodedLru } from './lru';
import { RowPrefetcher } from './rowPrefetch';

const doc = typeof document !== 'undefined' ? document : undefined;
const ua = typeof navigator !== 'undefined' ? navigator.userAgent : '';
export const isTvClient = (): boolean => !!doc && (/\b(tv|tizen|webos|firetv|android-tv)\b/i.test(doc.documentElement.className + ' ' + ua) || doc.documentElement.classList.contains('layout-tv'));
/** low-RAM / slow-CPU box: a TV, or a device that says it has ≤ 2 GB / ≤ 4 cores */
export const isLowEnd = (): boolean => {
  const n = (typeof navigator !== 'undefined' ? navigator : {}) as { deviceMemory?: number; hardwareConcurrency?: number };
  return isTvClient() || (n.deviceMemory ?? 8) <= 2 || (n.hardwareConcurrency ?? 8) <= 4;
};

/** parallel image downloads: a TV's decoder/network is easily flooded (6); phones, tablets and browsers take 12 (HTTP/2 multiplexes them) */
// heldSlots: while a page is flung past, a few pictures that are on screen at that moment still load (re-checked when their turn comes),
// so what you are looking at mid-scroll is not blank until the page stops; a TV keeps it to 2 (its decoder is the bottleneck)
export const imageQueue = new LoadQueue({ max: isTvClient() ? 6 : 12, urgentExtra: 4, heldSlots: isTvClient() ? 2 : 4 });
export const scrollGate = new ScrollGate();
/** decoded pictures kept on low-RAM clients (a Fire Stick's renderer is killed when decoded bitmaps pile up) */
export const decodedLru = new DecodedLru<object>(isLowEnd() ? 160 : Infinity);

let typing = false;
let typingTimer: ReturnType<typeof setTimeout> | undefined;
/** how long after the last letter poster downloads stay held (a Fire TV keyboard press comes every ~150-300 ms while spelling a word) */
export const TYPING_HOLD_MS = 450;
/**
 * A letter was typed (Search): on a TV, hold poster downloads until typing pauses. Each letter swaps the results, and every swap
 * started ~150 posters downloading and decoding on the stick's GPU (10 Dec trace: 20-25 % late frames while typing); the tiles of the
 * word half typed are gone before their pictures land. Eager art and a couple of on-screen tiles (heldSlots) still load, and the rest
 * start as soon as typing pauses, so the final results look the same.
 */
export function noteTyping(): void {
  // TVs only: a phone's results are tapped, and pictures landing late under the finger shift the tile being tapped
  if (!isTvClient()) return;
  typing = true;
  imageQueue.hold(true);
  clearTimeout(typingTimer);
  typingTimer = setTimeout(() => {
    typing = false;
    imageQueue.hold(scrollGate.fast);
  }, TYPING_HOLD_MS);
}

let started = false;
let idleTimer: ReturnType<typeof setTimeout> | undefined;
/** feed the gate from every scroll in the document; hold the queue while the page is being flung past */
export function startScrollWatch(): void {
  if (started || !doc) return;
  started = true;
  let raf = 0;
  let lastNudge = 0;
  let target: EventTarget | null = null;
  const apply = (changed: boolean) => {
    if (changed) imageQueue.hold(scrollGate.fast || typing);
  };
  const read = () => {
    raf = 0;
    const el = target;
    target = null;
    if (!el) return;
    const t = performance.now();
    const isDoc = el === doc || el === doc.documentElement || el === doc.body;
    const sy = isDoc ? window.scrollY : (el as HTMLElement).scrollTop;
    const sx = isDoc ? window.scrollX : (el as HTMLElement).scrollLeft;
    const vh = isDoc ? window.innerHeight : (el as HTMLElement).clientHeight;
    const vw = isDoc ? window.innerWidth : (el as HTMLElement).clientWidth;
    // key the position per scroller: a rail's scrollLeft must not be compared with the page's
    const id = (el as { __sid?: number }).__sid ?? ((el as { __sid?: number }).__sid = ++sid);
    apply(scrollGate.sample('y', sy, vh, t, String(id)));
    apply(scrollGate.sample('x', sx, vw, t, String(id)));
    // held: pictures the page has scrolled onto may take one of the few held slots (a handful of layout reads, every 80 ms at most)
    if (imageQueue.isHeld && t - lastNudge > 80) { lastNudge = t; imageQueue.nudge(); }
    clearTimeout(idleTimer);
    idleTimer = setTimeout(() => apply(scrollGate.idle(performance.now())), 100);
  };
  let sid = 0;
  doc.addEventListener(
    'scroll',
    (e) => {
      target = e.target;
      if (!raf) raf = requestAnimationFrame(read);
    },
    { capture: true, passive: true },
  );
}

let synced = false;
/** the layout class is set after this module loads: once it says TV, take the TV's smaller download cap (called before a request is queued) */
export function syncQueueToLayout(): void {
  if (synced || !doc) return;
  if (doc.documentElement.classList.contains('layout-tv')) {
    synced = true;
    imageQueue.setMax(6);
  }
}

let rowStarted = false;
/** D-pad / keyboard focus moves prefetch the next row's pictures (art/rowPrefetch.ts): bounded, priority 3, held with the scroll gate */
export function startRowPrefetch(sized: (url: string, row: Element) => string): void {
  if (rowStarted || !doc || typeof window === 'undefined') return;
  rowStarted = true;
  const tv = isTvClient();
  const pf = new RowPrefetcher({
    queue: imageQueue,
    maxUrls: tv ? 4 : 8,
    backlog: tv ? 6 : 12,
    fast: () => scrollGate.fast || imageQueue.isHeld,
    size: sized,
    load: (url, done) => {
      const im = new Image();
      im.decoding = 'async';
      im.onload = im.onerror = () => done();
      im.src = url;
    },
  });
  let dir: 1 | -1 = 1;
  window.addEventListener('keydown', (e) => { if (e.key === 'ArrowDown') dir = 1; else if (e.key === 'ArrowUp') dir = -1; }, { capture: true, passive: true });
  doc.addEventListener('focusin', (e) => {
    // only a remote / keyboard moves focus this way (touch and mouse have no "next row"); the .kbd class is set by the first arrow key
    if (!doc.documentElement.classList.contains('kbd')) return;
    const el = e.target as Element | null;
    if (!el || !el.closest) return;
    syncQueueToLayout();
    pf.focusMoved(el, dir);
  }, { capture: true, passive: true });
}

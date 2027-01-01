// The big picture first (31 Dec 2026). On a phone away from home (8 Mbps) Home's tiles were there after 0.9 s and its big picture, which fills the
// screen, only after 3.5 s: it shared the line with a dozen posters nobody could see yet, the code of other pages and the banner's own trailer.
//
// While a page's big picture is on its way, the pictures outside the screen wait for it. On a line known to be slow, so do the few that are on the
// screen (13 KB each: they follow at once), and the work for later (other pages' code, other tabs, the trailer) starts after it. At home the
// picture takes a few ms, so nothing waits noticeably. It never holds for long: a finger, a key or a scroll ends it, and so does the clock.
import { linkSampler } from '../data/link';
import { imageQueue } from './loader';

/** the pictures on the screen wait at most this long for a big one that is slow or stuck, the others this long */
export const LEAD_SCREEN_MS = 2500;
export const LEAD_MAX_MS = 6000;

let lead: object | undefined;
let timers: ReturnType<typeof setTimeout>[] = [];
let waiting: (() => void)[] = [];
const INPUT = ['scroll', 'wheel', 'keydown', 'touchmove'] as const;
const opts: AddEventListenerOptions = { capture: true, passive: true };

function end(): void {
  if (!lead) return;
  lead = undefined;
  timers.forEach(clearTimeout);
  for (const t of INPUT) window.removeEventListener(t, end, opts);
  imageQueue.upTo(9);
  const go = waiting;
  waiting = [];
  for (const f of go) f();
}

/** this picture (any token) is the page's big one and starts loading now */
export function takeLead(token: object): void {
  if (lead) end();
  lead = token;
  imageQueue.upTo(linkSampler.slow ? 0 : 1);
  timers = [setTimeout(() => imageQueue.upTo(1), LEAD_SCREEN_MS), setTimeout(end, LEAD_MAX_MS)];
  for (const t of INPUT) window.addEventListener(t, end, opts);
}
/** it is in, it failed, or its page is gone */
export function endLead(token: object): void {
  if (lead === token) end();
}
/** a big picture is on its way: work for later waits */
export const leading = (): boolean => !!lead;
/** runs `f` now, or once the big picture is in (at the latest after LEAD_MAX_MS) */
export function afterLead(f: () => void): void {
  if (lead) waiting.push(f);
  else f();
}

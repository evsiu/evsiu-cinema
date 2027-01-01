// Page and tab switches cross-fade (11 Dec 2026, "switching tabs is too flickery, add fade in and out").
//
// Before: the old page vanished in the frame the new route committed, the new page then faded in from nothing (and a page
// waiting for its pictures, art/reveal.ts, stayed invisible for up to 380 ms first), so every switch dipped to the bare
// backdrop: content, blank, content. In-page tabs (My List / Sports views, league tabs, filters) swapped with a hard cut.
//
// Now every switch is ONE cross-fade, old out while new in, done by the browser's View Transitions (Chromium 111+, so the
// Fire TV WebView, Chrome, Edge; Safari 18+; Firefox 144+): the old screen stays up (as a picture) until the new page has
// committed and its eager pictures have decoded (the reveal hold), then the two dissolve into each other. Only the root is
// captured (no named parts: a named part loses its Liquid Glass backdrop blur while it animates), so pixels that are the
// same on both sides (the top bar, the backdrop) do not move at all. The page's own entry fade is switched off for a page
// that comes in this way, so nothing fades twice.
//
// Where View Transitions don't exist (Tizen 6.5 = Chromium 85, older webOS, Safari < 18) nothing changes: the page's own
// entry fade, as before. Skipped: the player (video must never freeze or blend), a poster zoom that is its own transition
// (nav/flip.ts), a hidden tab, and a switch that starts while one is already running (rapid presses stay live).
//
// Cost: two full-screen textures composited for ~a quarter second; no DOM is copied, no layout. The old page is frozen for
// at most WAIT_MS while the new one gets ready (it used to be blank for that time).

import { flushSync } from 'react-dom';
import { fastMode } from '../app/fast';
import { passPresses } from './fadePress';
import { markPressed } from './swapMark';

/** the longest the old screen is held while the new page commits and decodes its pictures (reveal's HOLD_MS + a frame) */
export const WAIT_MS = 420;
/** the same after a switch that has already waited its whole PREP_MS for the page's first answer (a slow line): what is missing now won't be here in a
 *  moment either. The two waits together were 0.75 s of looking at the old page (1 Jan 2027); its pictures ease in on it instead */
export const LATE_WAIT_MS = 200;
/** of that, the longest the fade waits for a page to leave its loading placeholders (it then fades to the placeholders) */
export const SKELETON_WAIT_MS = 120;

type VT = { finished: Promise<void>; updateCallbackDone: Promise<void>; skipTransition: () => void };
type StartVT = (cb: () => Promise<void> | void) => VT;

const doc = (): (Document & { startViewTransition?: StartVT }) | null => (typeof document === 'undefined' ? null : document);

/** View Transitions exist here (feature test; Chromium 85 / Safari < 18 answer no) */
export function fadeSupported(): boolean {
  const d = doc();
  return !!d && typeof d.startViewTransition === 'function';
}

/** the tab of the top bar a path belongs to (null: a page with no tab of its own, a title, Settings) */
const TAB = /^\/(search|movies|shows|sports|live|mylist|downloads)(?=\/|$)/;
export const tabOf = (p: string): string | null => (p === '/' ? '/' : (TAB.exec(p)?.[0] ?? null));
/**
 * The bar goes first (TVs 23 Dec 2026, every device 24 Dec, Edison: "moving on top tab theres still lag in its own animation"). The browser draws nothing
 * while a transition builds the new page (0.03 s on a computer, 0.1 to 0.35 s on phones and TVs), so an underline still on its way stopped there and
 * then jumped. Now it finishes its slide (zl-black-glass.css: SLIDE_MS and the frame the browser takes to start) with the old page still up, and only then the page changes.
 * Only from tab to tab: any other page has nothing to slide and is not kept waiting. A phone's bar is at the bottom and has no underline.
 */
const barFirst = (from: string, to: string): boolean => {
  const a = tabOf(from), b = tabOf(to);
  return !!a && !!b && a !== b && !(typeof matchMedia !== 'undefined' && matchMedia('(max-width: 760px)').matches);
};
export const SLIDE_MS = 110;
/** the longest a busy screen may take to draw the pressed tab before the page is built anyway */
export const SLIDE_MAX_MS = 600;
/** resolves once the underline has slid: counted from the first frame that shows the pressed tab, not from the press. On a slow or busy screen that
 *  frame can come later than the whole slide takes, and the page was then built with the underline still on the old tab (24 Dec 2026, CI) */
function slid(): Promise<void> {
  return new Promise((res) => {
    const cap = setTimeout(res, SLIDE_MAX_MS);
    const go = (ms: number) => setTimeout(() => (clearTimeout(cap), res()), ms);
    if (typeof requestAnimationFrame === 'undefined') go(SLIDE_MS);
    // the first callback runs before the frame with the pressed tab is drawn, the second one after it
    else requestAnimationFrame(() => requestAnimationFrame(() => go(SLIDE_MS - 16)));
  });
}
/** a 4K TV box (the Zidoo): blending two full 3840 x 2160 pictures on every frame is too much, so a page changes in one step there. It still runs as a
 *  transition (without a fade, styles/glass-baked.css), so the old page shows until the new one's pictures are in; an in-page switch is applied at once */
const noBlend = (): boolean => !!doc()?.documentElement?.classList?.contains('glass-baked');

let running = false;
/** a page switch is waiting for its new screen: a page that mounts now comes in by the cross-fade (art/reveal.ts asks) */
let waiting = false;
export const fadeWaiting = (): boolean => waiting;
let waitMs = WAIT_MS;
/** how long a page coming in by this fade may hold for its pictures: it has to be showing when the fade's wait ends */
export const fadeHoldMs = (): number => waitMs - 40;

/** a page still on its first-visit loading skeleton (data not cached yet): worth waiting for within the budget, so the
 *  fade goes to the real page and not to grey boxes that then fade again */
const SKELETON = '#main .page[aria-busy="true"], #main .sx-skel-grid';

/** pages on screen now come in by the cross-fade: no entry fade of their own, and the reveal may still hold them for their pictures */
function adopt(d: Document): void {
  d.querySelectorAll<HTMLElement>('#main .page').forEach((p) => {
    if (p.dataset.pfSeen) return;
    p.dataset.pfSeen = '1';
    p.style.animation = 'none';
    p.dataset.pfFresh = '1';
  });
}

/** resolves when no page is on its loading skeleton (checked every 30 ms; the caller's budget bounds it) */
function loaded(d: Document): Promise<void> {
  return new Promise((res) => {
    const check = () => {
      if (!waiting) return res();
      adopt(d);
      if (!d.querySelector(SKELETON)) return res();
      setTimeout(check, 30);
    };
    check();
  });
}
let commitWaiter: (() => void) | null = null;
let readyWaiter: (() => Promise<void>) | null = null;

/** a cross-fade may run now (supported, the tab is visible, no other one running, the player isn't involved) */
function allowed(): boolean {
  const d = doc();
  if (!d || !fadeSupported() || running || d.hidden || fastMode()) return false;
  // a poster zoom (nav/flip.ts) is already the transition
  if (d.querySelector('.flip-ghost')) return false;
  return true;
}

const isPlayer = (p: string): boolean => p.startsWith('/play');

/** the pure rule for a location change: does it cross-fade? (exported for tests) */
export function fadesBetween(from: string, to: string, zoomBack = false): boolean {
  if (isPlayer(from) || isPlayer(to) || zoomBack) return false;
  // a query-only change (search typing, a filter) is not a page switch; an in-page view switch fades through fadeSwap
  return from !== to;
}

/** the transition's update is running: a location change made by it (an in-page view kept in the URL) is waited for */
let inUpdate = false;
let navInUpdate = false;

function start(update: () => void, waitForPage: boolean, stale: () => boolean = () => false, wait = WAIT_MS): void {
  const d = doc()!;
  running = true;
  waitMs = wait;
  let applied = false;
  const apply = () => {
    if (applied) return;
    applied = true;
    // the browser calls back a moment after it was asked: Back pressed in that gap is already on screen, and this older
    // page must not be put over it (the address said one page, the screen showed another; 23 Dec 2026)
    if (stale()) return;
    // (the new tab stays marked until the new route is on screen, fadeCommitted: cleared here, the bar went back to the old tab for one render)
    update();
  };
  // a transition the browser skips before calling back must still apply the change: a safety timer does it
  const safety = setTimeout(apply, 1000);
  let vt: VT;
  try {
    vt = d.startViewTransition!(async () => {
      clearTimeout(safety);
      if (stale()) return apply();
      const committed = new Promise<void>((res) => (commitWaiter = res));
      inUpdate = true;
      navInUpdate = false;
      try {
        if (waitForPage) apply();
        else flushSync(apply);
      } finally {
        inUpdate = false;
      }
      if (waitForPage || navInUpdate) {
        // the new screen is captured once the route is on it, past its skeleton, with its pictures in (or the budget ran out)
        waiting = waitForPage;
        await Promise.race([
          committed.then(async () => {
            if (!waitForPage) return;
            // a page still on placeholders gets a short look only: the screen is frozen meanwhile, and what is still loading now is slow
            // secondary data (the code and first answer were fetched before the fade, with the screen live). Live 13 Dec: Sports'
            // scoreboards took 1.3-2.2 s from their sources and the fade sat frozen for its whole 420 ms budget on the skeleton
            await Promise.race([loaded(d), new Promise<void>((res) => setTimeout(res, SKELETON_WAIT_MS))]);
            await readyWaiter?.();
          }),
          new Promise<void>((res) => setTimeout(res, wait)),
        ]);
        waiting = false;
      }
      commitWaiter = null;
      // (a route that sends on to another address never commits the one that was pressed)
      if (waitForPage) setTimeout(() => !stale() && setPending(null), 1000);
      // a page that didn't hold keeps no mark (a picture mounting on it later must not hide it again)
      d.querySelectorAll<HTMLElement>('[data-pf-fresh]').forEach((p) => delete p.dataset.pfFresh);
    });
  } catch {
    clearTimeout(safety);
    running = false;
    apply();
    return;
  }
  const unwatch = passPresses(d, () => vt.skipTransition());
  const done = () => {
    running = false;
    commitWaiter = null;
    unwatch();
  };
  vt.finished.then(done, done);
  vt.updateCallbackDone.catch(() => apply());
}

/**
 * Router hook: a location change about to be applied. Cross-fades it when it should and returns true (the change is applied
 * by the transition), else returns false and the caller applies it as before.
 */
export function fadeLocation(from: string, to: string, update: () => void, zoomBack = false, state: unknown = null): boolean {
  if (inUpdate) navInUpdate = true;
  // a newer location replaces one still getting ready (only the latest is applied: the router jumps to it)
  const token = ++prepToken;
  if (fastMode() && fadesBetween(from, to)) return switchNow(token, from, to, update, state);
  if (!allowed() || !fadesBetween(from, to, zoomBack)) {
    setPending(null);
    return false;
  }
  const needs = prepare?.(to, from) ?? null;
  const bar = barFirst(from, to);
  if (!needs && !bar) {
    // the new tab is marked in the same frame, not after the page is built (a phone's bar)
    pendingState = state;
    setPending(tabOf(from) && tabOf(to) ? to : null);
    start(update, true, () => token !== prepToken);
    return true;
  }
  // the new page's code / first answer is still coming: the screen stays live meanwhile (the top bar marks the new tab at once,
  // its underline slides), and the transition starts once it is in, so the frozen part of the switch is only drawing the page
  pendingState = state;
  setPending(to);
  let here = !needs;
  const come = () => void (here = true);
  void needs?.then(come, come);
  const ready = needs && Promise.race([needs, new Promise<void>((res) => setTimeout(res, PREP_MS))]);
  const slide = bar ? slid() : null; // (after the mark: its first frame is the one that shows it)
  void Promise.all([ready, slide]).then(() => {
    if (token !== prepToken) return;
    if (allowed()) start(update, true, () => token !== prepToken, here ? WAIT_MS : LATE_WAIT_MS);
    else {
      setPending(null);
      update();
    }
  });
  return true;
}

/** Fast mode: no fade and no slide to wait for. The pressed tab is marked in the next frame and the page follows in the one after it; a page whose code or
 *  first answer is still on its way gets FAST_PREP_MS, so what is nearly here doesn't come in as grey boxes first */
export const FAST_PREP_MS = 90;
function switchNow(token: number, from: string, to: string, update: () => void, state: unknown): boolean {
  const needs = prepare?.(to, from) ?? null;
  const tab = !!tabOf(from) && !!tabOf(to) && !doc()?.hidden; // (a hidden tab draws no frame to wait for)
  if (!needs && !tab) {
    setPending(null);
    return false;
  }
  pendingState = state;
  setPending(to);
  const marked = tab ? new Promise<void>((res) => requestAnimationFrame(() => setTimeout(res, 0))) : null;
  const ready = needs && Promise.race([needs, new Promise<void>((res) => setTimeout(res, FAST_PREP_MS))]);
  void Promise.all([marked, ready]).then(() => token === prepToken && update());
  return true;
}

/** the longest a switch waits, with the screen live, for the new page's code and first answer before the cross-fade starts anyway
 *  (the page then shows its loading state inside the fade's own wait, WAIT_MS) */
export const PREP_MS = 320;
let prepToken = 0;
let prepare: ((to: string, from: string) => Promise<unknown> | null) | null = null;
/** set by the app: what a path still needs before its page can draw (data/pages.ts readyPage) */
export function setFadePrepare(fn: ((to: string, from: string) => Promise<unknown> | null) | null): void {
  prepare = fn;
}

/** the path a switch is heading to while its page gets ready (the top bar marks that tab already); null when none */
let pending: string | null = null;
const pendingSubs = new Set<() => void>();
function setPending(p: string | null): void {
  if (pending === p) return;
  pending = p;
  pendingSubs.forEach((f) => f());
}
let pendingState: unknown = null;
export const fadePending = (): string | null => pending;
/** where the history already is while a switch waits (its path and router state); null when none */
export const fadePendingLocation = (): { pathname: string; state: unknown } | null => (pending === null ? null : { pathname: pending, state: pendingState });
export function subscribePending(f: () => void): () => void {
  pendingSubs.add(f);
  return () => void pendingSubs.delete(f);
}

/** App's layout effect for each location: the new route is on screen. Pages mounted in it come in by the cross-fade, not their own entry fade */
export function fadeCommitted(path?: string): void {
  if (path === undefined || path === pending) setPending(null);
  if (!commitWaiter || typeof document === 'undefined') return;
  if (waiting) adopt(document);
  const res = commitWaiter;
  commitWaiter = null;
  res();
}

/** set by art/reveal.ts: resolves once the new page's held pictures have decoded (or its hold ran out) */
export function setRevealWaiter(fn: () => Promise<void>): void {
  readyWaiter = fn;
}

/**
 * An in-page view switch (a tab, a segment, a filter that swaps the content): cross-fades the change where supported,
 * otherwise applies it at once. `update` runs synchronously inside the transition (flushSync); a URL change it makes (search
 * params) is waited for until its route commits.
 */
export function fadeSwap(update: () => void): void {
  // a switch still waiting for its frame goes first: presses are applied in order
  late?.();
  const unmark = markPressed();
  const apply = () => {
    unmark?.();
    update();
  };
  if (!noBlend() && allowed()) return start(apply, false);
  if (!unmark) return update();
  // no fade here (the Zidoo, an old TV browser): the mark gets a frame of its own before the page is built
  const run = () => {
    if (late !== run) return;
    late = null;
    apply();
  };
  late = run;
  requestAnimationFrame(() => setTimeout(run, 0));
}
let late: (() => void) | null = null;

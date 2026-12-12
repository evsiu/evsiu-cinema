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

/** the longest the old screen is held while the new page commits and decodes its pictures (reveal's HOLD_MS + a frame) */
export const WAIT_MS = 420;
/** the Fire TV app's reveal may hold longer (art/reveal.ts HOLD_TV_MS 650): the old screen is kept up for it, not faded to a blank page */
const WAIT_TV_MS = 690;
const waitMs = (): number =>
  typeof document !== 'undefined' && document.documentElement.classList.contains('native-tv') ? WAIT_TV_MS : WAIT_MS;

type VT = { finished: Promise<void>; updateCallbackDone: Promise<void>; skipTransition: () => void };
type StartVT = (cb: () => Promise<void> | void) => VT;

const doc = (): (Document & { startViewTransition?: StartVT }) | null => (typeof document === 'undefined' ? null : document);

/** View Transitions exist here (feature test; Chromium 85 / Safari < 18 answer no) */
export function fadeSupported(): boolean {
  const d = doc();
  return !!d && typeof d.startViewTransition === 'function';
}

let running = false;
/** a page switch is waiting for its new screen: a page that mounts now comes in by the cross-fade (art/reveal.ts asks) */
let waiting = false;
export const fadeWaiting = (): boolean => waiting;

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
  if (!d || !fadeSupported() || running || d.hidden) return false;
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

function start(update: () => void, waitForPage: boolean): void {
  const d = doc()!;
  running = true;
  let applied = false;
  const apply = () => {
    if (applied) return;
    applied = true;
    update();
  };
  // a transition the browser skips before calling back must still apply the change: a safety timer does it
  const safety = setTimeout(apply, 1000);
  let vt: VT;
  try {
    vt = d.startViewTransition!(async () => {
      clearTimeout(safety);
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
            await loaded(d);
            await readyWaiter?.();
          }),
          new Promise<void>((res) => setTimeout(res, waitMs())),
        ]);
        waiting = false;
      }
      commitWaiter = null;
      // a page that didn't hold keeps no mark (a picture mounting on it later must not hide it again)
      d.querySelectorAll<HTMLElement>('[data-pf-fresh]').forEach((p) => delete p.dataset.pfFresh);
    });
  } catch {
    clearTimeout(safety);
    running = false;
    apply();
    return;
  }
  const done = () => {
    running = false;
    commitWaiter = null;
  };
  vt.finished.then(done, done);
  vt.updateCallbackDone.catch(() => apply());
}

/**
 * Router hook: a location change about to be applied. Cross-fades it when it should and returns true (the change is applied
 * by the transition), else returns false and the caller applies it as before.
 */
export function fadeLocation(from: string, to: string, update: () => void, zoomBack = false): boolean {
  if (inUpdate) navInUpdate = true;
  if (!allowed() || !fadesBetween(from, to, zoomBack)) return false;
  start(update, true);
  return true;
}

/** App's layout effect for each location: the new route is on screen. Pages mounted in it come in by the cross-fade, not their own entry fade */
export function fadeCommitted(): void {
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
  if (!allowed()) return update();
  start(update, false);
}

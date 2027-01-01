// D-pad / arrow-key navigation on top of @noriginmedia/norigin-spatial-navigation.
import {
  FocusContext, init, setFocus as engineSetFocus, setKeyMap, getCurrentFocusKey, doesFocusableExist, useFocusable, type UseFocusableConfig,
} from '@noriginmedia/norigin-spatial-navigation';
import React, { createElement, useEffect, useLayoutEffect, useRef, type CSSProperties, type ReactNode } from 'react';
import { scrollTo as animateScroll } from './scrollAnim';
import { focusKick } from './focusfx';
import { aheadOf } from '../data/pages';
import { installIntent, noteOpens } from './intent';
import { OPPOSITE, pickFirst, pickNext, type Box, type Cand, type Dir } from './dpad';
import { dirOfKey, isBackKey, isSelectKey } from './keys';
import { installStrayGuard, noteOk, noteOkUp, pressGuard } from './okPress';
import { auditOk, installOkAudit, notePressed } from './okAudit';
import { inputIsTouch, railRevealLeft } from './railReveal';
import { noteFocus } from './restore';
import { TOAST_KEY, toastTakesDown } from './toastKey';
import { installTabKey } from './tabKey';
import { noteControl } from './swapMark';
import './perfProbe';

/** the engine's records of controls whose measure on being added has been skipped */
const measuredOnce = new WeakSet<object>();
let inited = false;
export function initSpatialNav(): void {
  if (inited) return;
  inited = true;
  const html = document.documentElement;
  const isTV = /Tizen|Web0S|SMART-TV|SmartTV|AFT|BRAVIA|evsiuCinemaTV/i.test(navigator.userAgent);
  installTabKey(isTV, (key) => setFocus(key)); // first: its Enter rule comes before every other key handler
  // DOM focus (for screen readers / TV accessibility services) is moved by Focusable right after the frame that shows
  // the new focus ring, not inside the key handler: element.focus() there forced a synchronous React flush + style
  // recalc before the frame (≈ 7 ms of the 4×-throttled key→paint p95).
  init({
    shouldFocusDOMNode: false, throttle: 0, throttleKeypresses: false, useGetBoundingClientRect: true,
    // round 10 (TV audit): measure every focusable at its layout size around its on-screen centre. The focused
    // element's own scale (1.06–1.10) made its rectangle overlap its neighbour, which then wasn't "to the right" any
    // more: Right from Get never reached Play, "H" on the search keyboard was unreachable.
    // The engine also measures every control the moment it is added, while the page is still being put together: the first of them made the browser lay
    // out a page that was not finished (about a tenth of a tab switch, 24 Dec 2026). Nothing reads that first measure: the engine measures
    // again when a control takes the focus or a section picks its child, and the arrows use their own (collect). So the first one is left out.
    layoutAdapter: {
      measureLayout: async (component: { node: HTMLElement; layout: unknown }) => {
        if (!measuredOnce.has(component)) {
          measuredOnce.add(component);
          return component.layout;
        }
        return { ...layoutRect(component.node), node: component.node };
      },
      // The engine marks the control that takes the focus (data-focused) at once, ahead of React, but takes the mark off again only when it moves
      // the DOM focus too (off here). React then had to: when the focus moved on before React had drawn the first mark (an arrow pressed just as
      // a page put its focus down), React knew of nothing to remove and two controls stayed lit for good. So the mark goes the way it came.
      blurNode: (component: { node?: HTMLElement | null }) => component.node?.removeAttribute?.('data-focused'),
    } as never,
  });
  // Arrow keys are routed by nav/dpad.ts (flat geometry over every focusable in the nearest focus boundary) instead of the
  // engine's sibling-section scoring, which jumped rows / skipped in-line neighbours (docs/dpad-navigation.md). The engine keeps
  // Enter, focus keys, setFocus and the lastFocusedChild bookkeeping.
  // Enter: 13 / 'Enter', plus Android's DPAD_CENTER (23) for a shell that forwards the raw code
  setKeyMap({ left: [], right: [], up: [], down: [], enter: [13, 'Enter', 23] });
  window.addEventListener('keydown', onArrowKey);
  // OK presses where the person's arrows lead. Arrow presses still waiting for their frame (the governor below) are made first, right
  // now, so OK never lands on a control the ring only passed through (9 Dec, Fire TV: Up + Right to Settings, then OK while the stick was
  // busy, dropped the waiting moves and started the hero title instead). And the press is noted so the click a TV web view may send for
  // the same OK (to the DOM-focused element, which follows the ring a frame later) cannot press a different control (see pressGuard).
  window.addEventListener('keydown', (e) => {
    if (e.repeat || !isSelectKey(e)) return;
    flushPending();
    noteOk();
    auditOk();
  }, true);
  // ...and when it comes up: a web view that sends its click on release (a press held past the echo window) is still recognised, and a
  // key-made click that lands anywhere but the ring's control after an OK is dropped (okPress installStrayGuard, 9 Dec 2026)
  window.addEventListener('keyup', (e) => {
    if (isSelectKey(e)) noteOkUp();
  }, true);
  installStrayGuard();
  installOkAudit();
  installIntent();
  // OK held down: Android repeats the key (~every 50 ms after ~0.5 s) and the engine presses the focused control on every keydown, so a held OK
  // toggled a setting back and forth, added a title to My List and removed it, pushed the player route twice. Only the first keydown of a press
  // counts. (The player owns its own keys and may use a held OK; it keeps every repeat. Text fields keep theirs too.)
  window.addEventListener('keydown', (e) => {
    if (!e.repeat || !isSelectKey(e) || /^\/play\b/.test(location.pathname)) return;
    const t = e.target as HTMLElement | null;
    if (t && (t instanceof HTMLInputElement || t instanceof HTMLTextAreaElement || t.isContentEditable)) return;
    e.preventDefault();
    e.stopImmediatePropagation();
  }, true);
  // Show focus rings only once a remote/keyboard is used; pointer/touch hides them again.
  if (isTV) html.classList.add('kbd', 'tv');
  window.addEventListener('keydown', (e) => {
    if (e.key.startsWith('Arrow') || e.key === 'Enter' || e.key === 'Tab') html.classList.add('kbd');
  }, true);
  window.addEventListener('pointerdown', () => !isTV && html.classList.remove('kbd'), true);
  // a mouse that really moves takes over again (hover comes back, the ring goes): in kbd mode :hover styles are off (postcss-compat gateHover),
  // so without this a desktop user who pressed an arrow once would get no hover feedback until a click. A resting mouse (a page scrolling under
  // it fires pointermove with no movement) and a few px of jitter don't count.
  let moved = 0;
  window.addEventListener('keydown', () => void (moved = 0), true);
  window.addEventListener('pointermove', (e) => {
    if (isTV || e.pointerType !== 'mouse' || !html.classList.contains('kbd')) return;
    moved += Math.abs(e.movementX) + Math.abs(e.movementY);
    if (moved > 24) html.classList.remove('kbd');
  }, true);
  // a TV's pointer (LG's Magic Remote, an air mouse) moves the ring: hover styles are off on a TV, so pointing at a tile showed nothing until it
  // was clicked. What it points at becomes the ring's control, without a scroll (the row would run away under the pointer), and an arrow
  // pressed next starts from there. A page scrolling under a pointer that rests moves nothing.
  if (isTV) window.addEventListener('pointermove', (e) => {
    if (e.pointerType !== 'mouse' || !(e.movementX || e.movementY)) return;
    const at = (e.target as Element | null)?.closest?.('[data-fk]');
    if (at && !at.closest('[data-nofocus]')) syncRingToPointer(at.getAttribute('data-fk') ?? undefined);
  }, { capture: true, passive: true });
  // round 10 (TV audit): typing in a text field — OK / Enter submits its form, ←/→ move the caret — never reach the
  // D-pad engine (it listens on window). Before, OK in the password sheet re-pressed the profile tile behind it and
  // cleared the field, so a password profile couldn't sign in with a remote. ↑/↓ still leave the field.
  document.addEventListener('keydown', (e) => {
    const t = e.target as HTMLElement | null;
    if (!t || !(t instanceof HTMLInputElement || t instanceof HTMLTextAreaElement) || t.type === 'checkbox' || t.type === 'radio' || t.type === 'range') return;
    if (e.key === 'Enter' || e.key === 'ArrowLeft' || e.key === 'ArrowRight') e.stopPropagation();
  });
}

export { getCurrentFocusKey, doesFocusableExist };

/** the sections' elements by focus key: a page that answers an arrow with setFocus('<section>') lands on the section's child that
 * lies in that direction from where the press started, not on the child the section remembers (that jumped columns) */
const sectionEls = new Map<string, HTMLElement>();
let arrowCtx: { el: HTMLElement; dir: Dir } | null = null;

export function setFocus(key: string, details?: Parameters<typeof engineSetFocus>[1]): void {
  const sec = arrowCtx ? sectionEls.get(key) : undefined;
  if (arrowCtx && sec) {
    const { el, dir } = arrowCtx;
    const r = layoutRect(el);
    const to = pickNext({ l: r.left, t: r.top, r: r.left + r.width, b: r.top + r.height }, dir, collect(sec, el).cands, { viewportW: window.innerWidth });
    if (to) {
      engineSetFocus(to, details);
      return;
    }
  }
  engineSetFocus(key, details);
}

// ---- arrow routing (nav/dpad.ts picks the target; this is the DOM side) ----
const arrowFns = new Map<string, ((dir: Dir) => boolean | void) & { own?: () => boolean }>();
/** the last move, for "back the way you came" (the remembered column is only a tiebreak) */
let lastArrowAt = -1e9;
/** A press that waited this long for a busy screen before it was made is "queued": the person pressed while the screen lagged behind. */
const QUEUED_MS = 250;
/** Whether the arrow press being handled is a fresh one: a distinct press made at once (or after a short wait), not an auto-repeat of a held key
 *  and not a press that sat in the queue while a slow screen caught up. Held and queued presses never leave a region by its edge (the guide's
 *  edges, the page's first row up to the top bar): on the Fire TV (10 Dec 2026, 0.6-0.9 s per key on Live) presses queued while the guide
 *  lagged ran out of the guide's top and on through the header to the top bar. One more press, once the screen has caught up, leaves. */
let pressFresh = true;
export const arrowPressFresh = (): boolean => pressFresh;
/** `caret`: what had DOM focus when the arrow was pressed (a field entered after that keeps it, see focusDomAfterPaint) */
let lastMove: { from: string; to: string; dir: Dir; caret: Element | null } | null = null;

function elementOf(key: string): HTMLElement | null {
  return document.querySelector(`[data-fk="${key.replace(/["\\]/g, '\\$&')}"]`);
}

/** rows whose cards are not mounted yet (far from the screen): a page registers each one so Up / Down can count it as a row and build it
 * on the spot, instead of passing over it to whatever happens to be mounted beyond (that was the skip to the top bar / the bottom of the page) */
const placeholders = new WeakMap<HTMLElement, () => void>();
export function registerPlaceholder(el: HTMLElement, mount: () => void): () => void {
  placeholders.set(el, mount);
  return () => placeholders.delete(el);
}

const skipPh = new Set<HTMLElement>();
interface Collected { cands: Cand[]; chrome: Set<string>; ph: Map<string, HTMLElement> }

/** every D-pad target under `scope` (focusable leaves with a box), measured once for this press; unmounted rows too when `rows` */
function collect(scope: ParentNode, skip: HTMLElement, rows = false): Collected {
  const cands: Cand[] = [];
  const chrome = new Set<string>();
  const ph = new Map<string, HTMLElement>();
  const nodes = scope.querySelectorAll<HTMLElement>(rows ? '[data-fk], [data-ph]' : '[data-fk]');
  for (let i = 0; i < nodes.length; i++) {
    const n = nodes[i];
    if (n === skip || n.closest('[data-nofocus]')) continue;
    const r = layoutRect(n);
    if (r.width < 1 || r.height < 1) continue;
    let key = n.getAttribute('data-fk');
    if (!key) {
      if (!placeholders.has(n) || skipPh.has(n)) continue;
      key = `PH:${ph.size}`;
      ph.set(key, n);
    } else if (n.closest('.tabbar-wrap')) chrome.add(key);
    cands.push({ key, box: { l: r.left, t: r.top, r: r.left + r.width, b: r.top + r.height } });
  }
  return { cands, chrome, ph };
}

/** Where focus goes when none is: the first live control in reading order that is on screen, inside the topmost focus boundary (sheet / menu) when
 * one is open, otherwise page content before the top bar. Pure geometry is in nav/dpad.ts (pickFirst). */
export function recoverFocus(): string | null {
  const bounds = document.querySelectorAll<HTMLElement>('[data-boundary]');
  const scope: ParentNode = bounds.length ? bounds[bounds.length - 1] : document;
  const c = collect(scope, document.body);
  const body = c.cands.filter((x) => !c.chrome.has(x.key));
  const to = pickFirst(body.length ? body : c.cands, { w: window.innerWidth, h: window.innerHeight });
  if (to) engineSetFocus(to);
  return to;
}

interface Step { from: string; to: string; dir: Dir }
/** the vertical run so far, newest last: Up after Down (any number of rows) retraces the very tiles it came through */
let trail: Step[] = [];
/** where the vertical run started (its x centre): the column Up / Down hold to across rows of differently sized cards */
let runX: number | null = null;
const vert = (d: Dir) => d === 'up' || d === 'down';
/** the page control Up left for the top bar: Down from the bar returns to it, however far Left / Right moved along the bar meanwhile */
let chromeEntry: string | null = null;
const isChrome = (key: string) => !!elementOf(key)?.closest('.tabbar-wrap');

function reverseOf(cur: string, dir: Dir): Step | null {
  const top = trail[trail.length - 1];
  return top && top.to === cur && OPPOSITE[top.dir] === dir ? top : null;
}
function anchorFor(cur: string, dir: Dir): number | null {
  return vert(dir) && runX !== null && lastMove && lastMove.to === cur && vert(lastMove.dir) ? runX : null;
}

/** Where an arrow press from `cur` goes (null: nowhere). Exported for the audit / e2e. `commit` builds an unmounted row in the way. */
export function nextFocusKey(cur: string, dir: Dir, commit = false): string | null {
  const el = elementOf(cur);
  if (!el) return null;
  const r = layoutRect(el);
  const from: Box = { l: r.left, t: r.top, r: r.left + r.width, b: r.top + r.height };
  const scope: ParentNode = el.closest('[data-boundary]') ?? document;
  const rev = reverseOf(cur, dir);
  const inChrome = !!el.closest('.tabbar-wrap');
  const back = inChrome && dir === 'down' && chromeEntry && elementOf(chromeEntry) ? chromeEntry : null;
  const prefer = rev ? rev.from : lastMove && lastMove.to === cur && OPPOSITE[lastMove.dir] === dir ? lastMove.from : back;
  const anchor = anchorFor(cur, dir);
  let to: string | null = null;
  // a lane (data-nav-lane: the Search page's results column beside the keyboard) keeps Up / Down inside it while it has a row
  // that way; only past its first / last row does the rest of the page (the top bar) take the press
  const lane = el.closest('[data-nav-lane]');
  let area: ParentNode = (vert(dir) && lane) || scope;
  // an unmounted row in the way is built and the press is worked out again (at most a few rows of them)
  for (let round = 0; round < 8; round++) {
    const c = collect(area, el, vert(dir));
    // side-by-side columns (Settings: its list beside the open page): past a column's end Up / Down never drop into the other one
    if (lane && area === scope && vert(dir)) c.cands = c.cands.filter((x) => !elementOf(x.key)?.closest('[data-nav-lane]'));
    // the bar stays at the top while the page scrolls under it: read far enough down, the last control stands above it on the screen, and Down
    // took the bar for the next row (Settings › About on a TV, 26 Dec 2026). Down never enters it from the page
    if (dir === 'down' && !inChrome) c.cands = c.cands.filter((x) => !c.chrome.has(x.key));
    // the top bar is the row above the FIRST row only: while any row of the page lies above, Up takes that one
    const body = dir === 'up' && !inChrome ? c.cands.filter((x) => !c.chrome.has(x.key)) : c.cands;
    const opts = { viewportW: window.innerWidth, prefer, anchor };
    to = pickNext(from, dir, body, opts) ?? (body !== c.cands ? pickNext(from, dir, c.cands, opts) : null);
    if (!to && area !== scope) { area = scope; skipPh.clear(); continue; }
    const ph = to ? c.ph.get(to) : undefined;
    if (!ph) break;
    if (!commit) return null; // a read-only question (audit): the row is not built; "there is a row there"
    placeholders.get(ph)?.();
    if (ph.isConnected) { skipPh.add(ph); } // would not build: leave it out of the next round
  }
  skipPh.clear();
  if (to?.startsWith('PH:')) return null;
  // a lane can name the control Left leaves it for (Settings: the open category), never whichever one happens to sit level
  const exit = dir === 'left' && lane?.getAttribute('data-nav-lane');
  if (exit && !(to && lane?.contains(elementOf(to)))) return exit;
  // Left / Right never hop from one shelf row to another: at the end of a row focus stays put (the fallback "about one row off" target
  // used to send Right from the last Seasons card to the first brand tile whenever the Seasons row was shorter than the screen)
  if (to && (dir === 'left' || dir === 'right')) {
    const track = el.closest('.row-track');
    const target = track && elementOf(to)?.closest('.row-track');
    if (target && target !== track) return null;
  }
  return to;
}

// ---- the key governor: one move per painted frame, repeats dropped, a distinct press kept (the newest only) ----
// A held key repeats every 30-40 ms; a Fire Stick needs far longer than that to follow a move (focus ring, row reveal, newly mounted
// cards). Moves worked out from a screen that had not caught up skipped rows or ran to the end of the page. Now a move is made, then
// nothing else is until its frame has been painted (two rAFs) and a minimum gap has passed; a repeat that arrives meanwhile is dropped,
// distinct presses wait their turn (at most PENDING_MAX). The gap grows with the measured frame time, so a slow device is never fed faster than it paints.
let busy = false;
/** distinct presses (not auto-repeats) that arrived while a move was being painted: kept in order, at most PENDING_MAX, the rest are dropped */
const pending: KeyboardEvent[] = [];
let frameMs = 16;
const GAP_REPEAT = 70;

/** how long a distinct press may wait for a busy screen and still be made (a Fire Stick starting a trailer can stall a second) */
const PENDING_MAX_MS = 1500;
/** distinct presses kept while a move is painted: a person counting presses (Up, Right x7 to Settings) expects every one */
const PENDING_MAX = 10;

let lockToken = 0;
function release(token: number): void {
  if (token !== lockToken || !busy) return; // already released by the other path (frame or watchdog)
  busy = false;
  // a press that has waited far too long is stale (the person has moved on): it is not replayed late
  let p: KeyboardEvent | undefined;
  do p = pending.shift();
  while (p && performance.now() - p.timeStamp > PENDING_MAX_MS);
  if (p) onArrowKey(p, performance.now() - p.timeStamp > QUEUED_MS);
}
/** presses that waited for a page to be put back (nav/restore.ts), made in order from where the ring is now */
export function replayArrows(presses: KeyboardEvent[]): void {
  arrowPresses += presses.length; // the person's own move: a page still waiting to place its first focus leaves the ring alone
  // (made anew: how long they waited for the page is no reason to drop them, see release)
  pending.push(...presses.slice(0, PENDING_MAX - pending.length).map((p) => new KeyboardEvent('keydown', { key: p.key, code: p.code, keyCode: p.keyCode } as KeyboardEventInit)));
  if (busy) return;
  const p = pending.shift();
  if (p) onArrowKey(p);
}
/** the focused control's own arrow handler; true = it dealt with the key */
function ownArrow(cur: string, dir: Dir): boolean {
  if (dir === 'down' && toastTakesDown(cur)) return engineSetFocus(TOAST_KEY), true;
  const el = elementOf(cur);
  arrowCtx = el ? { el, dir } : null;
  try {
    return arrowFns.get(cur)?.(dir) === false;
  } finally {
    arrowCtx = null;
  }
}
/** OK: make every waiting move now, in order, so OK presses the control those moves end on */
function flushPending(): void {
  if (!pending.length) return;
  const waiting = pending.splice(0);
  lockToken++; // the earlier frame / watchdog releases become no-ops
  busy = false;
  // the engine's current key is not updated until it has handled a move, so the moves are walked here from key to key and the
  // focus is set once, on where they end
  let cur = getCurrentFocusKey();
  for (const p of waiting) {
    const dir = dirOfKey(p);
    if (!dir || !cur || !elementOf(cur)) break;
    if (ownArrow(cur, dir)) {
      cur = getCurrentFocusKey();
      continue;
    }
    const to = nextFocusKey(cur, dir, true);
    if (to) {
      lastMove = { from: cur, to, dir, caret: document.activeElement };
      cur = to;
    }
  }
  trail = [];
  runX = null;
  if (cur && cur !== getCurrentFocusKey()) engineSetFocus(cur);
}
function lock(t0: number): void {
  busy = true;
  const token = ++lockToken;
  requestAnimationFrame(() =>
    requestAnimationFrame(() => {
      const now = performance.now();
      frameMs = frameMs * 0.7 + Math.min(100, now - t0) * 0.15;
      const wait = Math.max(0, Math.min(GAP_REPEAT, frameMs * 2.5) - (now - t0));
      if (wait > 4) setTimeout(release, wait, token);
      else release(token);
    }),
  );
  // a browser that holds back animation frames (a hidden tab, some TV engines, a starved page) must never leave the remote dead
  setTimeout(release, 220, token);
}

/** html.nav-hold while a direction key is in use: decorative transitions and previews wait (tv.css, Hero, Preview), resumed 250 ms after the last key */
let holdTimer: ReturnType<typeof setTimeout> | undefined;
let holding = false;
export const navHolding = (): boolean => holding;
function noteHold(): void {
  if (!holding) {
    holding = true;
    document.documentElement.classList.add('nav-hold');
  }
  clearTimeout(holdTimer);
  holdTimer = setTimeout(() => {
    holding = false;
    document.documentElement.classList.remove('nav-hold');
  }, 250);
}

function onArrowKey(e: KeyboardEvent, queued = false): void {
  const dir = dirOfKey(e);
  if (!dir) return;
  e.preventDefault();
  e.stopPropagation();
  if (e.repeat) noteHold();
  if (!busy) pressFresh = !e.repeat && !queued;
  if (busy) {
    // a repeat is simply dropped (the next one will find the screen caught up); a distinct press waits its turn
    if (!e.repeat && pending.length < PENDING_MAX) pending.push(e);
    return;
  }
  lastArrowAt = performance.now();
  const cur = getCurrentFocusKey();
  if (!cur || !elementOf(cur)) {
    // nothing is focused (the focused control unmounted: a sheet closed, a row re-rendered, a restore removed it): the remote must never be dead.
    // The press lands on a sensible control instead of vanishing; the next one moves from there.
    pending.length = 0;
    recoverFocus();
    lock(lastArrowAt);
    return;
  }
  // the focused control's own handler first: false = it dealt with the key (a slider, a seek bar, a custom jump)
  if (ownArrow(cur, dir)) {
    lock(lastArrowAt);
    return;
  }
  const to = nextFocusKey(cur, dir, true);
  // a held or queued press stops at the page's edge: only a fresh press goes on into the top bar
  if (!to || (!pressFresh && isChrome(to) && !isChrome(cur))) {
    lock(lastArrowAt);
    return;
  }
  // the vertical run: its column anchor and the tiles it passed through
  const rev = reverseOf(cur, dir);
  const anchor = anchorFor(cur, dir);
  if (vert(dir)) {
    if (runX === null || anchor === null) {
      const lr = layoutRect(elementOf(cur)!); // (there: nextFocusKey just measured from it)
      runX = lr.left + lr.width / 2;
    }
    if (rev) trail.pop();
    else {
      if (trail.length && trail[trail.length - 1].to !== cur) trail = [];
      trail.push({ from: cur, to, dir });
      if (trail.length > 500) trail.shift(); // a long grid (Browse: 90 rows) must still retrace to the filters it came from
    }
  } else {
    trail = [];
    runX = null;
  }
  lastMove = { from: cur, to, dir, caret: document.activeElement };
  if (!isChrome(to)) chromeEntry = null;
  else if (!isChrome(cur)) chromeEntry = cur;
  // a row that has nothing under the run's column (a lone list on the right, a shorter rail) takes the column over: the run continues from where it landed
  if (vert(dir) && runX !== null) {
    const te = elementOf(to);
    if (te) {
      const tr = layoutRect(te);
      if (runX < tr.left - tr.width * 0.5 || runX > tr.left + tr.width * 1.5) runX = tr.left + tr.width / 2;
    }
  }
  lock(lastArrowAt);
  domFocusToken++; // from here until the browser's focus has followed (focusDomAfterPaint, run by the target's onFocus): domFocusLags
  engineSetFocus(to, { event: e } as never);
}

// read-only hook for the D-pad audit (scripts/dpad-audit.mjs) and the e2e specs: set / read the focus without a key press
if (typeof window !== 'undefined') (window as unknown as { __evsiuNav?: unknown }).__evsiuNav = { setFocus, getCurrentFocusKey, doesFocusableExist, nextFocusKey, recoverFocus, hasOwnArrow: (k: string) => !!arrowFns.get(k)?.own?.() };

/** the element's untransformed size, centred where it is drawn (scale / lift on focus don't change what is beside it) */
function layoutRect(node: HTMLElement) {
  const r = node.getBoundingClientRect();
  const ow = node.offsetWidth;
  const oh = node.offsetHeight;
  // not scaled (or collapsed / not an HTMLElement box): exactly what is drawn — sub-pixel differences between the
  // layout and the drawn size must not move an edge (the off-screen sidebar ends exactly where the content starts)
  const scaled = r.width >= 1 && r.height >= 1 && ow > 0 && oh > 0 && (Math.abs(ow - r.width) > 1.5 || Math.abs(oh - r.height) > 1.5);
  const w = scaled ? ow : r.width;
  const h = scaled ? oh : r.height;
  const left = r.left + r.width / 2 - w / 2;
  const top = r.top + r.height / 2 - h / 2;
  return { x: left, y: top, width: w, height: h, left, top, right: left + w, bottom: top + h };
}

/** Keep the focused element visible TV-style: a horizontal rail moves just enough to clear its edge (with a peek of the next card), the
 * page keeps the focused row on one steady line (30 % down the screen) so every Down is one row of scroll, not a surge every other row.
 * All of it goes through nav/scrollAnim.ts: one rAF ease-out that a held key retargets in place. Reads first, writes after. */
const gutters = new WeakMap<HTMLElement, number>();

/** the nearest ancestor that scrolls sideways (overflow-x auto / scroll and really wider than it is), or null */
function hScroller(el: HTMLElement): HTMLElement | null {
  let a = el.parentElement;
  for (let i = 0; a && a !== document.body && i < 8; i++, a = a.parentElement) {
    if (a.scrollWidth > a.clientWidth + 4) {
      const ox = getComputedStyle(a).overflowX;
      if (ox === 'auto' || ox === 'scroll') return a;
    }
  }
  return null;
}

function revealFocused(el: HTMLElement | null, byArrow = false, noPage = false): void {
  if (!el) return;
  // a shelf is `.row-track`; any other horizontally scrolling strip (the Collections hub shelves, a chip row, a sports strip) is found by its overflow,
  // so a focus that moves along it brings the card into view like a rail (it used to run off the edge unseen)
  let track = el.closest('.row-track') as HTMLElement | null;
  let ownLeft = el.offsetLeft;
  if (!track) {
    track = hScroller(el);
    if (track) ownLeft = el.getBoundingClientRect().left - track.getBoundingClientRect().left + track.scrollLeft;
  }
  const sheet = el.closest('.modal') as HTMLElement | null;
  const kbd = document.documentElement.classList.contains('kbd');
  const scroller = el.closest('[data-scroll]') as HTMLElement | null;
  const anchor = (el.closest('[data-row]') as HTMLElement | null) ?? el;
  // --- reads ---
  let railLeft: number | null = null;
  if (track) {
    let gutter = gutters.get(track);
    if (gutter === undefined) gutters.set(track, (gutter = parseFloat(getComputedStyle(track).paddingLeft) || 32));
    railLeft = railRevealLeft({ offsetLeft: ownLeft, offsetWidth: el.offsetWidth, scrollLeft: track.scrollLeft, clientWidth: track.clientWidth, gutter, byTouch: inputIsTouch() });
  }
  let sheetTop: number | null = null;
  if (sheet && sheet.scrollHeight > sheet.clientHeight + 2) {
    const box = sheet.getBoundingClientRect();
    const r = el.getBoundingClientRect();
    const pad = 24;
    if (r.top < box.top + pad) sheetTop = Math.max(0, sheet.scrollTop - (box.top + pad - r.top));
    else if (r.bottom > box.bottom - pad) sheetTop = sheet.scrollTop + (r.bottom - (box.bottom - pad));
  }
  let pageTop: number | null = null;
  if (!sheet && kbd && !noPage) {
    const rect = anchor.getBoundingClientRect();
    const cur = scroller ? scroller.scrollTop : window.scrollY;
    // the top bar (fixed) and any `data-top` block: the page goes back to its top. (Focus on a tab while the page was scrolled left the page where
    // it was, so the bar overlapped a rail's cards and Left / Right / Up / Down from a tab measured against them.)
    const ownLine = scroller ? Number(scroller.getAttribute('data-scroll-line')) : NaN;
    if (anchor.hasAttribute('data-top') || el.closest('.tabbar-wrap')) pageTop = 0;
    else if (scroller && ownLine > 0 && ownLine < 1) {
      // a list with its own resting line (`data-scroll-line`, a fraction of the scroller's height from its top: Sports v2's Games list keeps
      // the focused row a little above the middle so what came before stays in sight above it): every arrow press rests the row on it
      const box = scroller.getBoundingClientRect();
      const want = box.top + box.height * ownLine;
      // (a row's own controls, opened under it, keep the row on the line: `data-line` marks the block, `data-line-at` the part that rests there)
      const at = el.closest('[data-line]')?.querySelector('[data-line-at]');
      const top = at ? at.getBoundingClientRect().top : rect.top;
      if (Math.abs(top - want) > 3) pageTop = cur + top - want;
    } else {
      const vh = window.innerHeight;
      const line = vh * 0.3;
      if (byArrow && anchor.hasAttribute('data-row') && rect.height < vh * 0.62) {
        // a shelf row: its top rests on the line; within a few px of it nothing moves
        if (Math.abs(rect.top - line) > 6) pageTop = cur + rect.top - line;
      } else if (rect.top < vh * (byArrow ? 0.14 : 0.12) || rect.bottom > vh * (byArrow ? 0.9 : 0.92)) {
        // anything else (a settings line, a form field, a tall block; or a focus that did not come from an arrow, such as a position restore,
        // which must keep the page where it put it unless the focus is off screen): the least scroll that brings it back inside the band
        pageTop = byArrow ? (rect.top < vh * 0.14 ? cur + rect.top - vh * 0.24 : cur + rect.bottom - vh * 0.78) : cur + rect.top - vh * 0.3;
      }
    }
  }
  // a tall row rests on the line by its top, but the control in it that has the ring may stand at its foot: that one is brought in whole (a film's
  // facts under its details were cut at the bottom of a TV, 26 Dec 2026)
  if (!sheet && kbd && !noPage && !scroller && anchor !== el) {
    const r = el.getBoundingClientRect();
    const at = pageTop ?? window.scrollY;
    const over = r.bottom + window.scrollY - at - window.innerHeight * 0.95;
    if (over > 0 && r.height < window.innerHeight * 0.7) pageTop = at + over;
  }
  // whatever fits on the page's first screen is seen from the page's top: scrolling to it only pushed the page's own name and search under the
  // top bar (Collections and Downloads on a Fire TV, 26 Dec 2026)
  if (pageTop !== null && pageTop > 0 && !scroller && el.getBoundingClientRect().bottom + window.scrollY <= window.innerHeight * 0.98) pageTop = 0;
  // --- writes ---
  if (railLeft !== null && track) animateScroll(track, 'x', railLeft);
  if (sheet) {
    if (sheetTop !== null) animateScroll(sheet, 'y', sheetTop);
    return;
  }
  // a page's own first focus (useInitialFocus) puts the page where it should open, in the same frame: a glide down after the page has
  // drawn (Live TV slid ~500 px to its guide half a second in) reads as a glitch
  const first = !!initialFocus && el.getAttribute('data-fk') === initialFocus.key && performance.now() - initialFocus.at < 1000;
  if (first) initialFocus = null;
  if (pageTop !== null) animateScroll(scroller ?? window, 'y', Math.max(0, pageTop), first);
}
/** the focus a page's useInitialFocus just set (the engine calls onFocus a moment later, not inside setFocus) */
let initialFocus: { key: string; at: number } | null = null;

let domFocusToken = 0;
let domFocusDone = 0;
/** the ring has moved (or a press that will move it is waiting) and the browser's own focus has not followed yet: a key still arrives at the
 *  control the ring has left, which must not act on it */
export const domFocusLags = (): boolean => domFocusDone !== domFocusToken || pending.length > 0;
function focusDomAfterPaint(el: HTMLElement | null, before: Element | null): void {
  const token = ++domFocusToken;
  requestAnimationFrame(() =>
    setTimeout(() => {
      if (token === domFocusToken) domFocusDone = token;
      const a = document.activeElement;
      if (token !== domFocusToken || !el?.isConnected || el.contains(a)) return; // (or in the field OK just opened inside it)
      const field = a instanceof HTMLInputElement || a instanceof HTMLTextAreaElement;
      // a field entered since the ring moved is the newer choice: taking the caret back lost what was typed next (a new profile's name)
      if (field && a !== before) return;
      // round 10: a sheet's text field being typed in keeps the caret when the sheet puts the D-pad ring on its button
      const sheet = a?.closest('.modal');
      const own = el.closest('.modal');
      // (nor does a late focus move for something behind the sheet take the caret out of it)
      if (field && sheet && (!own || own === sheet)) return;
      el.focus({ preventScroll: true });
    }, 0),
  );
}

/** what Enter (D-pad) and a click do: an `unavailable` control never runs its action, it runs `onBlocked` (the reason) instead */
export function activation(unavailable: string | undefined, onEnter?: () => void, onBlocked?: () => void): (() => void) | undefined {
  return unavailable ? onBlocked : onEnter;
}

type FocusableProps = {
  as?: 'button' | 'div' | 'a' | 'li' | 'span';
  focusKey?: string;
  className?: string;
  style?: CSSProperties;
  children?: ReactNode;
  onEnter?: () => void;
  onFocused?: () => void;
  /** the page this control opens: its code and first answers start when the control is rested on or pressed (data/pages.ts aheadOf) */
  to?: string;
  /** the control goes down (a finger or a mouse button; not a scroll that starts on it), before the press counts */
  onPress?: () => void;
  onArrow?: UseFocusableConfig['onArrowPress'];
  label?: string;
  disabled?: boolean;
  /**
   * "Not available yet" (an unreleased title): the control stays focusable and readable on a TV / keyboard (unlike `disabled`, which
   * takes it out of the D-pad graph), looks greyed (.is-unavailable), says aria-disabled and never runs onEnter: Enter / click call
   * `onBlocked` instead (a toast with the reason), so a press is never a silent no-op. The value is the reason text.
   */
  unavailable?: string;
  onBlocked?: () => void;
  testId?: string;
  focusable?: boolean;
  title?: string;
  role?: string;
  selected?: boolean;
  onKeyDown?: (e: React.KeyboardEvent) => void;
  onPointerMove?: (e: React.PointerEvent) => void;
  onPointerLeave?: (e: React.PointerEvent) => void;
  /** extra DOM attributes (data-*) */
  extraProps?: Record<string, string | undefined>;
};

/** a control the ring moves to because it was clicked / tapped (not an arrow): it gets the ring without the reveal scroll or the focus kick */
let quietKey: string | null = null;
/**
 * A mouse / touch press on a control makes it the ring's control too. Otherwise the ring stayed where the page put it (Home: the hero's
 * Play) and the next Enter, OK or Hold-Select pressed THAT control: a click on a tile followed by Enter started the hero title. The move
 * is silent (no scroll, no kick; with a pointer the ring itself is hidden), and it happens before the press runs.
 */
export function syncRingToPointer(key: string | undefined): void {
  if (!key || getCurrentFocusKey() === key || !doesFocusableExist(key)) return;
  // (the engine may run the control's onFocus after this returns: the mark is taken by that onFocus, or dropped a moment later)
  quietKey = key;
  engineSetFocus(key);
  setTimeout(() => { if (quietKey === key) quietKey = null; }, 300);
}

/** a remote or a mouse this long on a control: the page behind it is got ready */
const REST_MS = 180;
/** a finger that starts a scroll goes down on a tile too: the browser says so (pointercancel) within a few hundredths of a second */
const TOUCH_MS = 45;
function pressAhead(e: React.PointerEvent, run: () => void): void {
  if (e.button > 0) return;
  if (e.pointerType === 'mouse') return run();
  const el = e.currentTarget;
  const t = setTimeout(done, TOUCH_MS);
  function done() {
    el.removeEventListener('pointercancel', stop);
    run();
  }
  const stop = () => clearTimeout(t);
  el.addEventListener('pointercancel', stop, { once: true });
}

/** keys handed to Focusables that were given none: derived from the control's own label / test id (+ the order it mounted in), so they are the same on every visit and position restore can find the control again. */
// A key is held by a mounted control (liveKeys) or reserved by a render that has not committed yet (pendingKeys). React throws a render away
// when something interrupts it (a row built in a transition, cards.tsx, is restarted after every key press that lands meanwhile), so a
// reservation that never committed is dropped at the next commit; otherwise the restarted row took "#1" and its controls changed their
// keys every time they scrolled back in (the way back up lost its column, position restore lost the control).
const liveKeys = new Map<string, number>();
const pendingKeys = new Map<string, number>();
let sweepQueued = false;
function sweepPending(): void {
  if (sweepQueued || !pendingKeys.size) return;
  sweepQueued = true;
  // after the commit in progress: every render that committed has moved its keys to liveKeys by then, and any other render was discarded
  queueMicrotask(() => {
    sweepQueued = false;
    pendingKeys.clear();
  });
}
const keyTaken = (k: string, now: number) => liveKeys.has(k) || now - (pendingKeys.get(k) ?? -Infinity) < 2000;
function useAutoKey(given: string | undefined, label: string | undefined, testId: string | undefined): string | undefined {
  const base = given ? undefined : (label || testId || '').replace(/[^A-Za-z0-9_]+/g, '-').slice(0, 40) || undefined;
  const ref = useRef<string | undefined>(undefined);
  if (base && ref.current === undefined) {
    const now = performance.now();
    let i = 0;
    while (keyTaken(`ak:${base}#${i}`, now)) i++;
    ref.current = `ak:${base}#${i}`;
    pendingKeys.set(ref.current, now);
  }
  useLayoutEffect(() => {
    const k = ref.current;
    if (!k || given) return;
    pendingKeys.delete(k);
    liveKeys.set(k, (liveKeys.get(k) ?? 0) + 1);
    return () => {
      const n = (liveKeys.get(k) ?? 1) - 1;
      if (n > 0) liveKeys.set(k, n);
      else liveKeys.delete(k);
    };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  useLayoutEffect(sweepPending);
  return given ?? ref.current;
}

export function Focusable(props: FocusableProps) {
  const ownKey = useAutoKey(props.focusKey, props.label, props.testId);
  // the engine (norigin) registers a control under the key it was MOUNTED with and keeps that registration for its whole life; a card
  // keyed by title (React) whose position key changes (ROW-x-0 -> ROW-x-1 when a fresh answer reorders the row) left the engine's entry
  // for a position pointing at another card's node and press handler: the ring sat on one title and OK opened another (8 Dec 2026).
  // A new key is a new control: remount it.
  return createElement(FocusableInner, { ...props, key: ownKey ?? '', ownKey });
}

/** A press (click, tap, OK on the remote) plays the control's icon one-shot: the magnifier grows when you press it, not when the pointer
 *  passes over it (friend's notes, 11 Dec 2026). data-pressed lives one animation long (styles/fx.css [data-pressed] > svg[data-ic]). */
const pressTimers = new WeakMap<HTMLElement, ReturnType<typeof setTimeout>>();
export function pressPop(el: HTMLElement | null): void {
  if (!el || !el.querySelector(':scope > svg[data-ic="search"]')) return;
  clearTimeout(pressTimers.get(el));
  el.removeAttribute('data-pressed');
  // the next frame sets it again, so a second press restarts the one-shot instead of being swallowed by the running one
  requestAnimationFrame(() => {
    el.setAttribute('data-pressed', '');
    pressTimers.set(el, setTimeout(() => el.removeAttribute('data-pressed'), 480));
  });
}

function FocusableInner({ as = 'button', className = '', style, children, onEnter, onFocused, to, onPress, onArrow, label, disabled, unavailable, onBlocked, testId, focusable = true, title, role, selected, onKeyDown, onPointerMove, onPointerLeave, extraProps, ownKey }: FocusableProps & { ownKey: string | undefined }) {
  const { ref, focused, focusKey: realKey } = useFocusable({
    focusKey: ownKey,
    focusable: focusable && !disabled,
    onEnterPress: () => {
      if (realKey) notePressed(realKey, 'enter');
      pressPop(ref.current as HTMLElement | null);
      noteControl(ref.current as HTMLElement | null);
      // OK has no way down and up again: what it opens starts loading here, before its page is built (0.15 s on a Fire Stick)
      if (!unavailable) onPress?.();
      // OK can open or close rows right here (Settings: turning ads on shows its options under it), so "back the way you came" no longer
      // holds: without this, Down after Off, Down, Up, On went back to the row it came from, straight past the options that had opened
      lastMove = null;
      trail = [];
      runX = null;
      activation(unavailable, onEnter, onBlocked)?.();
    },
    onFocus: () => {
      if (lastMove && lastMove.to !== realKey) lastMove = null; // focus moved by something other than an arrow press
      const quiet = quietKey === realKey; // moved here by a click / tap: the control is where the pointer is, nothing to reveal
      // while a position restore runs, it owns the page's y (it re-applies it as the rows above mount); a reveal here would re-centre the row on a transient layout
      if (quiet) quietKey = null;
      else revealFocused(ref.current as HTMLElement, !!lastMove && lastMove.to === realKey, !!restoringKey);
      noteFocus(realKey, ref.current as HTMLElement);
      if (!quiet) {
        focusKick(ref.current as HTMLElement);
        // (a click / tap already put DOM focus where it belongs: a later .focus() here took it back from a field the press opened)
        focusDomAfterPaint(ref.current as HTMLElement, lastMove ? lastMove.caret : document.activeElement);
      }
      if (to) aheadOf(to, REST_MS);
      onFocused?.();
    },
    accessibilityLabel: label,
  });
  // what it opens, for a press that is only expected so far (nav/intent.ts)
  const opens = useRef<{ to?: string; onPress?: () => void }>({});
  opens.current = unavailable || disabled ? {} : { to, onPress };
  // the arrow router (onArrowKey) asks the focused control's own handler first; the latest closure is always the one called
  const arrowRef = useRef(onArrow);
  arrowRef.current = onArrow;
  useEffect(() => {
    const fn = Object.assign((dir: Dir) => arrowRef.current?.(dir, { pressedKeys: {} } as never, {} as never), { own: () => !!arrowRef.current });
    arrowFns.set(realKey, fn);
    if (opens.current.to || opens.current.onPress) noteOpens(ref.current as Element | null, opens);
    return () => {
      if (arrowFns.get(realKey) === fn) arrowFns.delete(realKey);
    };
  }, [realKey]); // eslint-disable-line react-hooks/exhaustive-deps
  return createElement(
    as,
    {
      ref,
      className: `focusable ${className}${focused ? ' is-focused' : ''}${unavailable ? ' is-unavailable' : ''}`,
      style,
      onClick: disabled ? undefined : (e: React.MouseEvent) => {
        if (e.detail === 0 && pressGuard(performance.now(), e.nativeEvent.isTrusted)) {
          e.preventDefault();
          return;
        }
        // a real pointer press (detail >= 1): what was clicked is now what the ring is on
        if (e.detail > 0 && focusable) syncRingToPointer(realKey);
        if (realKey) notePressed(realKey, e.detail > 0 ? 'click' : 'key-click');
        pressPop(e.currentTarget as HTMLElement);
        noteControl(e.currentTarget as HTMLElement);
        activation(unavailable, onEnter, onBlocked)?.();
      },
      'aria-label': unavailable && label ? `${label}, ${unavailable}` : label,
      'aria-disabled': unavailable ? true : undefined,
      'data-testid': testId,
      'data-focused': focused ? 'true' : undefined,
      'data-fk': realKey,
      'data-nofocus': focusable && !disabled ? undefined : '',
      disabled: as === 'button' ? disabled : undefined,
      type: as === 'button' ? 'button' : undefined,
      tabIndex: as === 'button' ? undefined : -1,
      title: title ?? (unavailable || undefined),
      role,
      'aria-pressed': selected,
      onKeyDown,
      onPointerMove,
      onPointerLeave,
      ...(to || onPress ? { onPointerEnter: to ? (e: React.PointerEvent) => e.pointerType === 'mouse' && aheadOf(to, REST_MS) : undefined, onPointerDown: (e: React.PointerEvent) => pressAhead(e, () => (to && aheadOf(to, 0), onPress?.())) } : null),
      ...extraProps,
    },
    children,
  );
}

/** A navigation region (row, tab bar, grid). Remembers its last focused child. */
export function FocusSection({ focusKey, className, children, boundary, style, as = 'div', row, top, testId, ariaLabel, focusable = true, preferredChild, onFocusWithin }: {
  focusKey?: string;
  /** told whether focus is inside the section (true) or has left it (false) */
  onFocusWithin?: (inside: boolean) => void;
  /** the child that takes focus when the D-pad enters the section for the first time (e.g. a row's first card, not its header buttons) */
  preferredChild?: string;
  /** false: the section (and so everything in it) is not a D-pad target (e.g. hidden in this layout) */
  focusable?: boolean;
  className?: string;
  children: ReactNode;
  boundary?: boolean;
  style?: CSSProperties;
  as?: 'div' | 'section' | 'nav' | 'header' | 'ul';
  row?: boolean;
  top?: boolean;
  testId?: string;
  ariaLabel?: string;
}) {
  const { ref, focusKey: key, hasFocusedChild } = useFocusable({ focusKey, trackChildren: true, saveLastFocusedChild: true, isFocusBoundary: boundary, focusable, preferredChildFocusKey: preferredChild });
  const within = useRef(onFocusWithin);
  within.current = onFocusWithin;
  useEffect(() => within.current?.(hasFocusedChild), [hasFocusedChild]);
  useEffect(() => {
    const el = ref.current as HTMLElement | null;
    if (el) sectionEls.set(key, el);
    return () => {
      if (sectionEls.get(key) === el) sectionEls.delete(key);
    };
  }, [key, ref]);
  return (
    <FocusContext.Provider value={key}>
      {createElement(as, { ref, className, style, 'data-sk': key, 'data-boundary': boundary ? '' : undefined, 'data-nofocus': focusable ? undefined : '', 'data-row': row ? '' : undefined, 'data-top': top ? '' : undefined, 'data-testid': testId, 'aria-label': ariaLabel }, children)}
    </FocusContext.Provider>
  );
}

/** Back from a title: the card focus is being restored to (nav/flip.ts). A page's initial focus stands down meanwhile,
 * or it would land after the restore and win (focus on the hero while the page shows the row). */
let restoringKey: string | null = null;
/** where focus ended up when the restore finished (the card, or wherever the user moved meanwhile) */
let restoredKey: string | null = null;
export function setRestoring(key: string | null, restored: string | null = null): void {
  restoringKey = key;
  restoredKey = key ? null : restored;
}

let arrowPresses = 0;
/** D-pad presses so far (one that waited for a page to be put back counts when it is made) */
export const arrowsPressed = (): number => arrowPresses;
if (typeof window !== 'undefined') window.addEventListener('keydown', (e) => e.key.startsWith('Arrow') && arrowPresses++, { capture: true, passive: true });

/** Focus `key` once it exists (after async data renders) — unless the user has already moved the focus themselves
 * since the page asked (a remote press while the rows were still loading must not be undone by the initial focus).
 * keep: true when the focus is already where the press that changed `deps` sent it (that press came before the page asked). */
export function useInitialFocus(key: string | null, deps: unknown[] = [], keep?: (current: string) => boolean): void {
  const done = useRef(false);
  const presses = useRef(arrowPresses);
  useEffect(() => {
    done.current = false;
    presses.current = arrowPresses;
  }, deps); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (!key || done.current) return;
    let tries = 0;
    // returns true when settled. Round 9: first try on the next task (after this commit's other effects — the Back
    // restore in App's Shell registers there), then every 50 ms; the old poll-only version always waited ≥ 50 ms
    const attempt = (): boolean => {
      if (restoringKey) return false; // wait for the restore to finish (its own time limit; the page's patience counts from then)
      tries++;
      const cur = getCurrentFocusKey();
      if (cur && doesFocusableExist(cur) && (arrowPresses !== presses.current || keep?.(cur))) {
        done.current = true;
        return true;
      }
      if (restoredKey && cur === restoredKey && doesFocusableExist(cur)) {
        // focus was given back to where the user was: leave it there
        restoredKey = null;
        done.current = true;
        return true;
      }
      if (doesFocusableExist(key)) {
        initialFocus = { key, at: performance.now() };
        setFocus(key);
        done.current = true;
        return true;
      }
      return tries > 40;
    };
    let t: ReturnType<typeof setInterval> | undefined;
    const first = setTimeout(() => {
      if (!attempt()) t = setInterval(() => attempt() && clearInterval(t), 50);
    }, 0);
    return () => (clearTimeout(first), clearInterval(t));
  });
}

// ---- Back key handling (Backspace / Escape / Tizen Return 10009 / webOS 461) ----
type BackFn = () => boolean | void;
const backStack: BackFn[] = [];

function pushBack(fn: BackFn): () => void {
  backStack.push(fn);
  return () => {
    const i = backStack.lastIndexOf(fn);
    if (i >= 0) backStack.splice(i, 1);
  };
}

export function useBackHandler(fn: BackFn, active = true): void {
  const ref = useRef(fn);
  ref.current = fn;
  useEffect(() => {
    if (!active) return;
    return pushBack(() => ref.current());
  }, [active]);
}

export { isBackKey, dirOfKey };

/** Runs the top back handler; returns true when one consumed the event. */
export function runBackStack(): boolean {
  return [...backStack].reverse().some((back) => back() !== false);
}

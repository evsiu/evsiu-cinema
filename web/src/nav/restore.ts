// Position memory (DOM side): remembers where each page was left (page scroll, scrolled rails / lists, the D-pad cursor, the page's own
// selections) and puts it back on history Back / Forward (and TV Back to Home), like a native app. A tab press starts its page fresh. Design and matrix:
// docs/position-restore-audit.md. The store and the restore plan are pure (nav/posStore.ts, unit-tested); this file reads and writes
// the DOM and hooks the router's history calls.
//
//  - saving: one trailing, idle-time capture after the last scroll / focus change (so a held D-pad costs two listener calls per
//    key and one DOM read per ~350 ms), plus an exact capture right before history.pushState / on popstate (the old page is still
//    on screen then) and when the page is hidden.
//  - restoring: a short poll (≤ 2 s; up to 6 s while the page is still growing / loading lanes, so a lazy lane that mounts after the scroll is still found) applies scroll offsets as soon as the content is long enough, then focuses the remembered
//    key (or its nearest neighbour), while the page's own initial focus stands down (setRestoring). Any key / wheel / touch ends it.
import { useEffect, useState, type Dispatch, type SetStateAction } from 'react';
import { useLocation } from 'react-router-dom';
import {
  PosStore, RESTORE_HOLD_MS, RESTORE_LOADING_MS, followItem, histKey, isContentKey, isTabRoot, listPrefix, planRestore, restoreKeyFor, sameSnapshot, tabKey,
  type PosSnapshot, type RestoreProgress,
} from './posStore';

export type UiVal = string | number | boolean | null;
type Mem = Map<string, [number, number]>;

/** one page visit (a history entry) */
interface Rec {
  key: string;
  path: string;
  ui: Record<string, UiVal>;
  /** scrolled containers remembered for this visit (includes rows that are not mounted right now) */
  mem: Mem;
  focus: string | null;
  /** the snapshot this visit is being restored from */
  snap?: PosSnapshot;
  /** the window scroll still waiting to be applied (kept in the snapshot meanwhile) */
  pendingY: number | null;
  /** the page scroll last captured while the cursor was on page content (the top bar's own scroll-to-top must not become the position to restore) */
  contentY?: number;
  /** this visit was asked to start fresh (a tab press, an old /live/<view> link): nothing remembered was put back */
  fresh?: boolean;
  /** reached with history Back / Forward (not opened from a tab or a link) */
  back?: boolean;
  /** which mount of the pages this visit belongs to (App keys the routes with it): a tab press makes a new one */
  visit: string;
}

export interface RestoreDeps {
  exists(key: string): boolean;
  focus(key: string): void;
  current(): string;
  setRestoring(key: string | null, restored?: string | null): void;
  /** make the arrow presses that waited for the place to be back */
  replay(presses: KeyboardEvent[]): void;
}

const STORAGE_KEY = 'evsiu.pos.v1';
const SCROLLERS = '.row-track:not(.sk-track), .tl-rail, .sx-ticker, .ld-grid, [data-scroll], [data-rk]';

export const store = new PosStore();
let deps: RestoreDeps | null = null;
let cur: Rec = newRec('', '');
/** the route being rendered / just committed: what a mounting component reads its remembered state from */
let target: Rec = cur;
const recs = new Map<string, Rec>();

function newRec(key: string, path: string): Rec {
  return { key, path, ui: {}, mem: new Map(), focus: null, pendingY: null, visit: 'r' };
}

// ---------------------------------------------------------------------------------------------- scrollers

function scrollerId(el: HTMLElement, lists: Map<Element, HTMLElement[]>): string {
  const rk = el.getAttribute('data-rk');
  if (rk) return rk;
  // the nearest named section (the engine's auto keys `sn:…` change from visit to visit)
  let base = el.closest('[data-sk]') as HTMLElement | null;
  while (base && (base.getAttribute('data-sk') ?? '').startsWith('sn:')) base = (base.parentElement?.closest('[data-sk]') as HTMLElement | null) ?? null;
  if (!base) base = el.closest('[data-row-id]') as HTMLElement | null;
  const name = base ? (base.getAttribute('data-sk') ?? `row:${base.getAttribute('data-row-id')}`) : 'doc';
  const root: ParentNode = base ?? document;
  let list = lists.get(base ?? document.documentElement);
  if (!list) {
    list = Array.from(root.querySelectorAll<HTMLElement>(SCROLLERS));
    if (base && base.matches(SCROLLERS)) list.unshift(base);
    lists.set(base ?? document.documentElement, list);
  }
  return `${name}#${list.indexOf(el)}`;
}

function collectScrollers(): Map<string, HTMLElement> {
  const out = new Map<string, HTMLElement>();
  const lists = new Map<Element, HTMLElement[]>();
  const nodes = document.querySelectorAll<HTMLElement>(SCROLLERS);
  for (let i = 0; i < nodes.length; i++) out.set(scrollerId(nodes[i], lists), nodes[i]);
  return out;
}

/** a rail that mounts later than the page (rows are mounted when they come near the viewport) takes the offset remembered for it */
export function applyRemembered(el: HTMLElement | null): void {
  if (!el || !target.mem.size) return;
  const id = scrollerId(el, new Map());
  const v = target.mem.get(id);
  if (!v) return;
  if (el.scrollLeft === 0 && v[0] > 0 && el.scrollWidth - el.clientWidth + 1 >= v[0]) el.scrollLeft = v[0];
  if (el.scrollTop === 0 && v[1] > 0 && el.scrollHeight - el.clientHeight + 1 >= v[1]) el.scrollTop = v[1];
}

/** true when an offset is remembered for this scroller: the page must not re-park it (e.g. a timeline that snaps to "now" when its data arrives) */
export function hasRemembered(el: HTMLElement | null): boolean {
  if (!el || !target.mem.size) return false;
  const v = target.mem.get(scrollerId(el, new Map()));
  return !!v && (v[0] > 0 || v[1] > 0);
}

/** true when the person came back to this page (Back from a programme, a film), false when they opened it anew */
export const cameBack = (): boolean => !!target.back && !!target.snap;

/** this visit does not want a scroller's remembered offset (the TV guide opens at now): forgotten before the restore gets to it */
export function forgetScroller(id: string): void {
  target.mem.delete(id);
  if (!target.snap || !(id in target.snap.scrollers)) return;
  const scrollers = { ...target.snap.scrollers };
  delete scrollers[id];
  target.snap = { ...target.snap, scrollers };
}

// ---------------------------------------------------------------------------------------------- capture

const controlOf = (key: string): HTMLElement | null => document.querySelector<HTMLElement>(`#main [data-fk="${key.replace(/["\\]/g, '\\$&')}"]`);
/** a control's top edge on the screen at its resting size (the ring's own growth is around its centre) */
const topOf = (el: HTMLElement): number => {
  const r = el.getBoundingClientRect();
  return Math.round(r.top + r.height / 2 - el.offsetHeight / 2);
};

function capture(): PosSnapshot | null {
  const rec = cur;
  if (!rec.key || typeof document === 'undefined') return null;
  const els = collectScrollers();
  for (const [id, el] of els) {
    const l = Math.round(el.scrollLeft);
    const t = Math.round(el.scrollTop);
    if (l || t) rec.mem.set(id, [l, t]);
    else if (!run || run.rec !== rec || run.progress.scrollers.has(id) || !rec.mem.has(id)) rec.mem.delete(id); // not yet restored: keep what is waiting
  }
  let y = run && run.rec === rec && rec.pendingY !== null ? rec.pendingY : Math.round(window.scrollY);
  if (run && run.rec === rec) rec.contentY = undefined;
  else if (deps && !isContentKey(deps.current())) {
    if (rec.contentY !== undefined) y = rec.contentY;
  } else rec.contentY = y;
  const scrollers: PosSnapshot['scrollers'] = {};
  for (const [id, v] of rec.mem) scrollers[id] = v;
  const snap: PosSnapshot = { at: Date.now(), path: rec.path, y, scrollers, focus: rec.focus, ui: { ...rec.ui } };
  if (run && run.rec === rec && !landed(run)) {
    // left again before the place was back: what is waiting stays as it is
    snap.focus = run.focusKey ?? snap.focus;
    if (rec.snap?.item !== undefined) snap.item = rec.snap.item;
    if (rec.snap?.top !== undefined) snap.top = rec.snap.top;
  } else if (rec.focus) {
    const el = controlOf(rec.focus);
    const item = el?.getAttribute('data-testid');
    if (item) snap.item = item;
    if (el && deps?.current() === rec.focus) snap.top = topOf(el);
  }
  return snap;
}

/** the page on screen is being left but the new visit has not committed yet: a cross-fade holds the location change until the new
 *  page is ready (nav/pageFade.ts, up to ~0.4 s). A capture in that window recorded the old page again, after its exact capture at
 *  pushState, and after a profile switch had just cleared the store (Profiles sets the profile, then replaces the URL: the reset ran
 *  while the old page was still current, and a late capture of /profiles made the store 3 entries, r43 "another profile starts clean"). */
let leaving = 0;
const LEAVING_MAX_MS = 2000;

/** App's history: a location change is deferred (cross-fade); nothing more is captured of the page being left */
export function positionsLeaving(): void {
  clearTimeout(timer);
  timer = 0;
  leaving = performance.now();
}

function flush(): void {
  timer = 0;
  if (leaving && performance.now() - leaving < LEAVING_MAX_MS) return;
  leaving = 0;
  const snap = capture();
  if (!snap) return;
  const prev = store.get(histKey(cur.key));
  if (prev && sameSnapshot(prev, snap)) {
    prev.at = snap.at; // unchanged: just keep it fresh
    prev.top = snap.top;
  } else {
    store.put(histKey(cur.key), snap);
  }
  if (isTabRoot(cur.path)) {
    store.put(tabKey(cur.path), snap);
  }
  dirtyPersist = true;
}

let timer = 0;
let dirtyPersist = false;
const idle = (fn: () => void) => {
  const ric = (window as unknown as { requestIdleCallback?: (f: () => void, o?: { timeout: number }) => number }).requestIdleCallback;
  if (ric) ric(fn, { timeout: 800 });
  else fn();
};

/** one trailing capture ~350 ms after the first change since the last one (a held D-pad key only pays for this call) */
function schedule(): void {
  if (timer) return;
  timer = window.setTimeout(() => idle(flush), 350);
}

/** called by Focusable when it takes focus: remember the cursor if it is page content */
export function noteFocus(key: string, el: HTMLElement | null): void {
  if (!isContentKey(key) || key.startsWith('sn:')) return;
  if (el && (!el.closest('#main') || el.closest('.modal'))) return;
  if (cur.focus === key) return;
  cur.focus = key;
  if (target !== cur) target.focus = key;
  schedule();
}

// ---------------------------------------------------------------------------------------------- persistence

function persist(): void {
  if (!dirtyPersist) return;
  dirtyPersist = false;
  try {
    sessionStorage.setItem(STORAGE_KEY, JSON.stringify(store.toJSON()));
  } catch {
    /* storage full / blocked: the in-memory store still works */
  }
}

function load(): void {
  try {
    const raw = sessionStorage.getItem(STORAGE_KEY);
    if (raw) store.load(JSON.parse(raw));
  } catch {
    /* ignore */
  }
}

// ---------------------------------------------------------------------------------------------- routes

/** Render phase of the router shell (idempotent per location key): decide what this visit restores, before its components render. */
/** this visit came back to a remembered position (Back / a tab return): the position restore owns the page scroll, so the FLIP-back
 *  focus restore (flip.ts) must not scroll on top of it (it did while the page was still re-rendering, and left a search page 1245 px down) */
export function positionRemembered(): boolean {
  return !!cur.snap;
}

/** a tab press (top bar / phone bar, nav/tabs.ts goTab) is going to this tab: its next visit starts fresh, whatever the router does to get
 *  there (a push, a replace, or a step back to where tab hopping began). Edison, 15 Dec 2026: a friend searched "cnn" on Live, switched tab and
 *  came back to the search still there; a tab you click into should reset (search / filter text, sub-tab, scroll, cursor). History Back /
 *  Forward still puts a page back the way it was left. */
let freshTab: { path: string; at: number } | null = null;
/** the press must reach its page within this long (a cross-fade holds the location change up to ~0.75 s); a stale mark is ignored */
const FRESH_TAB_MS = 4000;
export function freshTabVisit(path: string): void {
  freshTab = { path, at: performance.now() };
}
/** the visit (location key) the last mark went to: the router can render the old location again in the middle of a switch (a
 *  cross-fade, a transition), which makes the new visit's record a second time; it must still start fresh */
let freshKey: string | null = null;
function takeFreshTab(locKey: string, path: string): boolean {
  if (freshKey === locKey) return true;
  const f = freshTab;
  if (!f) return false;
  if (performance.now() - f.at > FRESH_TAB_MS) {
    freshTab = null;
    return false;
  }
  if (f.path !== path) return false;
  freshTab = null;
  freshKey = locKey;
  return true;
}

/** visits made by a tab press, by location key: each mounts its page anew. Without it, a press that lands on the same page component
 *  (Live, then Movies whose switch had not committed yet, then Live) kept the mounted Live page and all of its state. */
const tabVisits = new Map<string, string>();

/** the key App gives the routes: a tab press remounts the page even when React would otherwise keep the same component */
export function routeVisitKey(): string {
  return target.visit;
}

/** this visit starts fresh (a tab press): state kept outside the visit record (Sports' view in sessionStorage) resets too */
export function freshVisit(): boolean {
  return !!target.fresh;
}

/** render phase only: this page is being drawn for the first time and nothing on it is put back, so it starts at its top (a page being restored
 *  needs its rows further down at once) */
export function arrivingAtTop(): boolean {
  return target !== cur && !target.snap;
}

/** the page being drawn is put back the way it was left (Back / Forward): everything the restore looks for must be there at once */
export function visitRestores(): boolean {
  return !!target.snap;
}

/** `fresh`: this visit asked for a particular view (an old /live/<view> link), so nothing remembered is put back over it */
export function prepareRoute(locKey: string, path: string, navType: 'POP' | 'PUSH' | 'REPLACE', fresh = false): void {
  if (target.key === locKey && target.path === path) return;
  const tabPress = takeFreshTab(locKey, path);
  if (tabPress) {
    fresh = true;
    if (!tabVisits.has(locKey)) {
      tabVisits.set(locKey, `v:${locKey}`);
      if (tabVisits.size > 40) tabVisits.delete(tabVisits.keys().next().value as string);
    }
  }
  // (a history entry that is visited again gets a new visit record: it restores from the store, not from the earlier visit's leftovers)
  const rec = newRec(locKey, path);
  rec.back = navType === 'POP' && !fresh;
  {
    // (a tab press can land on the page still on screen: Live, then Movies before its switch committed, then Live again; it resets too)
    const samePage = !!cur.key && cur.path === path && navType !== 'POP' && !tabPress;
    if (samePage) {
      // the same page with another query (search text, a filter): it stays mounted, so it keeps what it has
      rec.ui = cur.ui;
      rec.mem = cur.mem;
      rec.focus = cur.focus;
      rec.snap = cur.snap;
      rec.pendingY = cur.pendingY;
      rec.visit = cur.visit;
      rec.fresh = cur.fresh;
      rec.back = cur.back;
    } else if (!fresh) {
      const k = restoreKeyFor(navType, locKey, path, cur.key ? cur.path : null);
      const snap = k ? store.get(k) : undefined;
      if (snap && snap.path === path) {
        rec.snap = snap;
        rec.ui = { ...snap.ui };
        rec.mem = new Map(Object.entries(snap.scrollers));
        rec.focus = snap.focus;
        rec.pendingY = snap.y > 0 ? snap.y : null;
      }
    }
    if (!samePage) {
      rec.fresh = fresh;
      rec.visit = tabVisits.get(locKey) ?? 'r';
    }
    recs.set(locKey, rec);
    if (recs.size > 12) recs.delete(recs.keys().next().value as string);
  }
  target = rec;
}

interface Run {
  rec: Rec;
  t0: number;
  /** when the page came on screen (t0 moves on while the page has nothing to show yet) */
  start: number;
  progress: { y: boolean; scrollers: Set<string>; focus: boolean };
  timer: number;
  presses: number;
  focusKey: string | null;
  /** the ring has been back on its place (see landed) */
  there?: boolean;
  /** the key the restore moved focus to, and when (the engine takes focus a tick later, so the restore waits to see it land) */
  applied: string | null;
  appliedAt: number;
  /** the last document height seen and when it last changed (a page that is still growing is still mounting its lazy lanes) */
  h: number;
  hAt: number;
}
let run: Run | null = null;
/** counts the user's own input (arrows, wheel, touch, pointer): once it changes during a restore, the restore stops */
let input = 0;

/** Commit phase (layout effect): the new visit is on screen. Returns true when it is being restored (the shell then leaves the scroll alone). */
export function commitRoute(locKey: string): boolean {
  const rec = recs.get(locKey);
  if (!rec) return false;
  if (freshKey !== locKey) freshKey = null; // another visit is on screen: a later Back to the fresh one restores it
  const prev = cur;
  cur = rec;
  target = rec;
  leaving = 0;
  comingAt = null;
  // the page replaced its own URL (search text, a filter) while it was being restored: the same visit goes on
  if (run && run.rec === prev && prev.path === rec.path && rec.snap === prev.snap) {
    run.rec = rec;
    return true;
  }
  if (!rec.snap?.focus) held = []; // (they were for a page that did not come)
  if (run) {
    const waiting = held;
    held = [];
    endRun();
    held = waiting;
  }
  if (!rec.snap || !deps) return false;
  const snap = rec.snap;
  run = { rec, t0: performance.now(), start: performance.now(), progress: { y: false, scrollers: new Set(), focus: false }, timer: 0, presses: input, focusKey: snap.focus, applied: null, appliedAt: 0, h: 0, hAt: performance.now() };
  if (snap.focus) deps.setRestoring(snap.focus);
  document.documentElement.classList.add('restoring'); // no scroll anchoring meanwhile: lanes mounting above would drag the restored y with them
  step();
  return true;
}

let anchorTimer = 0;
function endRun(clearBlock = true): void {
  if (!run) return;
  clearTimeout(run.timer);
  const r = run;
  run = null;
  const presses = held;
  held = [];
  // keep anchoring off a while longer: lanes above the target keep mounting after the focus has landed
  clearTimeout(anchorTimer);
  anchorTimer = window.setTimeout(() => { if (!run) document.documentElement.classList.remove('restoring'); }, 2500);
  if (clearBlock && r.focusKey && deps) deps.setRestoring(null, r.applied);
  if (presses.length) deps?.replay(presses);
}

/** the cursor is back where it was (the engine takes the focus a tick after it is told to). It stays so: a press made from there moves the ring on
 *  before the next step has looked, and the OK that follows must not be taken for one made too early (it was lost on a slow TV). */
const landed = (r: Run): boolean => (r.there ||= r.progress.focus && r.applied !== null && deps?.current() === r.applied);

/** arrow presses made after Back and before the place was there: a slow TV needs a moment, and the press used to end the restore, which left
 *  the person at the top of the page with only some of its rows moved (26 Dec 2026). They are made from the remembered place once it is back. */
let held: KeyboardEvent[] = [];
const HELD_MAX = 10;
/** Back was pressed and the page it leads to has a place to return to, but is not on screen yet (up to ~0.7 s, longer on a slow TV): a press
 *  now is about that page, not the one going away */
let comingAt: number | null = null;
const coming = (): boolean => comingAt !== null && performance.now() - comingAt < LEAVING_MAX_MS;
function holdPress(e: KeyboardEvent): void {
  const r = run;
  if (!coming() && (!r || r.rec !== cur || !r.focusKey || landed(r))) return;
  if (e.ctrlKey || e.metaKey || e.altKey) return;
  const arrow = e.key.startsWith('Arrow');
  if (!arrow && e.key !== 'Enter' && e.keyCode !== 23) return;
  const t = e.target as HTMLElement | null;
  if (t && (t instanceof HTMLInputElement || t instanceof HTMLTextAreaElement || t.isContentEditable || t.closest?.('.modal'))) return;
  // (OK is dropped: there is nothing under the ring yet that the person could have meant)
  e.preventDefault();
  e.stopImmediatePropagation();
  document.documentElement.classList.add('kbd');
  if (arrow && !e.repeat && held.length < HELD_MAX) held.push(e);
}

/** the restore stops before the page was scrolled back: rows further down must not take their old sideways places on a page that is at its top */
function giveUp(r: Run): void {
  if (!r.progress.y) for (const id of [...r.rec.mem.keys()]) if (!r.progress.scrollers.has(id)) r.rec.mem.delete(id);
  r.rec.pendingY = null;
  endRun();
}

/** Back on its card: the server's newer answer can still put rows above it (a Continue Watching row the film just made) or titles before it in its
 *  own row. A TV has no scroll anchoring of its own, and a control is known by its place in the row, so the ring would slide to a neighbour and off
 *  the screen. Until the person does something the ring stays on its title, and the title where it was on the screen. */
const KEEP_MS = 15_000;
function keepOnScreen(rec: Rec, focus: string, item: string | undefined, top: number, presses: number): void {
  const main = document.getElementById('main');
  if (!main) return;
  let key = focus;
  let y = window.scrollY;
  let h = document.documentElement.scrollHeight;
  const t0 = performance.now();
  // a scroll that is neither ours nor the page getting shorter is the person's (Page Down, the scroll bar, a script): the page is theirs from then
  // on. The ring's own reveal may still move it in the first moments.
  const theirs = (): boolean => {
    const now = window.scrollY;
    const tall = document.documentElement.scrollHeight;
    const moved = performance.now() - t0 > 600 && Math.abs(now - y) > 2 && tall >= h;
    y = now;
    h = tall;
    return moved;
  };
  const scrolled = () => void (theirs() && stop());
  const check = () => {
    // (asked here too: rows can arrive between the scroll and its event)
    if (theirs() || cur !== rec || input !== presses || leaving || deps?.current() !== key) return stop();
    const now = whereNow(key, item);
    if (now !== key && deps.exists(now)) deps.focus((key = now));
    const card = controlOf(key);
    if (!card) return stop();
    const off = topOf(card) - top;
    if (Math.abs(off) <= 16) return; // (the card's own lift)
    window.scrollTo(0, Math.max(0, window.scrollY + off));
    y = window.scrollY;
  };
  const ro = new ResizeObserver(check);
  const mo = new MutationObserver(check);
  const t = setTimeout(() => stop(), KEEP_MS);
  const stop = () => (clearTimeout(t), ro.disconnect(), mo.disconnect(), window.removeEventListener('scroll', scrolled));
  window.addEventListener('scroll', scrolled, { passive: true });
  ro.observe(main);
  // (its row only: a title that came in before it moves every key along without changing the page's height)
  const row = controlOf(key)?.closest('[data-row-id]');
  if (row && item) mo.observe(row, { subtree: true, childList: true, attributeFilter: ['data-fk', 'data-testid'] });
}

/** the key the remembered title has now: a list that changed meanwhile has it at another place */
function whereNow(key: string, item: string | undefined): string {
  const prefix = item && listPrefix(key);
  if (!prefix || controlOf(key)?.getAttribute('data-testid') === item) return key;
  const list = Array.from(document.querySelectorAll<HTMLElement>('#main [data-fk]'), (n) => ({ key: n.getAttribute('data-fk')!, item: n.getAttribute('data-testid') }));
  return followItem(key, item, list.filter((x) => listPrefix(x.key) === prefix));
}

/** the page has nothing of its own to show yet */
const pageLoading = (): boolean => !!document.querySelector('#main [data-testid="spinner"], #main .catalog-skeleton') || !document.querySelector('#main .page, #main [data-fk]');

function step(): void {
  const r = run;
  if (!r || !deps) return;
  if (r.rec !== cur) return endRun();
  if (input !== r.presses) {
    // the user moved: their focus and scroll win
    return giveUp(r);
  }
  let snap = r.rec.snap as PosSnapshot;
  if (pageLoading() && performance.now() - r.start < RESTORE_LOADING_MS) r.t0 = performance.now();
  const elapsed = performance.now() - r.t0;
  if (held.length && elapsed > RESTORE_HOLD_MS && !landed(r)) return giveUp(r);
  if (snap.focus && !r.progress.focus) snap = { ...snap, focus: whereNow(snap.focus, snap.item) };
  const els = collectScrollers();
  const height = document.documentElement.scrollHeight;
  if (height !== r.h) {
    r.h = height;
    r.hAt = performance.now();
  }
  const probe = {
    busy: performance.now() - r.hAt < 1500 || !!document.querySelector('#main .lane-loading'),
    maxY: Math.max(0, document.documentElement.scrollHeight - window.innerHeight),
    scrollers: {} as Record<string, { maxL: number; maxT: number }>,
    exists: deps.exists,
    keysWithPrefix: (prefix: string) => {
      const out: string[] = [];
      const nodes = document.querySelectorAll<HTMLElement>('#main [data-fk]');
      for (let i = 0; i < nodes.length; i++) {
        const k = nodes[i].getAttribute('data-fk') as string;
        if (k.startsWith(prefix)) out.push(k);
      }
      return out;
    },
  };
  for (const [id, el] of els) if (id in snap.scrollers) probe.scrollers[id] = { maxL: el.scrollWidth - el.clientWidth, maxT: el.scrollHeight - el.clientHeight };
  const progress: RestoreProgress = r.progress;
  const plan = planRestore(snap, progress, probe, elapsed);
  if (plan.y !== undefined) {
    if (Math.abs(window.scrollY - plan.y) > 1) window.scrollTo(0, plan.y);
    r.progress.y = true;
    r.rec.pendingY = null;
  } else if (plan.nudgeY !== undefined) {
    // too short for the remembered scroll: go to the end of what is there, which mounts the lazy lanes under it; the page grows and the real scroll follows
    if (Math.abs(window.scrollY - plan.nudgeY) > 1) window.scrollTo(0, plan.nudgeY);
  } else if (snap.y <= 0) r.progress.y = true;
  for (const [id, l, t] of plan.scrollers) {
    const el = els.get(id);
    if (el) {
      if (l !== Math.round(el.scrollLeft)) el.scrollLeft = l;
      if (t !== Math.round(el.scrollTop)) el.scrollTop = t;
    }
    r.progress.scrollers.add(id);
  }
  if (plan.focus) {
    r.progress.focus = true;
    r.rec.focus = plan.focus;
    r.applied = plan.focus;
    r.appliedAt = performance.now();
    if (deps.current() !== plan.focus) deps.focus(plan.focus);
  }
  // done once the focus has actually landed (or after 400 ms): the page's own initial focus stands down until then
  if (landed(r)) {
    if (held.length) return endRun(); // the presses that waited go on from here
    const sameTitle = !snap.item || controlOf(r.applied!)?.getAttribute('data-testid') === snap.item; // (gone from its row: a neighbour has the ring)
    if (snap.top !== undefined && sameTitle && plan.done && typeof ResizeObserver !== 'undefined') {
      endRun();
      return keepOnScreen(r.rec, r.applied!, snap.item, snap.top, r.presses);
    }
  }
  const landing = r.applied !== null && deps.current() !== r.applied && performance.now() - r.appliedAt < 400;
  if (plan.done && !landing) {
    // lanes above the target can still be growing / shrinking after the position was reached: hold the remembered y until the height has been quiet for 600 ms (max 4 s)
    if (snap.y > 0 && r.progress.y && elapsed < 4000 && performance.now() - r.hAt < 600) {
      if (Math.abs(window.scrollY - snap.y) > 1 && snap.y <= probe.maxY + 1) window.scrollTo(0, snap.y);
      r.timer = window.setTimeout(step, 50);
      return;
    }
    r.rec.pendingY = null;
    if (plan.focusMissed) r.progress.focus = false;
    return endRun();
  }
  r.timer = window.setTimeout(step, 50);
}

/** an exact capture of the page on screen, for a navigation that replaces its history entry (a tab switch): pushState captures by itself */
export function captureNow(): void {
  try {
    clearTimeout(timer);
    timer = 0;
    flush();
  } catch {
    /* never block a navigation */
  }
}


// ---------------------------------------------------------------------------------------------- page state hook

/**
 * useState that is remembered with the page visit: Back brings it back (a tab press starts fresh) (a selected season, a tab, a filter). Values must
 * be plain (string / number / boolean / null). With `omitInit` the initial value is not stored (for state that is usually the default).
 */
type Widen<T> = T extends string ? string : T extends number ? number : T extends boolean ? boolean : T;
export function usePageStateOf<T extends UiVal>(name: string, init: T, omitInit = false): [T, Dispatch<SetStateAction<T>>] {
  const loc = useLocation();
  const [v, set] = useState<T>(() => {
    const rec = recs.get(loc.key) ?? target;
    const saved = rec.ui[name];
    return saved === undefined ? init : (saved as T);
  });
  useEffect(() => {
    const rec = recs.get(loc.key) ?? target;
    const prev = rec.ui[name];
    if (omitInit && v === init) {
      if (prev !== undefined) {
        delete rec.ui[name];
        schedule();
      }
    } else if (prev !== v) {
      rec.ui[name] = v;
      schedule();
    }
  });
  return [v, set];
}

/** usePageStateOf with the literal initial value widened (0 → number, 'All' → string, false → boolean) */
export const usePageState = usePageStateOf as <I extends UiVal>(name: string, init: I, omitInit?: boolean) => [Widen<I>, Dispatch<SetStateAction<Widen<I>>>];

/** remember a value that is held in a component's own state shape (an object, a cursor): write-only; read the start value with rememberedUi */
export function useUiEcho(name: string, value: UiVal): void {
  const loc = useLocation();
  useEffect(() => {
    const rec = recs.get(loc.key) ?? target;
    if (rec.ui[name] !== value) {
      rec.ui[name] = value;
      schedule();
    }
  });
}

/** read a remembered value once (for state that lives in a non-React store) */
export function rememberedUi<T extends UiVal>(name: string, init: T): T {
  const saved = target.ui[name];
  return saved === undefined ? init : (saved as T);
}

// ---------------------------------------------------------------------------------------------- install

/** Answers a page fetched itself, kept so Back finds the same list in place: a list that has to be asked for again comes back short (its first page
 *  only) or late, and there is no place to return to in it. Only a visit that is being put back reads them; a page opened anew asks. */
const kept = new Map<string, unknown>();
const KEPT_MAX = 10;
export function keepForBack(key: string, value: unknown): void {
  kept.delete(key);
  kept.set(key, value);
  if (kept.size > KEPT_MAX) kept.delete(kept.keys().next().value as string);
}
export function keptForBack<T>(key: string): T | undefined {
  return target.snap ? (kept.get(key) as T | undefined) : undefined;
}

/** forget every stored position (another profile signed in); the visit on screen keeps working */
export function resetPositions(): void {
  clearTimeout(timer);
  timer = 0;
  store.clear();
  kept.clear();
  for (const k of [...recs.keys()]) if (recs.get(k) !== cur && recs.get(k) !== target) recs.delete(k);
  dirtyPersist = true;
  persist();
}

// read-only hook for the e2e specs and the audit (like window.__evsiuNav)
if (typeof window !== 'undefined') (window as unknown as { __evsiuPos?: unknown }).__evsiuPos = { store, flush: () => flush() };

let installed = false;
export function installPositionMemory(d: RestoreDeps): void {
  if (installed || typeof window === 'undefined') return;
  installed = true;
  deps = d;
  load();
  // the browser must not also restore the scroll (it would clamp to a half-loaded page and fight this)
  try {
    if ('scrollRestoration' in history) history.scrollRestoration = 'manual';
  } catch {
    /* ignore */
  }
  window.addEventListener('scroll', schedule, { capture: true, passive: true });
  // an exact capture before the router changes the page: pushState (open something) and popstate (Back / Forward / WebView goBack)
  const push = history.pushState;
  history.pushState = function (this: History, ...args: Parameters<History['pushState']>) {
    try {
      clearTimeout(timer);
      flush();
    } catch {
      /* never block a navigation */
    }
    return push.apply(this, args);
  };
  window.addEventListener('popstate', (e) => {
    try {
      clearTimeout(timer);
      flush();
      // (the page the app was opened on has no key of its own: the router calls it 'default')
      const key = (e.state as { key?: string } | null)?.key ?? 'default';
      held = [];
      comingAt = store.get(histKey(key))?.focus ? performance.now() : null;
    } catch {
      /* ignore */
    }
  }, { capture: true });
  const save = () => { try { clearTimeout(timer); flush(); persist(); } catch { /* ignore */ } };
  window.addEventListener('pagehide', save);
  document.addEventListener('visibilitychange', () => document.visibilityState === 'hidden' && save());
  // persisted only now and then (at most every 5 s) and when the page goes away
  setInterval(persist, 5000);
  // an arrow or OK before the place is back waits for it (registered before the app's other key handlers, so none of them sees it)
  window.addEventListener('keydown', holdPress, true);
  // the user's own input ends a restore in progress
  const bump = () => void input++;
  window.addEventListener('keydown', (e) => (e.key.startsWith('Arrow') || e.key === 'Enter') && bump(), { capture: true, passive: true });
  window.addEventListener('wheel', bump, { capture: true, passive: true });
  window.addEventListener('touchstart', bump, { capture: true, passive: true });
  window.addEventListener('mousedown', bump, { capture: true, passive: true });
}

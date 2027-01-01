// What is about to be pressed is got ready before the press (31 Dec 2026).
//
// Every control that opens a page says what "get ready" means for it (Focusable `to` / `onPress`), but it was only asked once a mouse had gone
// down on it, a finger was on the glass or the ring had rested for 0.3 s: opening a title away from home then waited for its details. What people
// do just before a press gives it away, and each kind of input has its own sign:
//  - a mouse slows down before it stops: the end of its path is worked out 0.1 s ahead, and the control lying there is got ready;
//  - on a remote OK follows the stop: a ring that has not moved on at the person's own rhythm has stopped (data/prefetch.ts dwellPrefetch);
//  - a finger shows nothing beforehand: once a page has been still for a moment, the two or three titles in the middle of it are read.
// Only a title's details and its logo are read this way (two small answers), except where a mouse has come to rest. Every one is a real read on a NAS at
// home, so each kind has an allowance per minute, and nothing is read while the page is busy with something the person is looking at.
// Here: the rules, the controls and the remote. The mouse and the finger are watched by nav/pointerIntent.ts, which loads after the page.
import { savingData } from '../app/netinfo';
import { imageQueue, scrollGate } from '../art/loader';
import { aheadOf } from '../data/pages';
import { dirOfKey } from './keys';

/** aim: a mouse is about to reach it. rest: a mouse stands on it. stop: the ring stopped there. guess: it is in the middle of a page being read */
export type Sign = 'aim' | 'rest' | 'stop' | 'guess';

// ---- the decisions (no DOM; tests/unit/intent.test.ts) ----

/** The person's own walking rhythm on the remote, and from it how long after a move it is clear that no other one follows. */
export class Rhythm {
  at = -1e9;
  private gap = 170;
  press(t: number): void {
    const d = t - this.at;
    this.at = t;
    // (longer than this is a pause, not a step)
    if (d >= 60 && d <= 600) this.gap += (d - this.gap) * 0.35;
  }
  /** never sooner than a quick thumb's next press, never later than the 0.3 s it was for everyone */
  get wait(): number {
    return Math.round(Math.min(300, Math.max(130, this.gap * 1.25 + 15)));
  }
}

/** at most `max` in any minute */
export class Allowance {
  private times: number[] = [];
  constructor(private max: number) {}
  take(now: number): boolean {
    this.times = this.times.filter((t) => now - t < 60_000);
    if (this.times.length >= this.max) return false;
    this.times.push(now);
    return true;
  }
}

export interface Now { hidden: boolean; saving: boolean; /** the page is being flung past, or pictures on screen still wait for their turn */ busy: boolean; /** any picture is loading */ loading: boolean }
/** may something nobody has pressed be read now? */
export function mayRead(sign: Sign, s: Now): boolean {
  if (s.hidden || s.saving || s.busy) return false;
  return sign !== 'guess' || !s.loading;
}

// ---- the DOM side ----

interface Opens { to?: string; onPress?: () => void }
const controls = new WeakMap<Element, { current: Opens }>();
/** a control that opens something is on the page (nav/spatial.tsx) */
export function noteOpens(el: Element | null, opens: { current: Opens }): void {
  if (el) controls.set(el, opens);
}
/** the control that opens something, at or around `at` */
export const controlAt = (at: Element | null | undefined): Element | null => {
  const el = at?.closest?.('[data-fk]') ?? null;
  return el && controls.has(el) ? el : null;
};

export const busyNow = (): Now => ({
  hidden: document.visibilityState === 'hidden',
  saving: savingData(),
  busy: scrollGate.fast || imageQueue.isHeld || imageQueue.queued > 0,
  loading: imageQueue.running > 0,
});

const allowances: Record<Sign, Allowance> = { aim: new Allowance(20), rest: new Allowance(12), stop: new Allowance(20), guess: new Allowance(12) };
let reads = 0;
export const readsSoFar = (): number => reads;
/** one more read for something not pressed yet (it counts against the minute) */
export function mayAsk(sign: Sign): boolean {
  if (!mayRead(sign, busyNow()) || !allowances[sign].take(performance.now())) return false;
  reads++;
  return true;
}

let sign: Sign | null = null;
/** a control's `onPress` is running for something that is only expected (data/prefetch.ts then reads less) */
export const expected = (): Sign | null => sign;

/** get the control's page ready, as far as `why` is worth it */
export function ready(el: Element, why: Sign): void {
  const o = controls.get(el)?.current;
  if (!o || !mayRead(why, busyNow())) return;
  // a page's own reads can be many (a league: about 25): only where the mouse stands
  if (o.to && why === 'rest' && allowances.rest.take(performance.now())) aheadOf(o.to, 0);
  if (!o.onPress) return;
  sign = why;
  try {
    o.onPress();
  } finally {
    sign = null;
  }
}

// the remote
const rhythm = new Rhythm();
let keyDown = false;
/** in how long the ring, now on a new card, counts as stopped there; Infinity when no single press brought it (a held key, a pointer, a page
 *  placing its focus). Counted from the press: a busy stick moves the ring late, the person's thumb keeps its own time */
export function stopWait(): number {
  const since = performance.now() - rhythm.at;
  return since < 400 && !document.documentElement.classList.contains('nav-hold') ? Math.max(40, rhythm.wait - since) : Infinity;
}
/** the key that moved the ring has come up again: it was not the start of a hold */
export const keyIsUp = (): boolean => !keyDown;

let installed = false;
export function installIntent(): void {
  if (installed) return;
  installed = true;
  const on = { capture: true, passive: true };
  window.addEventListener('keydown', (e) => {
    if (!dirOfKey(e)) return;
    if (!e.repeat) rhythm.press(e.timeStamp);
    keyDown = true;
  }, on);
  window.addEventListener('keyup', () => void (keyDown = false), on);
  setTimeout(() => void import('./pointerIntent').then((m) => m.watchPointers()).catch(() => undefined), 1500);
}

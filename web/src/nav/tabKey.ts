// The Tab key on a computer. The app draws one highlight (the ring, the D-pad engine's) and Enter presses the control under it; Tab moves
// the browser's own focus. The two used to part: Tab to "Shows", Enter, and the hero's film started (usability round, 23 Dec 2026). Here
// - the ring follows Tab, so what Enter presses is what Tab is on;
// - a shelf is one Tab stop (its cards are reached with the arrow keys), so posters are reachable without forty stops per page;
// - an open sheet keeps Tab inside it.
// Never on a TV: some TV web views send a late click to the DOM-focused element, so the ring must lead there and DOM focus follow.
import { doesFocusableExist, getCurrentFocusKey } from '@noriginmedia/norigin-spatial-navigation';
import { forgetOk } from './okPress';
import { isSelectKey } from './keys';

/** how long after a Tab keydown a focus change counts as that Tab's */
const TAB_MS = 120;

/** which control of a shelf is its Tab stop: the one focused now, the ring's, the last one Tab was on, or the first */
export function shelfStop<T>(items: T[], active: T | null, ring: T | null, last: T | null | undefined): T | undefined {
  for (const x of [active, ring, last]) if (x && items.includes(x)) return x;
  return items[0];
}

/** where Tab goes at the edge of an open sheet: back round to its other end (null: the browser's own move is right) */
export function trapTarget<T>(stops: T[], active: T | null, back: boolean): T | null {
  if (!stops.length) return null;
  const i = active ? stops.indexOf(active) : -1;
  if (i < 0) return back ? stops[stops.length - 1]! : stops[0]!;
  if (back) return i === 0 ? stops[stops.length - 1]! : null;
  return i === stops.length - 1 ? stops[0]! : null;
}

const lastIn = new WeakMap<Element, HTMLElement>();
const shown = (el: HTMLElement) => el.getClientRects().length > 0;

/** cards are not buttons, so the browser skips them (tabindex -1): one per shelf becomes a stop */
function openShelves(scope: ParentNode): void {
  const shelves = new Map<Element, HTMLElement[]>();
  for (const el of Array.from(scope.querySelectorAll<HTMLElement>('[data-fk][tabindex]:not([data-nofocus])'))) {
    if (el.querySelector('input')) continue; // a field: its input is the stop
    const shelf = el.closest('[data-sk]') ?? document.body;
    const list = shelves.get(shelf);
    if (list) list.push(el);
    else shelves.set(shelf, [el]);
  }
  const ringKey = getCurrentFocusKey();
  const active = document.activeElement as HTMLElement | null;
  shelves.forEach((items, shelf) => {
    const stop = shelfStop(items, active, items.find((x) => x.dataset.fk === ringKey) ?? null, lastIn.get(shelf));
    for (const x of items) x.tabIndex = x === stop ? 0 : -1;
  });
}

const STOPS = 'button:not([disabled]):not([tabindex="-1"]), a[href]:not([tabindex="-1"]), input:not([disabled]), select, textarea, [tabindex="0"]';

/** a control the engine does not know (a plain button or link) that Tab is on: Enter is its own */
let plain: HTMLElement | null = null;

export function installTabKey(isTV: boolean, moveRing: (key: string) => void): void {
  if (isTV) return;
  let tabAt = -1e9;
  window.addEventListener('keydown', (e) => {
    if (e.key === 'Tab' && !e.ctrlKey && !e.altKey && !e.metaKey) {
      tabAt = performance.now();
      const sheets = document.querySelectorAll<HTMLElement>('.modal-scrim');
      const sheet = sheets[sheets.length - 1];
      openShelves(sheet ?? document);
      if (!sheet) return;
      const to = trapTarget(Array.from(sheet.querySelectorAll<HTMLElement>(STOPS)).filter(shown), document.activeElement as HTMLElement | null, e.shiftKey);
      if (to) (e.preventDefault(), to.focus());
      return;
    }
    // (stops here for the app's own handlers; the browser still clicks the button)
    if (isSelectKey(e) && plain && plain === document.activeElement) e.stopImmediatePropagation();
  }, true);
  window.addEventListener('keyup', (e) => {
    if (isSelectKey(e) && plain && plain === document.activeElement) e.stopImmediatePropagation();
  }, true);
  document.addEventListener('focusin', (e) => {
    const t = e.target as HTMLElement;
    plain = null;
    if (performance.now() - tabAt > TAB_MS) return;
    const el = t.closest<HTMLElement>('[data-fk]');
    const key = el?.dataset.fk;
    if (!el || !key) {
      if (t.matches('button, a[href], [role="button"]')) ((plain = t), forgetOk());
      return;
    }
    const shelf = el.closest('[data-sk]');
    if (shelf && el.hasAttribute('tabindex')) lastIn.set(shelf, el);
    if (key !== getCurrentFocusKey() && doesFocusableExist(key)) moveRing(key);
  });
}

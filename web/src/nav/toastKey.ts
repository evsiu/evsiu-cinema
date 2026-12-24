// A toast that carries an action (Removed → Undo, Update available → Reload). On a remote there are two ways to it while the toast is up: Down moves
// the highlight to its button (once per toast; any arrow brings it back to where it was), and the Menu key runs it from anywhere.
// This tiny store lets the Hold-Select layer (nav/holdKeys.ts, which would otherwise take Menu on a focused tile) stand aside for that moment.
let pending: (() => void) | null = null;
/** the highlight has not been to this toast's button yet: the next Down goes there */
let unvisited = false;
let cameFrom: string | null = null;
export const TOAST_KEY = 'TOAST-ACT';
export function setToastAction(run: (() => void) | null): void {
  pending = run;
  unvisited = !!run;
}
export const toastActionPending = (): boolean => pending !== null;
/** Down from `cur` goes to the toast's button first (true, and it is remembered where from) */
export function toastTakesDown(cur: string): boolean {
  if (!pending || !unvisited || cur === TOAST_KEY || document.querySelector('[data-boundary]') || !document.documentElement.classList.contains('layout-tv')) return false;
  unvisited = false;
  cameFrom = cur;
  return true;
}
/** where the highlight goes back to when it leaves the toast */
export const toastCameFrom = (): string | null => cameFrom;
/** the Menu-class keys: ContextMenu, 93 (Context Menu), 82 (Android MENU), 403 (Tizen red) */
export function toastActionKey(e: { key?: string; keyCode?: number }): boolean {
  return e.key === 'ContextMenu' || e.keyCode === 93 || e.keyCode === 82 || e.keyCode === 403;
}

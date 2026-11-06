// A toast that carries an action (Update available → Reload) is a pointer-only button; on a remote the Menu key runs it while the toast is up.
// This tiny store lets the Hold-Select layer (nav/holdKeys.ts, which would otherwise take Menu on a focused tile) stand aside for that moment.
let pending: (() => void) | null = null;
export function setToastAction(run: (() => void) | null): void {
  pending = run;
}
export const toastActionPending = (): boolean => pending !== null;
/** the Menu-class keys: ContextMenu, 93 (Context Menu), 82 (Android MENU), 403 (Tizen red) */
export function toastActionKey(e: { key?: string; keyCode?: number }): boolean {
  return e.key === 'ContextMenu' || e.keyCode === 93 || e.keyCode === 82 || e.keyCode === 403;
}

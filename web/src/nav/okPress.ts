// The last OK press from the remote, shared by the D-pad engine (spatial.tsx) and Hold-Select (holdKeys.ts), which swallows OK on tiles.
// Some TV web views (the Fire TV app's) also click the DOM-focused element for the same OK, and DOM focus trails the D-pad ring by a
// frame on a slow TV: OK on a row's See all opened the row's last film (7 Dec 2026). A click that lands within a moment of an OK
// keydown the engine handled is that same press arriving a second time and is dropped (pressGuard). OK on a tile never gets here:
// Hold-Select cancels the keydown (no web view click follows) and presses the tile itself on release, through appClick, which always passes.

let okAt = -1e9;
let appClicking = false;

/** an OK keydown from the remote (not a key repeat) that reached the D-pad engine */
export function noteOk(now = performance.now()): void {
  okAt = now;
}

/** true when a key-made click (event.detail 0; a mouse / touch click counts 1 or more and always passes) is the web view's echo of
 * an OK press the app has already handled: drop it */
export function pressGuard(now = performance.now()): boolean {
  return !appClicking && now - okAt < 600;
}

/** the app pressing a control for an OK press: never dropped by pressGuard */
export function appClick(el: HTMLElement): void {
  appClicking = true;
  try {
    el.click();
  } finally {
    appClicking = false;
  }
}

// The last OK press from the remote, shared by the D-pad engine (spatial.tsx) and Hold-Select (holdKeys.ts), which swallows OK on tiles.
// Some TV web views (the Fire TV app's) also click the DOM-focused element for the same OK, and DOM focus trails the D-pad ring by a
// frame on a slow TV: OK on a row's See all opened the row's last film (7 Dec 2026). A click that lands within a moment of an OK
// keydown or keyup is that same press arriving a second time and is dropped (pressGuard). The app's own press for OK (a tile's short
// OK clicks the tile, holdKeys.ts) goes through appClick and always passes.

let okAt = -1e9;
let appClicking = false;

/** an OK keydown / keyup from the remote (not a key repeat) */
export function noteOk(now = performance.now()): void {
  okAt = now;
}

/** true when a click is the web view's echo of an OK press the app has already handled: drop it */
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

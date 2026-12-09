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

// ---- a control that appears by itself (Skip intro, the Up Next card) and takes the ring ----
// It takes it only when no key was pressed a moment before, and never once a key has been pressed since it appeared: an OK meant for
// play / pause landed on Skip that appeared in the same instant, and skipped (what was pressed is not what happened). Same rule as the
// Fire TV player (clients/android-tv core SelfFocus).
export const SELF_FOCUS_QUIET_MS = 700;
let keyAt = -1e9;
if (typeof window !== 'undefined') window.addEventListener('keydown', () => void (keyAt = performance.now()), true);

/** the last key press of any kind (performance.now() time) */
export const lastKeyAt = (): number => keyAt;

/** may a control that just appeared by itself take the ring now? */
export function selfFocusAllowed(shownAt: number, now = performance.now(), last = keyAt): 'now' | 'wait' | 'never' {
  if (last > shownAt) return 'never';
  return now - last >= SELF_FOCUS_QUIET_MS ? 'now' : 'wait';
}

/** take the ring for `take` once it is quiet; returns a cancel */
export function takeFocusWhenQuiet(take: () => void, firstDelay = 50): () => void {
  const shownAt = performance.now();
  let id: ReturnType<typeof setTimeout>;
  const tick = () => {
    const v = selfFocusAllowed(shownAt);
    if (v === 'now') take();
    else if (v === 'wait') id = setTimeout(tick, 120);
  };
  id = setTimeout(tick, firstDelay);
  return () => clearTimeout(id);
}

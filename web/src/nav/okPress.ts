// The last OK press from the remote, shared by the D-pad engine (spatial.tsx) and Hold-Select (holdKeys.ts), which swallows OK on tiles.
// Some TV web views (the Fire TV app's) also click the DOM-focused element for the same OK, and DOM focus trails the D-pad ring by a
// frame on a slow TV: OK on a row's See all opened the row's last film (7 Dec 2026). A click that lands within a moment of an OK
// keydown the engine handled is that same press arriving a second time and is dropped (pressGuard). OK on a tile never gets here:
// Hold-Select cancels the keydown (no web view click follows) and presses the tile itself on release, through appClick, which always passes.
//
// 9 Dec 2026 (Fire TV, three times in one evening): the ring sat on Severance, OK opened The Greatest three rows up; on Dan Da Dan it
// opened Obsession (Top 10). What OK presses is now decided by the engine's own key (ringElement), never by "the first lit tile in the
// page", and a key-made click (the web view's echo) that lands on anything but the ring's control after an OK is dropped (strayClick).
import { getCurrentFocusKey } from '@noriginmedia/norigin-spatial-navigation';

let okAt = -1e9;
let okUpAt = -1e9;
let appClicking = false;
/** how long after an OK (down or up) a web-view click aimed at another control is taken as that OK's stray echo */
export const STRAY_MS = 2000;
/** the echo of the same OK on the ring's own control (the engine already pressed it) */
export const ECHO_MS = 600;

/** an OK keydown from the remote (not a key repeat) that reached the D-pad engine */
export function noteOk(now = performance.now()): void {
  okAt = now;
}
/** the OK key coming up: a web view may send its click for the press now (a press held longer than ECHO_MS escaped the keydown window) */
export function noteOkUp(now = performance.now()): void {
  okUpAt = now;
}

/** Tab moved to a control the engine does not know: its Enter is nobody's echo (tabKey.ts) */
export function forgetOk(): void {
  okAt = okUpAt = -1e9;
}

/** true when a key-made click (event.detail 0; a mouse / touch click counts 1 or more and always passes) is the web view's echo of
 * an OK press the app has already handled: drop it */
export function pressGuard(now = performance.now(), trusted = true): boolean {
  // (the window after the key comes up only holds for a click the web view itself sent: the app's own el.click() calls are untrusted)
  return !appClicking && (now - okAt < ECHO_MS || (trusted && now - okUpAt < ECHO_MS));
}

/** a key-made click shortly after an OK that lands on something other than the control the ring is on: the echo went to a stale DOM
 * focus (or a stale highlight). The ring's control was pressed by the app itself; this one must not run. */
export function strayClick(onRing: boolean, now = performance.now(), down = okAt, up = okUpAt): boolean {
  return !appClicking && !onRing && now - Math.max(down, up) < STRAY_MS;
}

/** the element of the control the D-pad ring is on (the engine's key), or null */
export function ringElement(): HTMLElement | null {
  const key = getCurrentFocusKey();
  if (!key || typeof document === 'undefined') return null;
  return document.querySelector<HTMLElement>(`[data-fk="${key.replace(/["\\]/g, '\\$&')}"]`);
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

/** listeners for strays (okAudit logs them) */
const strayHooks = new Set<(target: HTMLElement, ring: HTMLElement | null) => void>();
export const onStray = (f: (target: HTMLElement, ring: HTMLElement | null) => void): (() => void) => (strayHooks.add(f), () => void strayHooks.delete(f));

let strayInstalled = false;
/**
 * One window capture listener: a trusted, key-made click (detail 0: what a web view sends for OK, or Enter / Space on a focused button)
 * within STRAY_MS of an OK, aimed outside the ring's control, is stopped before any handler (React's included) sees it.
 * Mouse / touch clicks (detail >= 1) and the app's own el.click() (untrusted) always pass.
 */
export function installStrayGuard(): void {
  if (strayInstalled || typeof window === 'undefined') return;
  strayInstalled = true;
  window.addEventListener(
    'click',
    (e) => {
      if (!e.isTrusted || e.detail !== 0) return;
      const target = e.target as HTMLElement | null;
      if (!target || !target.closest) return;
      // Enter in a text field submits its form through a click on the submit button: that is the field's own action, not an echo
      if (target.closest('form') && (target as HTMLButtonElement).type === 'submit') return;
      const ring = ringElement();
      if (!ring) return; // nothing to compare with (no D-pad focus): leave the click alone
      if (!strayClick(ring === target || ring.contains(target))) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      strayHooks.forEach((f) => f(target, ring));
    },
    true,
  );
}

// ---- a control that appears by itself (Skip intro, the Up Next card) and takes the ring ----
// It takes it only when no key was pressed a moment before, and never once a key has been pressed since it appeared: an OK meant for
// play / pause landed on Skip that appeared in the same instant, and skipped (what was pressed is not what happened). Same rule as the
// Fire TV player (clients/android-tv core SelfFocus).
export const SELF_FOCUS_QUIET_MS = 700;
let keyAt = -1e9;
if (typeof window !== 'undefined') window.addEventListener('keydown', () => void (keyAt = performance.now()), true);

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

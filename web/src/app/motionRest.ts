// Decorative loops rest when nobody is using the app (11 Dec 2026, "hunt down extra blurs and slow loading").
// The search bar's beam, the Play ring's slow spin, the Ken Burns drift on hero / title art and the seasonal snow motes on Home each repaint or re-composite every frame
// forever, and every Liquid Glass lens above them re-filters its backdrop each of those frames. Measured on a desktop Chromium (software
// compositing, Full glass): an idle Search page kept ~1.5 CPU cores busy, an idle title page ~1.1; with the loops paused, ~0.01.
// After REST_MS without a key, pointer, wheel or touch, or while the window is in the background, html gets `motion-rest` and
// zl-black-glass.css pauses those loops (animation-play-state, so they resume from the same frame: no jump). Any input wakes them at once.
// TVs / glass-lite already run none of these loops, so this changes nothing there.
export const REST_MS = 20_000;

let timer = 0;
let resting = false;
let lastInputAt = typeof performance !== 'undefined' ? performance.now() : 0;

/** Nobody has touched the app for this long: the Home banner stops moving on and starting trailers (as a TV box falls to its screen
 *  saver), so a tab left open on a desktop doesn't fetch preview after preview all night. Any input brings it back. */
export const UNATTENDED_MS = 10 * 60_000;
export function unattended(now = performance.now()): boolean {
  return now - lastInputAt > UNATTENDED_MS;
}

function set(on: boolean) {
  if (on === resting) return;
  resting = on;
  document.documentElement.classList.toggle('motion-rest', on);
}

function wake() {
  lastInputAt = performance.now();
  set(false);
  window.clearTimeout(timer);
  timer = window.setTimeout(() => set(true), REST_MS);
}

export function startMotionRest(): void {
  if (typeof window === 'undefined' || timer) return;
  const opts: AddEventListenerOptions = { capture: true, passive: true };
  // user input only: the app's own focus moves and scrolls (spatial nav, carousels) must not keep the loops awake
  for (const ev of ['pointermove', 'pointerdown', 'keydown', 'wheel', 'touchstart']) window.addEventListener(ev, wake, opts);
  // the window went to the background (another app or window has focus): nobody is looking at the loops
  window.addEventListener('blur', () => {
    window.clearTimeout(timer);
    timer = window.setTimeout(() => set(true), 1_000);
  });
  wake();
}

/** tests */
export function isResting(): boolean {
  return resting;
}

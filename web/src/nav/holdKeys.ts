// Hold-Select, the DOM side. One window capture listener set (installed once, initHold()):
//   Enter / OK held on a focused tile that carries data-hold  ->  after the hold time the Subtile layer opens;
//                                                                 released sooner -> an ordinary press (the tile's click)
//   Menu / ContextMenu / "i" / Tizen red (403) on such a tile  ->  opens at once;  Play/Pause on it -> its default action
//   mouse / touch / pen held on such a tile (or right-click / the browser's long-press menu)  ->  opens (a click that follows is swallowed)
// The key work is stopImmediatePropagation on the Enter keydown, so the D-pad engine (norigin) never sees it; the keyup decides.
// Skipped: text fields, keys with a modifier, the layer being open already, an arrow key seen < 250 ms ago (a held arrow that
// lands on a tile must not turn the next OK into a hold), and any window blur (the machine's watchdog covers a lost keyup).
import { createHold, HOLD_DEFAULT_MS, HOLD_SPEEDS, type Hold } from './hold';
import { layerOpen, onLayerClosed, openFor, shakeTile } from '../components/subtileStore';
import { load, save } from '../data/store';
import { toastActionPending } from './toastKey';
import { appClick, ringElement } from './okPress';

const ARROW_GUARD_MS = 250;
const MOVE_SLOP = 10;

export function holdMs(): number {
  const v = load<number>('holdMs', HOLD_DEFAULT_MS);
  return (HOLD_SPEEDS as readonly number[]).includes(v) ? v : HOLD_DEFAULT_MS;
}
export function setHoldMs(ms: number): void {
  save('holdMs', ms);
  keyHold?.setMs(ms);
  ptrHold?.setMs(ms);
}

const isSelectKey = (e: KeyboardEvent) => e.key === 'Enter' || e.keyCode === 13 || e.keyCode === 23; // 23 = Android DPAD_CENTER
const isMenuKey = (e: KeyboardEvent) => e.key === 'ContextMenu' || e.keyCode === 93 || e.keyCode === 82 || e.keyCode === 403 || (e.key === 'i' && !e.ctrlKey && !e.metaKey && !e.altKey);
const isPlayPause = (e: KeyboardEvent) => e.key === 'MediaPlayPause' || e.keyCode === 179;

const inField = (t: EventTarget | null) => {
  const el = t as HTMLElement | null;
  return !!el && (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement || el instanceof HTMLSelectElement || el.isContentEditable);
};

/** the tile the D-pad ring is on, when it opted in. Decided by the engine's own key: "the first lit tile in the page" picked a tile in a
 * row above whenever one still showed a stale highlight, and OK on Severance opened The Greatest (9 Dec 2026). */
const focusedTile = (): HTMLElement | null => {
  const el = ringElement();
  return el && el.hasAttribute('data-hold') ? el : null;
};

let keyHold: Hold | null = null;
let ptrHold: Hold | null = null;
let installed = false;
let lastMenuAt = -Infinity;
let lastArrowAt = -1e9;
let keyTarget: HTMLElement | null = null;
let ptrTarget: HTMLElement | null = null;
let ptrStart: { x: number; y: number } | null = null;
let swallowClickUntil = 0;

export function initHold(): void {
  if (installed || typeof window === 'undefined') return;
  installed = true;
  keyHold = createHold(
    {
      onOpen: () => {
        const el = keyTarget;
        if (!el || !el.isConnected) return false;
        if (openFor(el, 'hold')) return true;
        shakeTile(el);
        return false;
      },
      onSelect: () => {
        const el = keyTarget;
        keyTarget = null;
        if (el?.isConnected) appClick(el);
      },
      onCancel: () => (keyTarget = null),
    },
    { ms: holdMs() },
  );
  ptrHold = createHold(
    {
      onOpen: () => {
        const el = ptrTarget;
        if (!el || !el.isConnected) return false;
        const ok = openFor(el, 'pointer');
        if (ok) swallowClickUntil = performance.now() + 700;
        else shakeTile(el);
        return ok;
      },
      onSelect: () => undefined, // the browser's own click does the selecting
    },
    { ms: holdMs() + 50 },
  );
  onLayerClosed(() => {
    keyHold?.closed();
    ptrHold?.closed();
  });

  window.addEventListener(
    'keydown',
    (e) => {
      if (e.key.startsWith('Arrow')) {
        lastArrowAt = performance.now();
        return;
      }
      if (isMenuKey(e)) lastMenuAt = performance.now();
      const sel = isSelectKey(e);
      // while the machine is busy with an Enter that began on a tile (charging, or the layer it opened with the key still down), every
      // Enter keydown (its auto-repeat) is swallowed here: the D-pad engine must not press the layer's first item
      if (sel && keyHold && keyHold.phase() !== 'idle') {
        e.preventDefault();
        e.stopImmediatePropagation();
        keyHold.down(true);
        return;
      }
      if (e.ctrlKey || e.metaKey || e.altKey || layerOpen() || inField(e.target)) return;
      // a toast with an action (Update available → Reload) owns Menu while it is up: the key runs it (components/ui.tsx Toasts)
      if (isMenuKey(e) && toastActionPending() && e.key !== 'i') return;
      const menu = isMenuKey(e);
      const pp = isPlayPause(e);
      if (!menu && !pp && !sel) return;
      const el = focusedTile();
      if (!el) return;
      if (sel) {
        if (e.repeat || performance.now() - lastArrowAt < ARROW_GUARD_MS) return;
        e.preventDefault();
        e.stopImmediatePropagation();
        keyTarget = el;
        keyHold?.down(false);
      } else if (menu) {
        e.preventDefault();
        e.stopImmediatePropagation();
        if (!e.repeat && !openFor(el, 'menu')) shakeTile(el);
      } else if (pp) {
        e.preventDefault();
        e.stopImmediatePropagation();
        if (!e.repeat) el.click();
      }
    },
    true,
  );

  window.addEventListener(
    'keyup',
    (e) => {
      if (!isSelectKey(e) || !keyHold || keyHold.phase() === 'idle') return;
      e.preventDefault();
      e.stopImmediatePropagation();
      keyHold.up();
    },
    true,
  );
  const cancelAll = () => {
    keyHold?.cancel();
    ptrHold?.cancel();
  };
  window.addEventListener('blur', cancelAll);
  document.addEventListener('visibilitychange', () => document.hidden && cancelAll());

  // ---- mouse / touch / pen: a press held on the tile; a right-click or the browser's own long-press menu ----
  document.addEventListener(
    'pointerdown',
    (e) => {
      if (layerOpen() || (e.pointerType === 'mouse' && e.button !== 0)) return;
      const el = ((e.target as Element | null)?.closest('[data-hold]') as HTMLElement | null) ?? null;
      if (!el) return;
      ptrTarget = el;
      ptrStart = { x: e.clientX, y: e.clientY };
      ptrHold?.down(false);
    },
    true,
  );
  document.addEventListener(
    'pointermove',
    (e) => {
      if (!ptrStart || ptrHold?.phase() !== 'charging') return;
      if (Math.abs(e.clientX - ptrStart.x) > MOVE_SLOP || Math.abs(e.clientY - ptrStart.y) > MOVE_SLOP) ptrHold.cancel();
    },
    true,
  );
  const ptrEnd = () => {
    ptrStart = null;
    if (ptrHold?.phase() === 'charging') ptrHold.up();
    else if (ptrHold?.phase() === 'shake') ptrHold.cancel();
  };
  document.addEventListener('pointerup', ptrEnd, true);
  document.addEventListener('pointercancel', () => ptrHold?.cancel(), true);
  // a scroll started by the finger ends the hold (a rail swipe on a tile is not a long press)
  document.addEventListener('scroll', () => ptrHold?.phase() === 'charging' && ptrHold.cancel(), true);
  document.addEventListener(
    'contextmenu',
    (e) => {
      const el = ((e.target as Element | null)?.closest('[data-hold]') as HTMLElement | null) ?? null;
      if (!el) return;
      e.preventDefault();
      if (layerOpen()) return;
      ptrHold?.cancel();
      // the Menu key makes this event too, when it was pressed before the tile was wired: no pointer to open next to, so beside the tile
      if (performance.now() - lastMenuAt < 500) {
        if (!openFor(el, 'menu')) shakeTile(el);
        return;
      }
      // (a right-click makes no click event; only a touch long-press that is still down has one coming)
      if (openFor(el, 'pointer', { l: (e as MouseEvent).clientX, t: (e as MouseEvent).clientY, w: 0, h: 0 })) swallowClickUntil = ptrStart ? performance.now() + 700 : 0;
      else shakeTile(el);
    },
    true,
  );
  // the click that follows the release of a long press is not a selection
  window.addEventListener(
    'click',
    (e) => {
      if (performance.now() < swallowClickUntil) {
        e.preventDefault();
        e.stopImmediatePropagation();
        swallowClickUntil = 0;
      }
    },
    true,
  );
}


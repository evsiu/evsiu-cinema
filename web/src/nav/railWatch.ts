// Touch-rail watchdog: a horizontal rail that does not follow the finger ("stuck rail") is detected, logged as a breadcrumb and nudged loose.
// The root causes known so far (focus-driven scrollTo cancelling the drag, hard scroll-snap re-snapping) are fixed at the source
// (nav/railReveal.ts, proximity snap); this is the safety net plus the instrumentation to find any other cause from a phone's client log.
import { crumb, sendClientLog } from '../app/crumbs';

export const RAIL_SELECTOR = '.row-track, .tl-rail, .sx-ticker, .ld-grid';

export interface RailGesture {
  x0: number; y0: number; x1: number; y1: number;
  left0: number; left1: number;
  /** scrollWidth - clientWidth at the end */ max: number;
}

/** finger travel (px) that counts as an intentional horizontal drag */
export const STALL_TRAVEL = 48;

/**
 * Pure: did the rail ignore a horizontal drag it could have followed? True when the finger moved clearly sideways (and mostly sideways),
 * the rail had room to scroll in that direction, and its scrollLeft barely changed.
 */
export function railStalled(g: RailGesture): boolean {
  const dx = g.x1 - g.x0;
  const dy = g.y1 - g.y0;
  if (Math.abs(dx) < STALL_TRAVEL || Math.abs(dx) < Math.abs(dy) * 2) return false;
  const room = dx < 0 ? g.max - g.left0 > 4 : g.left0 > 4; // finger left -> content moves left -> scrollLeft grows
  if (!room) return false;
  return Math.abs(g.left1 - g.left0) < 2;
}

/** what the page can tell about why: computed style of the rail and where the last programmatic scroll / capture came from */
export function railDiag(el: HTMLElement): string {
  const cs = getComputedStyle(el);
  return [
    `c=${(el.className || '').toString().split(/\s+/)[0]}`,
    `snap=${cs.scrollSnapType}`,
    `ta=${cs.touchAction}`,
    `ox=${cs.overflowX}`,
    `sl=${Math.round(el.scrollLeft)}/${Math.round(el.scrollWidth - el.clientWidth)}`,
    `ae=${(document.activeElement as HTMLElement | null)?.tagName?.toLowerCase() ?? ''}`,
  ].join(' ');
}

let installed = false;
let stalls = 0;

/** release a pointer capture that may be keeping the rail from getting its own touches */
function releaseCaptures(from: Element | null, ids: Set<number>): void {
  for (let el: Element | null = from; el; el = el.parentElement) {
    for (const id of ids) {
      try { if (el.hasPointerCapture(id)) el.releasePointerCapture(id); } catch { /* pointer already gone */ }
    }
  }
}

/** loosen a rail: no scroll-snap for a moment (a snap that fights the drag), pointer captures released */
export function unstick(el: HTMLElement, ids: Set<number>): void {
  releaseCaptures(el, ids);
  el.classList.add('rail-unstick');
  setTimeout(() => el.classList.remove('rail-unstick'), 800);
}

export function installRailWatch(): void {
  if (installed || typeof window === 'undefined' || typeof document === 'undefined') return;
  const root = document.documentElement;
  if (root.classList.contains('layout-tv') || root.classList.contains('tv')) return; // no touch on a TV
  installed = true;
  const ids = new Set<number>();
  let cur: { el: HTMLElement; g: RailGesture } | null = null;
  window.addEventListener('pointerdown', (e) => { ids.add(e.pointerId); }, { capture: true, passive: true });
  window.addEventListener('pointerup', (e) => { ids.delete(e.pointerId); }, { capture: true, passive: true });
  window.addEventListener('pointercancel', (e) => { ids.delete(e.pointerId); }, { capture: true, passive: true });
  document.addEventListener('touchstart', (e) => {
    const t = e.touches[0];
    const el = (e.target as Element | null)?.closest?.(RAIL_SELECTOR) as HTMLElement | null;
    if (!t || e.touches.length !== 1 || !el) { cur = null; return; }
    cur = { el, g: { x0: t.clientX, y0: t.clientY, x1: t.clientX, y1: t.clientY, left0: el.scrollLeft, left1: el.scrollLeft, max: el.scrollWidth - el.clientWidth } };
  }, { capture: true, passive: true });
  document.addEventListener('touchmove', (e) => {
    const t = e.touches[0];
    if (cur && t) { cur.g.x1 = t.clientX; cur.g.y1 = t.clientY; }
  }, { capture: true, passive: true });
  const end = () => {
    const c = cur;
    cur = null;
    if (!c) return;
    // the compositor scrolls on its own thread: give the main thread a frame or two to report where the rail got to
    setTimeout(() => {
      c.g.left1 = c.el.scrollLeft;
      c.g.max = c.el.scrollWidth - c.el.clientWidth;
      if (!railStalled(c.g)) return;
      stalls++;
      const d = railDiag(c.el);
      crumb('rail-stall', d);
      sendClientLog('rail-stall', { n: stalls, diag: d, dx: Math.round(c.g.x1 - c.g.x0), dy: Math.round(c.g.y1 - c.g.y0), caps: ids.size });
      unstick(c.el, ids);
    }, 140);
  };
  document.addEventListener('touchend', end, { capture: true, passive: true });
  document.addEventListener('touchcancel', () => { cur = null; }, { capture: true, passive: true });
}

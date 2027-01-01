// The mouse and the finger, watched for what they are about to press (31 Dec 2026; the rules and the why are in nav/intent.ts). A chunk of its own:
// nothing here is needed before the first page stands.
import { constrainedNetwork } from '../app/netinfo';
import { busyNow, controlAt, mayRead, readsSoFar, ready } from './intent';
import { inputIsTouch } from './railReveal';

export interface Spot { x: number; y: number; t: number }
/** how much of the path counts, ms */
const PATH_MS = 90;
/** a hand further from its end than this (speed / braking, ms) can still go anywhere */
const NEAR_MS = 110;
/** px per ms: this slow, the mouse is where it was going */
const CREEP = 0.05;

/** Where a mouse that is slowing down will come to rest; null while it is not (a sweep across the page, a hand still picking up speed). */
export function aimOf(path: readonly Spot[]): { x: number; y: number } | null {
  const end = path[path.length - 1];
  const p = end ? path.filter((s) => end.t - s.t <= PATH_MS) : [];
  if (!end || p.length < 4) return null;
  const from = p[0]!;
  const mid = p[p.length >> 1]!;
  const t1 = mid.t - from.t;
  const t2 = end.t - mid.t;
  if (t1 < 12 || t2 < 12) return null;
  const v1 = Math.hypot(mid.x - from.x, mid.y - from.y) / t1;
  const v2 = Math.hypot(end.x - mid.x, end.y - mid.y) / t2;
  const brake = (v1 - v2) / ((t1 + t2) / 2);
  const v = v2 - (brake * t2) / 2;
  if (v < CREEP && v2 < CREEP * 6) return { x: end.x, y: end.y };
  if (brake <= 0 || v / brake > NEAR_MS) return null;
  // what is left of the way: v²/2a at a steady brake, v²/1.5a the way a hand brakes (ever softer towards the end)
  const left = Math.max(0, (0.6 * v * Math.max(0, v)) / brake) / (v2 * t2);
  return { x: end.x + (end.x - mid.x) * left, y: end.y + (end.y - mid.y) * left };
}

/** Points of the screen in the order a tap is likely: the row a finger has just moved sideways, then the middle of the page, then a row under it. */
export function tapSpots(w: number, h: number, railY?: number): [number, number][] {
  const ys = [...(railY !== undefined && railY > 0 && railY < h ? [railY] : []), h * 0.46, h * 0.72];
  return ys.flatMap((y) => [0.5, 0.2, 0.8].map((x): [number, number] => [w * x, y]));
}

// the mouse
/** a mouse this long without a move stands where it is */
const STAND_MS = 110;
const path: Spot[] = [];
let raf = 0;
let over: Element | null = null;
let aimed: Element | null = null;
let told: Element | null = null;
let stand: ReturnType<typeof setTimeout> | undefined;
function forget(): void {
  path.length = 0;
  aimed = told = null;
  clearTimeout(stand);
}
function onMove(e: PointerEvent): void {
  if (e.pointerType !== 'mouse' || e.buttons) return;
  const last = path[path.length - 1];
  // (a page scrolling under a mouse that rests reports moves of nothing)
  if (last && last.x === e.clientX && last.y === e.clientY) return;
  path.push({ x: e.clientX, y: e.clientY, t: e.timeStamp });
  if (path.length > 24) path.shift();
  over = e.target as Element | null;
  if (!raf) raf = requestAnimationFrame(look);
}
function look(): void {
  raf = 0;
  clearTimeout(stand);
  stand = setTimeout(() => {
    const el = controlAt(over);
    if (el?.isConnected) ready(el, 'rest');
  }, STAND_MS);
  const at = aimOf(path);
  const el = at && controlAt(document.elementFromPoint(at.x, at.y));
  // the same control in two looks running: one look alone is often its neighbour
  if (el && el === aimed && el !== told) ready((told = el), 'aim');
  aimed = el;
}

// the finger
const QUIET_MS = 600;
/** a page still loading is looked at again for this long */
const PATIENCE_MS = 6000;
let stirred = 0;
let quiet: ReturnType<typeof setTimeout> | undefined;
let rail: Element | null = null;
let rounds = 0;
let touching = false;
const byFinger = (): boolean => !document.documentElement.classList.contains('kbd') && (inputIsTouch() || (typeof matchMedia !== 'undefined' && matchMedia('(pointer: coarse)').matches));
function stir(): void {
  stirred = performance.now();
  rounds = 0;
  quiet ??= setTimeout(settle, QUIET_MS);
}
function settle(): void {
  quiet = undefined;
  const still = performance.now() - stirred;
  const again = (ms: number) => void (quiet = setTimeout(settle, ms));
  if (still < QUIET_MS) return again(QUIET_MS - still);
  if (touching || !byFinger()) return;
  if (!mayRead('guess', busyNow()) || document.querySelector('.page[aria-busy="true"]')) return still < PATIENCE_MS ? again(300) : undefined;
  const before = readsSoFar();
  const most = constrainedNetwork() ? 2 : 3;
  const r = rail?.isConnected ? rail.getBoundingClientRect() : undefined;
  for (const [x, y] of tapSpots(window.innerWidth, window.innerHeight, r && r.top + r.height / 2)) {
    if (readsSoFar() - before >= most) break;
    const el = controlAt(document.elementFromPoint(x, y));
    if (el) ready(el, 'guess');
  }
  // still reading a moment later: the next few
  if (readsSoFar() > before && ++rounds < 2) again(1500);
}

let watching = false;
export function watchPointers(): void {
  if (watching) return;
  watching = true;
  const on = { capture: true, passive: true };
  window.addEventListener('pointermove', onMove, on);
  window.addEventListener('pointerdown', forget, on);
  document.addEventListener('scroll', (e) => {
    const el = e.target as Element | null;
    rail = el?.classList?.contains('row-track') ? el : null;
    stir();
  }, on);
  for (const k of ['touchstart', 'touchend', 'touchcancel'] as const)
    window.addEventListener(k, (e) => {
      touching = e.touches.length > 0;
      stir();
    }, on);
  stir();
}

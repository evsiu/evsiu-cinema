// How smooth the D-pad feels on a real TV, measured on the TV itself (a Fire TV stick has no devtools): for every arrow / OK press,
// the time from the key to the next painted frame, and the frame intervals for the 600 ms after it (the focus move, the row slide and the
// page scroll all happen in that window). Nothing runs between presses: one rAF loop only while a press is settling.
// A summary goes to the BFF log (/api/client-log, what "perf") after every 120 presses and when the app is hidden, at most once a minute,
// so a "it feels laggy" report can be read as numbers. TV layouts only. Never throws.
import { sendClientLog } from './crumbs';

const WINDOW_MS = 600;
const BATCH = 120;
const MIN_GAP_MS = 30_000;
/** a pause in use also sends what there is: a box switched off at the wall never fires "hidden" */
const IDLE_FLUSH_MS = 30_000;
let idleT: ReturnType<typeof setTimeout> | undefined;

interface Acc { keys: number[]; frames: number[]; routes: Map<string, number>; /** the same frames by kind of press: up / down moves the page, left / right one row, OK opens something */ by: Record<string, number[]> }
const acc: Acc = { keys: [], frames: [], routes: new Map(), by: {} };
let kind = '';
let until = 0;
let raf = 0;
let lastFrame = 0;
let lastSent = 0;
let installed = false;

const q = (xs: number[], p: number): number => {
  if (!xs.length) return 0;
  const s = [...xs].sort((a, b) => a - b);
  return Math.round(s[Math.min(s.length - 1, Math.floor(p * (s.length - 1) + 0.5))]! * 10) / 10;
};

/** the pure summary (exported for tests) */
export function summarise(keys: number[], frames: number[]): Record<string, number> {
  const long = (ms: number) => Math.round((1000 * frames.filter((f) => f > ms).length) / Math.max(1, frames.length)) / 10;
  return {
    presses: keys.length,
    keyP50: q(keys, 0.5),
    keyP95: q(keys, 0.95),
    keyMax: Math.round(Math.max(0, ...keys)),
    frames: frames.length,
    frameP50: q(frames, 0.5),
    frameP95: q(frames, 0.95),
    over25: long(25),
    over50: long(50),
  };
}

function flush(force = false): void {
  if (!acc.keys.length) return;
  const now = Date.now();
  if (!force && now - lastSent < MIN_GAP_MS) return;
  lastSent = now;
  const routes = [...acc.routes.entries()].sort((a, b) => b[1] - a[1]).slice(0, 4).map(([r, n]) => `${r}:${n}`).join(' ');
  const html = document.documentElement;
  sendClientLog('perf', {
    ...summarise(acc.keys, acc.frames),
    routes,
    // "v 96 100 41": presses' frames, 95 % gap, share over 25 ms
    by: Object.entries(acc.by).map(([k, f]) => { const x = summarise([], f); return `${k} ${x.frames} ${x.frameP95} ${x.over25}`; }).join(', '),
    vw: innerWidth,
    vh: innerHeight,
    dpr: devicePixelRatio,
    glass: html.dataset.glass ?? '',
    fx: html.dataset.fx ?? '',
  });
  acc.keys = [];
  acc.frames = [];
  acc.routes.clear();
  acc.by = {};
}

function tick(t: number): void {
  if (lastFrame) {
    const gap = Math.round((t - lastFrame) * 10) / 10;
    acc.frames.push(gap);
    (acc.by[kind] ??= []).push(gap);
  }
  lastFrame = t;
  if (t < until) raf = requestAnimationFrame(tick);
  else {
    raf = 0;
    lastFrame = 0;
    if (acc.keys.length >= BATCH) flush();
    clearTimeout(idleT);
    idleT = setTimeout(() => flush(true), IDLE_FLUSH_MS);
  }
}

const KEYS = new Set(['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Enter']);

export function startJankProbe(): void {
  if (installed || typeof window === 'undefined' || typeof requestAnimationFrame !== 'function') return;
  installed = true;
  try {
    window.addEventListener(
      'keydown',
      (e) => {
        if (!KEYS.has(e.key) || !document.documentElement.classList.contains('layout-tv')) return;
        const t0 = performance.now();
        // key -> the frame that shows its result (rAF runs before that frame paints; the timeout after it lands once it is drawn)
        requestAnimationFrame(() => setTimeout(() => acc.keys.push(Math.round(performance.now() - t0)), 0));
        const path = location.pathname.split('/')[1] ?? '';
        acc.routes.set('/' + path, (acc.routes.get('/' + path) ?? 0) + 1);
        kind = e.key === 'Enter' ? 'ok' : e.key === 'ArrowUp' || e.key === 'ArrowDown' ? 'v' : 'h';
        until = t0 + WINDOW_MS;
        if (!raf) raf = requestAnimationFrame(tick);
      },
      { capture: true, passive: true },
    );
    document.addEventListener('visibilitychange', () => document.visibilityState === 'hidden' && flush(true));
  } catch {
    /* old engine */
  }
}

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

/** one press on a tab of the top bar, in ms from the press: the tab shows as chosen, the new page is on screen (null: not within TAB_MS), the longest wait between two frames */
export interface TabSwitch { mark: number | null; page: number | null; hold: number }
const TAB_MS = 4000;
let tabRun = 0;

interface Acc { keys: number[]; frames: number[]; routes: Map<string, number>; /** the same frames by kind of press: up / down moves the page, left / right one row, OK opens something */ by: Record<string, number[]>; tabs: TabSwitch[] }
const acc: Acc = { keys: [], frames: [], routes: new Map(), by: {}, tabs: [] };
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

/** "4 mark 14 30 page 420 610 hold 310 480": switches, then the middle and the longest of each; "late 1" counts pages that never came in time (exported for tests) */
export function tabLine(tabs: TabSwitch[]): string {
  if (!tabs.length) return '';
  const part = (name: 'mark' | 'page' | 'hold') => {
    const xs = tabs.map((t) => t[name]).filter((x): x is number => x !== null);
    return xs.length ? ` ${name} ${Math.round(q(xs, 0.5))} ${Math.round(Math.max(...xs))}` : '';
  };
  const late = tabs.filter((t) => t.page === null).length;
  return `${tabs.length}${part('mark')}${part('page')}${part('hold')}${late ? ` late ${late}` : ''}`;
}

/** what is on screen: the page's element and name (Movies and Shows reuse one element); null while it is only a loading shape */
function pageNow(): { el: Element; id: string } | null {
  const el = document.querySelector('.page');
  return el && el.getAttribute('aria-busy') !== 'true' ? { el, id: el.getAttribute('data-testid') ?? '' } : null;
}

/** OK on a tab that isn't the chosen one: follow it frame by frame until its page is up. The browser draws no frame while a page is swapped in,
 *  so the first frame that finds the new page is the one that shows it. */
function watchTab(t0: number): void {
  const tab = document.querySelector('.tabbar .tab.is-focused');
  if (!tab || tab.classList.contains('active')) return;
  const run = ++tabRun;
  const from = pageNow();
  const r: TabSwitch = { mark: null, page: null, hold: 0 };
  let last = t0;
  const look = () => {
    if (run !== tabRun) return; // another tab was pressed meanwhile: this one is not a whole switch
    const now = performance.now();
    r.hold = Math.max(r.hold, Math.round(now - last));
    last = now;
    if (r.mark === null && tab.classList.contains('active')) r.mark = Math.round(now - t0);
    const at = pageNow();
    if (at && (at.el !== from?.el || at.id !== from.id)) r.page = Math.round(now - t0);
    if (r.page === null && now - t0 < TAB_MS) return void requestAnimationFrame(look);
    acc.tabs.push(r);
  };
  requestAnimationFrame(look);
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
    tabs: tabLine(acc.tabs),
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
  acc.tabs = [];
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
        if (kind === 'ok') watchTab(t0);
        if (!raf) raf = requestAnimationFrame(tick);
      },
      { capture: true, passive: true },
    );
    document.addEventListener('visibilitychange', () => document.visibilityState === 'hidden' && flush(true));
  } catch {
    /* old engine */
  }
}

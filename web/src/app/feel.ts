// The app times itself on every device in normal use: Play pressed to a moving picture, a skip to a moving picture, a page to its content,
// a button to what it changes. It only watches (document listeners, no page or player code calls it), so what it measures is what the
// person had, on the phone, browser, TV, network and film they really used. Rows go to the server in small batches (shared/feel.ts says
// what is in them: no titles, no ids). Loaded after the page, never part of the first load.
import { askOf, buttonOf, placeOf, type FeelEnv, type FeelRow } from '../../../shared/feel';
import { onRoute } from './crumbs';
import { lastPlay } from './feelFacts';

const PRESS_MS = 1500; // a page or a play that begins later than this after a press was not caused by it
const SEEK_PRESS_MS = 3000; // a run of 10 s presses is gathered before the player jumps
const PLAY_TIMEOUT = 90_000;
const SKIP_TIMEOUT = 45_000;
const PAGE_TIMEOUT = 20_000;
const QUIET_MS = 500; // nothing changed for this long: the press is done
const PRESS_TIMEOUT = 4000;
const GONE_TIMEOUT = 120_000;
const SEND_MS = 30_000;
const MAX_ROWS = 400; // per launch
const MAX_BATCH = 60;

type Send = (body: { env: FeelEnv; rows: FeelRow[] }) => Promise<unknown>;
type Net = { type?: string; effectiveType?: string; downlink?: number };

const now = (): number => performance.now();
const isPlay = (p: string): boolean => p.startsWith('/play/');
const pathNow = (): string => (location.hash.startsWith('#/') ? location.hash.slice(1) : location.pathname);
/** which film (or page) the address names: the episode counts, `restart` and the like do not */
const placeKey = (): string => {
  const q = (location.hash.startsWith('#/') ? location.hash.split('?')[1] : location.search) ?? '';
  const ep = isPlay(pathNow()) ? new URLSearchParams(q).get('episode') : null;
  return pathNow().split('?')[0]! + (ep ? `|${ep}` : '');
};
const tv = (): boolean => document.documentElement.classList.contains('layout-tv');

/** every row of this launch, for the browser tests and Test mode */
const all: FeelRow[] = [];
let waiting: FeelRow[] = [];
let send: Send | null = null;
let timer: ReturnType<typeof setTimeout> | undefined;

function env(): FeelEnv {
  const c = (navigator as Navigator & { connection?: Net }).connection;
  const touch = matchMedia('(pointer: coarse)').matches;
  return {
    form: tv() ? 'tv' : touch ? (Math.min(screen.width, screen.height) < 600 ? 'phone' : 'tablet') : 'desktop',
    installed: matchMedia('(display-mode: standalone)').matches || (navigator as Navigator & { standalone?: boolean }).standalone === true,
    link: c?.type ?? c?.effectiveType,
    mbps: c?.downlink,
    build: typeof __BUILD_TIME__ === 'string' ? __BUILD_TIME__ : undefined,
  };
}

function flush(): void {
  clearTimeout(timer);
  timer = undefined;
  if (!waiting.length || !send) return;
  const rows = waiting.slice(0, MAX_BATCH);
  waiting = waiting.slice(MAX_BATCH);
  void send({ env: env(), rows }).catch(() => undefined); // lost numbers are not worth a retry
}

function add(r: FeelRow): void {
  if (all.length >= MAX_ROWS) return;
  all.push(r);
  waiting.push(r);
  timer ??= setTimeout(flush, SEND_MS);
}

/** the last thing the person did */
let press = { at: -1e9 };
const since = (max: number): number => (now() - press.at <= max ? press.at : now());

// ---- the player ----

type Wait = { k: 'start' | 'skip' | 'switch'; from: number; t0: number; what: string; at: number | null; loaded?: boolean; presses?: number; by?: number };
let video: HTMLVideoElement | null = null;
let wait: Wait | null = null;
let raf = 0;
/** where the film was while it last ran, to know how far a skip went */
let ran = 0;
let moved = false;

const playerVideo = (): HTMLVideoElement | null => document.querySelector<HTMLVideoElement>('.vp video');

/** the first piece of film asked for since `from`: how long until its first byte */
function piece(from: number): number | undefined {
  try {
    const es = performance.getEntriesByType('resource') as PerformanceResourceTiming[];
    for (let i = Math.max(0, es.length - 80); i < es.length; i++) {
      const e = es[i]!;
      if (e.startTime >= from && e.responseStart > 0 && /\/api\/(stream|livehls)\//.test(e.name) && !/\.m3u8|\.vtt|\.sup|\.ass/.test(e.name)) return Math.round(e.responseStart - e.startTime);
    }
  } catch {
    /* no resource timing */
  }
  return undefined;
}

function done(end?: 'left' | 'timeout'): void {
  const w = wait;
  if (!w) return;
  wait = null;
  cancelAnimationFrame(raf);
  const ms = Math.round(now() - w.from);
  const p = lastPlay();
  const asked = p && w.k !== 'skip' && p.at >= w.t0 ? p.askMs : undefined;
  add({
    k: w.k, what: w.what, ms: end ? null : ms, ...(end ? { end, gaveUpMs: ms } : {}),
    ...(w.k === 'skip' ? { loaded: w.loaded, presses: w.presses, by: w.by } : {}),
    askMs: asked, pieceMs: w.loaded ? undefined : piece(w.t0), file: p?.file,
  });
}

/** frame by frame until the film's clock runs: that is when the picture moves and the sound with it */
function look(): void {
  const w = wait;
  if (!w) return;
  const v = playerVideo();
  if (v && v !== video) video = v;
  if (now() - w.from > (w.k === 'skip' ? SKIP_TIMEOUT : PLAY_TIMEOUT)) return done('timeout');
  if (v && !v.seeking && v.readyState >= 2) {
    if (w.at === null || v.currentTime < w.at) w.at = v.currentTime;
    else if (v.currentTime > w.at + 0.02) {
      moved = true;
      return done();
    }
    // a skip while paused is done when its picture stands there
    else if (w.k === 'skip' && v.paused && now() - w.from > 400) return done();
  } else w.at = null;
  raf = requestAnimationFrame(look);
}

function begin(w: Wait): void {
  wait = w;
  cancelAnimationFrame(raf);
  raf = requestAnimationFrame(look);
}

const has = (v: HTMLVideoElement, t: number): boolean => {
  for (let i = 0; i < v.buffered.length; i++) if (t >= v.buffered.start(i) - 0.1 && t < v.buffered.end(i) - 0.2) return true;
  return false;
};

function onSeeking(v: HTMLVideoElement): void {
  if (!moved || !isPlay(pathNow())) return; // the jump to the saved spot is part of the start
  if (now() - press.at > SEEK_PRESS_MS) return; // the player's own small corrections
  const loaded = has(v, v.currentTime);
  if (wait?.k === 'skip') {
    // pressed again before the last one landed: one skip, timed from its last press
    if (press.at > wait.from) wait.presses = (wait.presses ?? 1) + 1;
    Object.assign(wait, { from: press.at, at: null, loaded, by: v.currentTime - ran });
    return;
  }
  if (wait) return;
  begin({ k: 'skip', what: 'skip', from: press.at, t0: press.at, at: null, loaded, presses: 1, by: v.currentTime - ran });
}

// ---- pages ----

let pageRun = 0;
type Shown = { id: string } | null;
const pageNow = (): Shown => {
  const el = document.querySelector('.page');
  // (one title to the next is the same page with another heading; the heading stays on the device)
  return el && el.getAttribute('aria-busy') !== 'true' ? { id: `${el.getAttribute('data-testid') ?? ''}|${el.querySelector('h1')?.textContent ?? ''}` } : null;
};
let shown: Shown = null;

function watchPage(path: string, from: number): void {
  const run = ++pageRun;
  const old = shown;
  const what = placeOf(path);
  const art = (row: FeelRow) => {
    if (run !== pageRun) return add(row);
    const imgs = Array.from(document.querySelectorAll<HTMLImageElement>('.page img')).slice(0, 60).filter((i) => {
      const b = i.getBoundingClientRect();
      return b.width > 0 && b.top < innerHeight && b.bottom > 0 && b.left < innerWidth && b.right > 0;
    });
    const t = now() - from;
    if (imgs.every((i) => i.complete)) return add({ ...row, artMs: Math.round(t) });
    if (t > PAGE_TIMEOUT) return add(row);
    setTimeout(() => art(row), 100);
  };
  const step = () => {
    if (run !== pageRun) return;
    const p = pageNow();
    const t = now() - from;
    // (the old page stays up, faded, until the new one is ready: only another page counts)
    if (p && p.id !== old?.id) {
      shown = p;
      const row: FeelRow = { k: 'page', what, ms: Math.round(t) };
      return tv() ? add(row) : art(row); // measuring where every picture stands costs a TV a frame
    }
    if (t > PAGE_TIMEOUT) return p ? undefined : add({ k: 'page', what, ms: null, end: 'timeout', gaveUpMs: Math.round(t) });
    requestAnimationFrame(step);
  };
  requestAnimationFrame(step);
}

// ---- buttons ----

let stopPress: (() => void) | null = null;
const WATCH: MutationObserverInit = { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ['aria-pressed', 'aria-checked', 'aria-selected', 'aria-expanded', 'disabled', 'data-state', 'data-phase'] };

/** the slowest request to the server that began with this press */
function asked(from: number): { ms: number; end: number } | undefined {
  let out: { ms: number; end: number } | undefined;
  try {
    const es = performance.getEntriesByType('resource') as PerformanceResourceTiming[];
    for (let i = Math.max(0, es.length - 60); i < es.length; i++) {
      const e = es[i]!;
      const a = e.startTime >= from && e.startTime < from + 400 ? askOf(e.name) : null;
      if (a && !/^\/api\/(img|stream|livehls|client-log|feel|preview|diag|testmode)/.test(a) && (!out || e.duration > out.ms)) out = { ms: e.duration, end: e.responseEnd };
    }
  } catch {
    /* no resource timing */
  }
  return out;
}

function watchPress(id: string, from: number): void {
  stopPress?.();
  const what = buttonOf(id);
  // deleting and cancelling on the Downloads page: done when the row is gone, however long the device takes over it
  const rows = /^download(s-clear|-delete-confirm|-cancel)/.test(id) ? document.querySelectorAll('.dl-item').length : 0;
  let first = 0;
  let last = 0;
  const mo = new MutationObserver(() => {
    last = now();
    first ||= last;
  });
  const end = () => {
    mo.disconnect();
    clearInterval(poll);
    if (stopPress === end) stopPress = null;
    if (!first) return; // it changed nothing that can be seen
    const a = asked(from);
    const gone = rows > 0 && document.querySelectorAll('.dl-item').length < rows;
    add({ k: 'press', what, ms: rows > 0 && !gone ? null : Math.round(first - from), ...(rows > 0 && !gone ? { end: 'left' as const, gaveUpMs: Math.round(now() - from) } : {}), doneMs: Math.round(last - from), askMs: a && Math.round(a.ms) });
  };
  const poll = setInterval(() => {
    const t = now();
    if (rows > 0) {
      if (document.querySelectorAll('.dl-item').length < rows) end();
      else if (t - from > GONE_TIMEOUT) end();
    } else if ((first && t - last > QUIET_MS) || t - from > PRESS_TIMEOUT) end();
  }, 50);
  mo.observe(document.body, WATCH);
  stopPress = end;
}

// ---- start ----

export const feelRows = (): FeelRow[] => all.slice();

export function startFeel(to: Send | null): void {
  if (send || typeof MutationObserver === 'undefined') return;
  send = to ?? (() => Promise.resolve());
  const on = { capture: true, passive: true } as const;
  addEventListener('pointerup', () => { press = { at: now() }; }, on);
  addEventListener('keydown', (e) => { if (!e.repeat) press = { at: now() }; }, on);
  addEventListener('click', (e) => {
    if (now() - press.at > 700) press = { at: now() }; // a click with no pointer or key before it (a TV's OK, a screen reader)
    const el = (e.target as Element | null)?.closest?.('[data-testid]');
    const b = el && (el.matches('button, a, input, [role]') || el.classList.contains('btn') || !!(e.target as Element).closest('button, a, [role="button"]')) ? el : null;
    if (b) watchPress(b.getAttribute('data-testid')!, press.at);
  }, on);

  let key = placeKey();
  shown = pageNow();
  onRoute(() => {
    const p = pathNow().split('?')[0]!;
    if (placeKey() === key) return;
    key = placeKey();
    stopPress = null; // (its own timer ends it)
    if (wait) done('left');
    if (isPlay(p)) {
      pageRun++;
      moved = false;
      const from = since(PRESS_MS);
      begin({ k: 'start', what: placeOf(p), from, t0: from, at: null });
    } else watchPage(p, since(PRESS_MS));
  });
  const media = (n: string, f: (v: HTMLVideoElement) => void) =>
    document.addEventListener(n, (e) => { const v = e.target as HTMLVideoElement; if (v?.tagName === 'VIDEO' && v === playerVideo()) f(v); }, true);
  media('seeking', onSeeking);
  media('timeupdate', (v) => { if (!v.seeking && !v.paused) ran = v.currentTime; });
  // the same film on a new stream: another sound, another quality, burned-in subtitles
  media('emptied', () => { if (moved && !wait && now() - press.at < SEEK_PRESS_MS) begin({ k: 'switch', what: 'stream', from: press.at, t0: press.at, at: null }); });
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState !== 'hidden') return;
    // no frames are drawn while hidden: what is being timed now would only count the time away
    if (wait) done('left');
    pageRun++;
    while (waiting.length) flush();
  });
  (window as unknown as { __evsiuFeel?: unknown }).__evsiuFeel = feelRows;
}

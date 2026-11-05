// Navigation frame probe (Settings > About > diagnostics, and e2e/b7-perf.spec.ts). While a D-pad / arrow key is being used (and for 400 ms
// after the last one) every animation frame's duration is recorded, plus main-thread long tasks (> 50 ms) and the time from each key press to
// the second frame after it (≈ the first frame that shows the move). Cheap when idle: one passive keydown listener, one PerformanceObserver.
const MAX = 1200;
let frames: number[] = [];
let tasks: number[] = [];
let keyToPaint: number[] = [];
let active = false;
let lastKey = 0;
let prev = 0;

function loop(now: number): void {
  if (now - lastKey > 400) {
    active = false;
    prev = 0;
    return;
  }
  if (prev) {
    frames.push(now - prev);
    if (frames.length > MAX) frames.shift();
  }
  prev = now;
  requestAnimationFrame(loop);
}

const pct = (a: number[], p: number): number => {
  if (!a.length) return 0;
  const s = a.slice().sort((x, y) => x - y);
  return s[Math.min(s.length - 1, Math.floor(p * s.length))];
};

export interface PerfSnap { frames: number; p50: number; p95: number; max: number; slow: number; long: number; longMax: number; keyToPaintP95: number; keys: number }
export function perfSnapshot(): PerfSnap {
  return {
    frames: frames.length, p50: Math.round(pct(frames, 0.5)), p95: Math.round(pct(frames, 0.95)), max: Math.round(Math.max(0, ...frames)),
    slow: frames.filter((f) => f > 33.5).length, long: tasks.length, longMax: Math.round(Math.max(0, ...tasks)),
    keyToPaintP95: Math.round(pct(keyToPaint, 0.95)), keys: keyToPaint.length,
  };
}
export function perfReset(): void {
  frames = [];
  tasks = [];
  keyToPaint = [];
}
export function perfLine(): string {
  const s = perfSnapshot();
  if (!s.frames) return 'no navigation measured yet (hold an arrow key on Home, then come back here)';
  return `${s.frames} frames, p50 ${s.p50} ms, p95 ${s.p95} ms, worst ${s.max} ms, ${s.slow} over 33 ms; ${s.long} long tasks (worst ${s.longMax} ms); key to picture p95 ${s.keyToPaintP95} ms over ${s.keys} keys`;
}

if (typeof window !== 'undefined') {
  (window as unknown as { __evsiuPerf?: unknown }).__evsiuPerf = { snapshot: perfSnapshot, reset: perfReset, line: perfLine };
  try {
    new PerformanceObserver((l) => {
      if (!active) return;
      for (const e of l.getEntries()) tasks.push(e.duration);
    }).observe({ entryTypes: ['longtask'] });
  } catch {
    /* no long-task entries on this engine */
  }
  window.addEventListener(
    'keydown',
    (e) => {
      if (!e.key.startsWith('Arrow')) return;
      const t0 = performance.now();
      lastKey = t0;
      if (!active) {
        active = true;
        requestAnimationFrame(loop);
      }
      requestAnimationFrame(() => requestAnimationFrame((t) => {
        keyToPaint.push(t - t0);
        if (keyToPaint.length > MAX) keyToPaint.shift();
      }));
    },
    { capture: true, passive: true },
  );
}

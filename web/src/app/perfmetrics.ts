// Batch 9: what this launch actually felt like, kept in memory for Settings > About (no devtools on a TV) and for tests.
//   lcp           largest contentful paint, text / pictures only (a hero trailer's first video frame counts as an LCP candidate in
//                 Chromium and would hide the picture's time; it is reported separately as lcpVideo)
//   firstPicture  the first <img> that finished loading; firstCard the first one inside a card
//   cls           cumulative layout shift of the launch
//   longTasks     main-thread tasks over 50 ms (count / total ms)
//   fromCache     the first page was drawn from the last-good page cache (data/pages.ts) before the BFF answered
// Never throws; every observer is optional (old engines lack some entry types).
export interface PerfSnapshot {
  lcp?: number;
  lcpVideo?: number;
  firstPicture?: number;
  firstCard?: number;
  cls: number;
  longTasks: number;
  longMs: number;
  fromCache: boolean;
  route: string;
}

const snap: PerfSnapshot = { cls: 0, longTasks: 0, longMs: 0, fromCache: false, route: '' };
let started = false;

export function noteFromCache(): void {
  snap.fromCache = true;
}

export function startPerfMetrics(): void {
  if (started || typeof window === 'undefined') return;
  started = true;
  snap.route = location.pathname;
  const obs = (type: string, fn: (e: PerformanceEntry) => void) => {
    try {
      new PerformanceObserver((l) => l.getEntries().forEach(fn)).observe({ type, buffered: true } as PerformanceObserverInit);
    } catch {
      /* entry type not supported here */
    }
  };
  obs('largest-contentful-paint', (e) => {
    const el = (e as PerformanceEntry & { element?: Element }).element;
    if (el?.tagName === 'VIDEO') snap.lcpVideo = e.startTime;
    else snap.lcp = e.startTime;
  });
  obs('layout-shift', (e) => {
    const ls = e as PerformanceEntry & { value: number; hadRecentInput: boolean };
    if (!ls.hadRecentInput) snap.cls += ls.value;
  });
  obs('longtask', (e) => {
    snap.longTasks++;
    snap.longMs += e.duration;
  });
  document.addEventListener(
    'load',
    (e) => {
      const t = e.target as HTMLElement | null;
      if (t?.tagName !== 'IMG') return;
      const now = performance.now();
      snap.firstPicture ??= now;
      if (snap.firstCard === undefined && t.closest('.card')) snap.firstCard = now;
    },
    { capture: true, passive: true },
  );
}

export const perfSnapshot = (): PerfSnapshot => ({ ...snap });

/** one line for Settings > About */
export function perfLine(s: PerfSnapshot = snap): string {
  const ms = (n: number | undefined) => (n === undefined ? 'n/a' : `${Math.round(n)} ms`);
  return `${s.route || '/'}: LCP ${ms(s.lcp)} · first picture ${ms(s.firstPicture)} · first card ${ms(s.firstCard)} · CLS ${s.cls.toFixed(3)} · long tasks ${s.longTasks} (${Math.round(s.longMs)} ms)${s.fromCache ? ' · from cache' : ''}`;
}

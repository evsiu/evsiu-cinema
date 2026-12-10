// One animated scroll for every focus-driven reveal (D-pad / keyboard): a single rAF loop moves every active scroller toward its target
// with an exponential ease-out (about 200 ms to settle), retargeted in place by the next call. A held key therefore keeps ONE continuous
// motion going instead of starting a new animation per press (native `behavior: 'smooth'` restarts, or snaps, when it is interrupted, which
// is the "skippy" feel on a TV), and a slow frame only makes the step bigger (time based), never slower to arrive.
// Writes are plain scrollLeft / scrollTop / scrollTo(x, y): no layout read happens inside the loop apart from the scroller's own offset.

type Scroller = Window | HTMLElement;
interface Job { el: Scroller; axis: 'x' | 'y'; pos: number; to: number; /** what the scroller read after our last write */ seen: number }

const jobs: Job[] = [];
let raf = 0;
let last = 0;
/** the time constant in ms: 95 % of the way after ~3 tau */
const TAU = 62;

const read = (j: Job): number => (j.el === window ? (j.axis === 'y' ? window.scrollY : window.scrollX) : (j.axis === 'y' ? (j.el as HTMLElement).scrollTop : (j.el as HTMLElement).scrollLeft));
function write(j: Job, v: number): void {
  if (j.el === window) window.scrollTo(j.axis === 'x' ? v : window.scrollX, j.axis === 'y' ? v : window.scrollY);
  else if (j.axis === 'y') (j.el as HTMLElement).scrollTop = v;
  else (j.el as HTMLElement).scrollLeft = v;
}

function instant(): boolean {
  const h = document.documentElement;
  return h.getAttribute('data-fx') === 'off' || (typeof matchMedia === 'function' && h.getAttribute('data-fx') !== 'full' && matchMedia('(prefers-reduced-motion: reduce)').matches);
}

function frame(now: number): void {
  raf = 0;
  const dt = Math.min(100, Math.max(1, now - last));
  last = now;
  const k = 1 - Math.exp(-dt / TAU);
  // every read first, then every write: a read straight after a write forces a synchronous style + layout, and with a row (x) and the page (y)
  // both moving that was several forced layouts per frame (on a Fire TV stick each one costs milliseconds of the 16 ms frame)
  const now0 = jobs.map(read);
  for (let i = jobs.length - 1; i >= 0; i--) {
    const j = jobs[i];
    // someone else moved it since our last write (a position restore, a finger, a jump): that wins, this animation stops
    if (Math.abs(now0[i] - j.seen) > 2) {
      jobs.splice(i, 1);
      continue;
    }
    const left = j.to - j.pos;
    if (Math.abs(left) < 0.6) {
      write(j, j.to);
      jobs.splice(i, 1);
      continue;
    }
    j.pos += left * k;
    const v = Math.round(j.pos * 2) / 2;
    write(j, v);
    // what the browser will report next frame: the value written (`to` is already clamped to the scroll range, and device-pixel snapping
    // moves it by well under the 2 px tolerance above), so no read-back here
    j.seen = v;
  }
  if (jobs.length) raf = requestAnimationFrame(frame);
}

/** Scroll `el` along `axis` to `to` (clamped by the browser). Retargets a running animation of the same scroller and axis. */
export function scrollTo(el: Scroller, axis: 'x' | 'y', want: number, now = false): void {
  const d = document.documentElement;
  const max = el === window ? (axis === 'y' ? d.scrollHeight - innerHeight : d.scrollWidth - innerWidth) : axis === 'y' ? (el as HTMLElement).scrollHeight - (el as HTMLElement).clientHeight : (el as HTMLElement).scrollWidth - (el as HTMLElement).clientWidth;
  const to = Math.max(0, Math.min(Math.max(0, max), want));
  const cur = jobs.find((j) => j.el === el && j.axis === axis);
  if (now || instant()) {
    if (cur) jobs.splice(jobs.indexOf(cur), 1);
    write({ el, axis, pos: 0, to, seen: 0 }, to);
    return;
  }
  if (cur) cur.to = to;
  else {
    const pos = read({ el, axis, pos: 0, to, seen: 0 });
    jobs.push({ el, axis, pos, to, seen: pos });
  }
  if (!raf) {
    last = performance.now();
    raf = requestAnimationFrame(frame);
  }
}

/** a finger or wheel took over: stop animating that scroller */
export function cancelScroll(el?: Scroller): void {
  for (let i = jobs.length - 1; i >= 0; i--) if (!el || jobs[i].el === el) jobs.splice(i, 1);
}


if (typeof window !== 'undefined') {
  const stop = (e: Event) => {
    const t = e.target;
    if (jobs.length) cancelScroll(t instanceof HTMLElement && jobs.some((j) => j.el === t) ? t : undefined);
  };
  window.addEventListener('wheel', stop, { capture: true, passive: true });
  window.addEventListener('touchstart', stop, { capture: true, passive: true });
}

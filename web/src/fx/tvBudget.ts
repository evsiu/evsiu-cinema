// TV cost budget for the swarm loader (docs/notes/firetv-perf-2026-11-06.md). Three small, independent pieces; SwarmLoader.tsx has a hook line for each.
//   1. DPR governor: a Fire TV WebView on a 4K stick reports DPR 2 for a 1920 css px page, so the 700 css px Prepare swarm was a 1400 x 1400
//      fragment shader (about 4x the pixels of DPR 1) at 30 fps. On a TV the swarm now starts at DPR 1 and may move up to 2 only on a box
//      that is not a Fire TV, whose GPU probe passed and whose screen is large, and only after a measured trial: if the trial's frame gaps
//      are not on target the decision is stored and it goes back to 1 for good (until the stored decision is cleared).
//   2. on-screen watch: no drawing while the tab is hidden or the loader is scrolled / covered out of the viewport.
//   3. a one-line summary for Settings > About.
// Everything is optional: no storage, no IntersectionObserver or no performance clock just means "no cap" / "always visible".
// (v3: what was stored before 28 Dec 2026 was measured while the whole canvas and a screen-sized light effect were redrawn every frame; a box
// is measured again now that only the bubbles are)
const KEY = 'evsiu-tv-dpr-v3'; // '1' = stay at 1 (trial failed or not allowed), '2' = DPR 2 proved itself on this box

function read(): string | null {
  try {
    return localStorage.getItem(KEY);
  } catch {
    return null;
  }
}
function write(v: string): void {
  try {
    localStorage.setItem(KEY, v);
  } catch {
    /* no storage */
  }
}

export const FIRE_TV = (): boolean => /AFT\w/.test(navigator.userAgent);

/** median of a list (the gaps are never empty when this is called) */
const median = (xs: number[]): number => {
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.floor(s.length / 2)]!;
};

export interface TvGovernor {
  /** the DPR the swarm may use: `want` unchanged off a TV, otherwise capped by the governor */
  cap(want: number, tv: boolean): number;
  /** feed every drawn frame's gap in ms (0 / negative / the first frame are ignored) */
  sample(gapMs: number, targetMs: number, tv: boolean): void;
}

const WINDOW = 45; // frames per decision window (1.5 s at 30 fps)
let line = 'not started';

/** one governor per SwarmLoader mount; the stored decision is shared */
export function createTvGovernor(probeOk: () => boolean | null, screenPx: () => number): TvGovernor {
  let level = read() === '2' ? 2 : 1;
  let trial = false;
  let gaps: number[] = [];
  let settled = false;
  return {
    cap(want, tv) {
      if (!tv) return want;
      return Math.max(1, Math.min(want, level));
    },
    sample(gapMs, targetMs, tv) {
      if (!tv || settled || gapMs <= 0) return;
      gaps.push(gapMs);
      if (gaps.length < WINDOW) return;
      const m = median(gaps);
      const ok = m <= targetMs * 1.15;
      gaps = [];
      if (trial) {
        // the DPR 2 trial just ran its window
        settled = true;
        level = ok ? 2 : 1;
        write(ok ? '2' : '1');
        line = `DPR ${level} (trial ${ok ? 'kept' : 'rejected'}), median frame ${m.toFixed(1)} ms`;
        return;
      }
      if (level === 2) {
        // a stored 2: keep it only while it still holds; one bad window sends it back to 1 for good
        settled = true;
        if (!ok) {
          level = 1;
          write('1');
        }
        line = `DPR ${level}, median frame ${m.toFixed(1)} ms`;
        return;
      }
      if (read() === null && ok && probeOk() === null && !FIRE_TV()) return; // the probe is still measuring: decide on the next window
      // level 1 and healthy: is a trial allowed at all?
      const allowed = read() === null && ok && probeOk() === true && screenPx() >= 2500 && !FIRE_TV();
      if (allowed) {
        trial = true;
        level = 2;
        line = 'DPR 2 trial running';
      } else {
        settled = true;
        if (read() === null) write('1');
        line = `DPR 1${FIRE_TV() ? ' (Fire TV: fixed)' : ''}, median frame ${m.toFixed(1)} ms`;
      }
    },
  };
}

const FPS_KEY = 'evsiu-tv-fps-v2'; // '30' = this box could not hold 60 (twice in a row); '30?' = once
/**
 * How often the loader draws on a TV or a device with light effects. At 30 on a 60 Hz screen every other refresh shows the same picture and
 * the bubbles look like they stutter (Zidoo, Edison, 22 and 28 Dec 2026). So every device whose GPU probe has not failed starts at 60, the
 * Fire TV too since a frame costs a few percent of what it did (swarmTiles.ts), and is measured on the time between screen refreshes; the first half second is left out (the
 * page is still starting). Only a box that misses twice in a row stays at 30 for good.
 */
export interface TvPace {
  fps(): 30 | 60;
  /** the gap between two animation frames, drawn or not */
  refresh(gapMs: number): void;
  /** measured, and it holds 60 */
  held(): boolean;
}
export function createTvPace(probe: () => boolean | null): TvPace {
  const get = () => {
    try {
      return localStorage.getItem(FPS_KEY);
    } catch {
      return null;
    }
  };
  const set = (v: string | null) => {
    try {
      if (v === null) localStorage.removeItem(FPS_KEY);
      else localStorage.setItem(FPS_KEY, v);
    } catch {
      /* no storage */
    }
  };
  let fps: 30 | 60 = probe() === false || get() === '30' ? 30 : 60;
  let gaps: number[] = [];
  let lead = 0;
  let settled = fps === 30;
  return {
    fps: () => fps,
    held: () => settled && fps === 60,
    refresh(gapMs) {
      if (settled || gapMs <= 0) return;
      if (lead < 500) return void (lead += gapMs);
      gaps.push(gapMs);
      if (gaps.length < 90) return;
      settled = true;
      const m = median(gaps);
      gaps = [];
      if (m <= 21) set(null);
      else {
        fps = 30;
        set(get() === '30?' ? '30' : '30?');
      }
    },
  };
}

/** one-line state for Settings > About */
export function swarmBudgetLine(): string {
  return line;
}

/** true while the canvas is worth drawing: tab visible and (when the engine can tell) inside the viewport */
export function watchOnScreen(el: Element): { on(): boolean; stop(): void } {
  let inView = true;
  let io: IntersectionObserver | null = null;
  try {
    if (typeof IntersectionObserver !== 'undefined') {
      io = new IntersectionObserver((es) => {
        for (const e of es) inView = e.isIntersecting;
      });
      io.observe(el);
    }
  } catch {
    io = null;
  }
  return {
    on: () => inView && !document.hidden,
    stop: () => io?.disconnect(),
  };
}

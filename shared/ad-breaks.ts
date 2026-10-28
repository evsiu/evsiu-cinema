// Where a show or film can take an ad break: roughly every N minutes of the picture, nudged onto a natural seam (a chapter start,
// the start of a commercial marker) and never into an intro / recap / outro, the first minutes, or the last minutes (credits).
import type { MediaSegment } from './types';

export interface BreakInput { durationSec: number; everyMin: number; chapters: readonly { startSec: number }[]; segments: readonly MediaSegment[] }

const FIRST_MIN_SEC = 300; // nothing in the first 5 minutes
const LAST_MIN_SEC = 300; // nor in the last 5

export function planBreaks({ durationSec, everyMin, chapters, segments }: BreakInput): number[] {
  const every = everyMin * 60;
  if (!(every > 0) || !(durationSec > FIRST_MIN_SEC + LAST_MIN_SEC)) return [];
  const credits = segments.filter((s) => s.type === 'Outro').map((s) => s.startSec);
  const end = Math.min(durationSec - LAST_MIN_SEC, ...(credits.length ? [Math.min(...credits) - 30] : [Infinity]));
  const blocked = segments.filter((s) => s.type === 'Intro' || s.type === 'Recap' || s.type === 'Outro' || s.type === 'Preview');
  const inBlocked = (t: number) => blocked.some((s) => t >= s.startSec - 2 && t <= s.endSec + 2);
  // seams: chapter starts, and the starts of commercial markers (a file that carries its own ad slots)
  const seams = [...chapters.map((c) => c.startSec), ...segments.filter((s) => s.type === 'Commercial').map((s) => s.startSec)].filter((t) => t >= FIRST_MIN_SEC && t <= end && !inBlocked(t)).sort((a, b) => a - b);
  const reach = Math.min(240, every / 3);
  const out: number[] = [];
  for (let k = 1; k * every <= end; k++) {
    const target = k * every;
    if (target < FIRST_MIN_SEC) continue;
    let best: number | undefined;
    for (const s of seams) if (Math.abs(s - target) <= reach && (best === undefined || Math.abs(s - target) < Math.abs(best - target))) best = s;
    let p = best ?? target;
    if (inBlocked(p)) {
      const hit = blocked.find((s) => p >= s.startSec - 2 && p <= s.endSec + 2)!;
      p = hit.endSec + 3; // right after the intro / recap
      if (p > end) continue;
    }
    if (out.length && p - out[out.length - 1]! < every * 0.6) continue;
    out.push(Math.round(p));
  }
  return out;
}

/** the first planned break that playback has just reached (within `window` s) and not yet taken; points far behind the playhead count as passed */
export function dueBreak(plan: readonly number[], taken: ReadonlySet<number>, now: number, window = 8): { due?: number; passed: number[] } {
  const passed = plan.filter((p) => !taken.has(p) && now > p + window);
  const due = plan.find((p) => !taken.has(p) && now >= p && now <= p + window);
  return { due, passed };
}

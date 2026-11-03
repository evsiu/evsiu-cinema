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
    // right after the intro / recap; back-to-back blocks (a recap straight into the intro) are cleared one after the other
    for (let guard = 0; guard < blocked.length + 1 && inBlocked(p); guard++) p = blocked.find((s) => p >= s.startSec - 2 && p <= s.endSec + 2)!.endSec + 3;
    if (p > end || inBlocked(p)) continue;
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

/**
 * Break detection from two consecutive polls of the playhead (`prev` -> `now`, `wallSec` of real time apart).
 * - A point the picture PLAYED THROUGH (prev < p <= now, the playhead moved no faster than real time plus a little) is due, however late
 *   the poll was: a main-thread stall of several seconds on a TV used to push the playhead past the old fixed 8 s window and drop the break.
 * - A point the playhead JUMPED over (a seek, a chapter skip, a resume at a saved position, a new session) counts as taken, and so does a
 *   point the playhead landed just behind: nothing is shown for a position you skipped to.
 * - Points that were already behind `prev` and not taken (first tick of a session) count as passed.
 */
export function breakTick(plan: readonly number[], taken: ReadonlySet<number>, prev: number, now: number, wallSec: number, rate = 1): { due?: number; passed: number[] } {
  const advanced = now - prev;
  const jumped = advanced < -0.5 || advanced > Math.max(0, wallSec) * Math.max(1, rate) * 1.5 + 2;
  const open = plan.filter((p) => !taken.has(p));
  if (jumped) return { passed: open.filter((p) => p <= now) };
  const due = open.find((p) => p > prev && p <= now);
  return { due, passed: open.filter((p) => p <= prev || (due !== undefined && p <= now && p !== due)) };
}

/**
 * "Automatic" spacing from the running time. Broadcast and streaming TV cut a half-hour show into acts of about 7-9 minutes, an
 * hour-long drama into acts of 10-14, and a film is broken (if at all) about every 25 minutes at a scene seam. planBreaks then moves
 * each point onto the nearest chapter / commercial marker within a third of the spacing, and keeps it out of intros, recaps, credits,
 * the first five minutes and the last five.
 */
export function suggestEveryMin(durationSec: number): number {
  const m = durationSec / 60;
  if (m < 35) return 8;
  if (m < 75) return 12;
  return 25;
}

/**
 * A live channel without ad markers: break points follow the clock the way a broadcaster's do. Pods sit on the quarter hours (the
 * hour, the half hour, the segments in between), so a break is due at the first quarter-hour mark after `everyMin` has passed since
 * the last one (or since you tuned in), and for 25 seconds from that mark; never in the first minute after tuning in.
 */
export function liveBreakDue(nowMs: number, sinceMs: number, everyMin: number, windowSec = 25): boolean {
  if (!(everyMin > 0) || nowMs - sinceMs < Math.max(60_000, everyMin * 60_000 - 5 * 60_000)) return false;
  const q = 15 * 60_000;
  const mark = Math.floor(nowMs / q) * q;
  if (nowMs - mark > windowSec * 1000) return false;
  // the mark itself must come after the full interval (minus the 5 minutes a quarter-hour snap can borrow)
  return mark - sinceMs >= everyMin * 60_000 - q / 2;
}

/**
 * What the ad logic must remember across a play's re-created sessions. An audio or subtitle switch, a burn-in and every recovery
 * make a new playback session (a new VideoPlayer), so refs inside the player forgot which break had been shown: the pre-roll played
 * again after each switch and a mid-roll point was taken a second time when the new session resumed within its window.
 * Lives in the page that outlives those sessions; keyed by item so the next episode starts clean.
 */
export class AdMemory {
  private item = '';
  private pre = false;
  private taken = new Set<number>();
  private select(itemId: string): void {
    if (itemId !== this.item) { this.item = itemId; this.pre = false; this.taken = new Set(); }
  }
  /** true the first time it is asked for this item (the pre-roll is due); false for every later session of the same item */
  claimPreRoll(itemId: string): boolean {
    this.select(itemId);
    if (this.pre) return false;
    this.pre = true;
    return true;
  }
  /** the break points already taken or passed for this item (shared across sessions) */
  takenFor(itemId: string): Set<number> {
    this.select(itemId);
    return this.taken;
  }
}

// Pausing a live channel (timeshift) and keeping it watchable: pure rules, used by the player and unit-tested.
// A paused live picture is only resumable seamlessly while the spot you paused at either still lies inside the window the relay
// serves, or the data we already hold for it reaches into that window (so the next segment can still be fetched). Past that, resuming
// would stall or silently skip ahead, so the player says so and rejoins the live edge instead.
export interface Span { a: number; b: number }

const EDGE_BACK = 4; // seconds behind the newest segment when rejoining live
const MARGIN = 1.5;

/** where to continue after a pause: `null` = right where it stopped, otherwise the time to seek to (the live edge) */
export function liveResumeTarget(pos: number, seekable: Span | null, buffered: readonly Span[]): number | null {
  if (!seekable) return null;
  if (pos >= seekable.a + MARGIN) return null; // still inside the served window
  const held = buffered.find((r) => pos >= r.a - 0.25 && pos <= r.b + 0.25);
  if (held && held.b >= seekable.a - 0.5) return null; // what we hold joins the served window: continues without a gap
  return Math.max(seekable.a, seekable.b - EDGE_BACK);
}

/** seconds until a paused spot can no longer be resumed in place (null = not at risk or unknown); drives the honest "paused" note */
export function pauseTimeLeft(pos: number, seekable: Span | null, buffered: readonly Span[]): number | null {
  if (!seekable) return null;
  const held = buffered.find((r) => pos >= r.a - 0.25 && pos <= r.b + 0.25);
  const reach = Math.max(pos, held?.b ?? pos); // how far we can play without fetching anything
  return Math.max(0, Math.round(reach - seekable.a));
}

/** "Paused — 12 s behind live. Resumes from here for about 20 s more." */
export function pauseNote(behindSec: number, left: number | null): string {
  const behind = behindSec >= 60 ? `${Math.floor(behindSec / 60)} min ${Math.round(behindSec % 60)} s` : `${Math.round(behindSec)} s`;
  if (left === null || left > 45) return `Paused, ${behind} behind live`;
  if (left <= 2) return `Paused, ${behind} behind live. This spot is about to expire; play rejoins live`;
  return `Paused, ${behind} behind live. Resumes from here for about ${left} s more`;
}

/**
 * The live seek bar without the sawtooth (port of the Android player's core/Live.kt LiveBarSmoother). The served window moves a whole
 * segment at each playlist refresh while the picture moves on smoothly, so the playhead drawn against the raw window slid along for a
 * few seconds and snapped back by a segment, over and over. Each edge is carried forward at wall-clock speed between refreshes and eased
 * toward the stepped value; a real move (a seek, a new channel) snaps. For drawing only: seeks keep using the raw window.
 */
export class LiveWindowSmoother {
  private a = NaN;
  private b = NaN;
  private at = NaN;
  static SNAP = 25; // s: bigger than any segment step
  static EASE = 6; // s: a segment step spreads over this long

  update(nowSec: number, raw: Span): Span {
    const dt = Number.isNaN(this.at) ? 0 : Math.max(0, Math.min(5, nowSec - this.at));
    this.at = nowSec;
    const k = Math.min(1, dt / LiveWindowSmoother.EASE);
    const follow = (cur: number, to: number) => {
      if (Number.isNaN(cur) || Math.abs(to - cur) > LiveWindowSmoother.SNAP) return to;
      const carried = cur + dt;
      return carried + (to - carried) * k;
    };
    this.a = follow(this.a, raw.a);
    this.b = follow(this.b, raw.b);
    return { a: this.a, b: Math.max(this.a, this.b) };
  }
}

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

/** "Paused, 12 s behind live" (and a warning when the spot is about to leave the window; no countdown: no time estimates in the UI) */
export function pauseNote(behindSec: number, left: number | null): string {
  const behind = behindSec >= 60 ? `${Math.floor(behindSec / 60)} min ${Math.round(behindSec % 60)} s` : `${Math.round(behindSec)} s`;
  if (left !== null && left <= 10) return `Paused, ${behind} behind live. This spot is about to expire; play rejoins live`;
  return `Paused, ${behind} behind live`;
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

/** the window must hold at least this much for Start from beginning inside it to mean anything (Fire TV: LiveShift.MIN_START_OVER_WINDOW_MS) */
export const MIN_START_OVER_WINDOW = 30;

/** a playlist piece as the player knows it: where it sits on the media timeline, and its own clock (EXT-X-PROGRAM-DATE-TIME, ms) */
export interface ClockedPiece { start: number; duration: number; programDateTime?: number | null }

/**
 * Where a wall-clock moment is on the media timeline, read from the pieces' own clocks (every kept channel carries one: the server stamps
 * the time it saw a piece when the channel gives none). Null when no piece carries a clock, or the moment is before the first piece or
 * after the last.
 */
export function positionOfTime(wallMs: number, pieces: readonly ClockedPiece[]): number | null {
  for (const f of pieces) {
    const pdt = f.programDateTime;
    if (pdt == null || !Number.isFinite(pdt)) continue;
    if (wallMs < pdt) return null; // before this clocked piece (and past the previous one: a gap, or before the first)
    if (wallMs < pdt + f.duration * 1000) return f.start + (wallMs - pdt) / 1000;
  }
  return null;
}

/** the wall-clock moment on screen at media position `pos`, from the pieces' own clocks; null without a clock there */
export function timeOfPosition(pos: number, pieces: readonly ClockedPiece[]): number | null {
  for (const f of pieces) {
    const pdt = f.programDateTime;
    if (pdt == null || !Number.isFinite(pdt)) continue;
    if (pos >= f.start && pos < f.start + f.duration) return pdt + (pos - f.start) * 1000;
  }
  return null;
}

/**
 * The programme on screen and the one after it, for the moment the picture shows (not the wall clock: a viewer a minute behind, or
 * rewound into the show before, sees that show; 15 Dec: the bar kept the show it was opened on after it ended, and Start from beginning
 * went away at the change).
 */
export function programmeAt<P extends { start: string; end: string }>(progs: readonly P[], wallMs: number): { now?: P; next?: P } {
  const list = progs.filter((p) => Number.isFinite(Date.parse(p.start)) && Number.isFinite(Date.parse(p.end))).sort((x, y) => Date.parse(x.start) - Date.parse(y.start));
  const now = list.find((p) => Date.parse(p.start) <= wallMs && wallMs < Date.parse(p.end));
  const after = now ? Date.parse(now.end) : wallMs;
  const next = list.find((p) => Date.parse(p.start) >= after && p !== now);
  return { ...(now ? { now } : {}), ...(next ? { next } : {}) };
}

/** a channel is tuned at most this far behind what is on air (ms) */
const TUNE_LAG_MS = 90_000;
/**
 * The same, for a channel tuned just after its programme changed: the picture runs some seconds behind, so it still shows the end of the
 * programme before, which nobody listed (the play answer starts with the one on now). The bar then had no title and no Record until the
 * picture caught up (seen 24 Dec 2026 in a test that ran at 23:00:06). The programme that was on when the channel was tuned stands in.
 */
export function programmeOnScreen<P extends { start: string; end: string }>(progs: readonly P[], wallMs: number, tuned: P | undefined): { now?: P; next?: P } {
  const at = programmeAt(progs, wallMs);
  const start = Date.parse(tuned?.start ?? '');
  if (at.now || !at.next || Date.parse(at.next.start) !== start || start - wallMs > TUNE_LAG_MS) return at;
  return programmeAt(progs, start);
}

/** programmes merged (a fresher listing wins where they overlap), the ones that ended more than `keepMs` before `nowMs` dropped */
export function mergeProgrammes<P extends { start: string; end: string }>(had: readonly P[], fresh: readonly P[], nowMs: number, keepMs = 8 * 3600_000): P[] {
  const by = new Map<number, P>();
  const overlaps = (a: P, b: P) => Date.parse(a.start) < Date.parse(b.end) && Date.parse(b.start) < Date.parse(a.end);
  // an older listing's programme that a fresh one overlaps was re-scheduled: the fresh one stands
  for (const p of [...had.filter((h) => !fresh.some((f) => overlaps(f, h))), ...fresh]) {
    const s = Date.parse(p.start);
    if (Number.isFinite(s) && Date.parse(p.end) > nowMs - keepMs) by.set(s, p);
  }
  return [...by.values()].sort((x, y) => Date.parse(x.start) - Date.parse(y.start));
}

/**
 * The live window as the player should use it (draw, seek, label): from just inside the first piece (hls.js loads nothing for a seek to
 * the exact start of the window, before the first piece's first frame: Start from beginning sat loading forever, 15 Dec) to the live
 * position, where the player plays "live" (hls.js liveSyncPosition, a few pieces behind the newest; Safari's own seekable end). Using
 * the newest piece's end as "live" left every viewer "−0:49 behind live" right after joining and Watch live landing short.
 */
export function liveSpan(seekable: Span | null, firstPieceStart: number | null, syncPosition: number | null | undefined): Span | null {
  if (!seekable || !(seekable.b > seekable.a)) return null;
  const a = Math.min(seekable.b, Math.max(seekable.a, firstPieceStart ?? seekable.a) + 0.3);
  const sync = syncPosition != null && Number.isFinite(syncPosition) ? syncPosition : seekable.b;
  const b = Math.max(a, Math.min(seekable.b - 0.5, sync));
  return { a, b };
}

/** behind live by less than this is "live" (the live position steps a whole piece at each playlist refresh while the picture moves on) */
export function liveTolerance(targetDuration: number | null | undefined): number {
  const td = targetDuration && Number.isFinite(targetDuration) && targetDuration > 0 ? targetDuration : 6;
  return Math.max(8, Math.ceil(td * 1.2) + 1);
}

/**
 * Start from beginning: the programme's start on the media timeline, by the pieces' own clocks (or, where the player only knows the
 * clock of the stream's start, Safari's getStartDate, by that). Offered only when what is kept reaches back to the programme's start:
 * a "start" that is really somewhere in the middle is not the beginning (15 Dec: Edison saw it land on a random earlier moment).
 * Null: not kept from the start, no clock, or the viewer is already there.
 */
export function startOverTarget(programStartMs: number, win: Span | null, pos: number, clock: { pieces?: readonly ClockedPiece[]; startDateMs?: number | null }): { to: number } | null {
  if (!win || !Number.isFinite(programStartMs) || win.b - win.a < MIN_START_OVER_WINDOW) return null;
  let at: number | null = null;
  if (clock.pieces?.some((f) => f.programDateTime != null)) at = positionOfTime(programStartMs, clock.pieces);
  else if (clock.startDateMs != null && Number.isFinite(clock.startDateMs)) at = (programStartMs - clock.startDateMs) / 1000;
  // (before the live position, or where the viewer already plays: hls.js can run ahead of its own sync point)
  if (at === null || at < win.a - 1 || at >= Math.max(win.b, pos)) return null;
  const to = Math.max(win.a, at);
  if (Math.abs(pos - to) < 3) return null;
  return { to };
}

/** the bar's behind-live label: nothing at live (within `tolerance` s), else "−m:ss" (or "−h:mm:ss") behind it (Fire TV: LiveShift.behindLabel) */
export function behindLabel(behindSec: number, tolerance = 8): string {
  if (behindSec <= tolerance) return '';
  const s = Math.floor(behindSec);
  const pad = (n: number) => String(n).padStart(2, '0');
  return s >= 3600 ? `−${Math.floor(s / 3600)}:${pad(Math.floor((s % 3600) / 60))}:${pad(s % 60)}` : `−${Math.floor(s / 60)}:${pad(s % 60)}`;
}

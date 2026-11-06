// Resume reliability helpers (pure; shared by the player, the BFF and their tests). See docs/resume-reliability-2026-11-05.md.

/**
 * A play that resumed from a saved point starts a few seconds BEFORE it (resumeStart's rewind). If the person leaves again before the
 * playhead got back to the saved point, the report is of the rewound spot, and saving it would move the resume point back by the rewind
 * every time the title is opened and closed ("it creeps backwards"). Until the playhead has passed the saved point, a report that sits
 * between the start of this play and the saved point keeps the saved point.
 *
 * `from`: the ledger's position when this play began (only for a play that resumed by itself: not Start over, not a quality switch).
 * Returns the position to record.
 */
export function holdResumePoint(positionSec: number, o: { startSec: number; from?: number; passed?: boolean }): number {
  const from = o.from;
  if (!from || o.passed || from <= 0) return positionSec;
  // between the rewound start (minus a second of slack) and the saved point: still on the way back to where it stopped
  if (positionSec >= o.startSec - 1 && positionSec < from) return from;
  return positionSec;
}

/** Has this play's playhead reached (or passed) the saved point? After that, any position is the person's own (a seek back is real). */
export function reachedResumePoint(positionSec: number, from?: number): boolean {
  return !from || positionSec >= from;
}

/**
 * The position of a file that was replaced (the healer swapped it, a better release was imported): same cut (durations within
 * tolerance) keeps the seconds; a different length maps by fraction, so the person lands at about the same scene.
 * Unknown durations on either side keep the seconds.
 */
export function mapResumePosition(positionSec: number, oldDurationSec: number | undefined, newDurationSec: number | undefined): number {
  if (!oldDurationSec || !newDurationSec || oldDurationSec <= 0 || newDurationSec <= 0 || positionSec <= 0) return positionSec;
  const tol = Math.max(30, oldDurationSec * 0.015);
  if (Math.abs(newDurationSec - oldDurationSec) <= tol) return positionSec;
  return Math.max(0, Math.min(newDurationSec - 1, (positionSec / oldDurationSec) * newDurationSec));
}

/**
 * Put a device timestamp on the server's clock. The device sends `at` (when the position was read) and `sentAt` (its clock when the
 * report left); the difference to the server's clock is the skew. A queued report keeps its age (`now - sentAt` is ~0 for a live one).
 * Never in the future, never older than a week. Without `sentAt` the device clock is trusted only within +-5 minutes of the server's.
 */
export function serverStamp(now: number, at?: number, sentAt?: number): number {
  if (!at || !Number.isFinite(at)) return now;
  let t = at;
  if (sentAt && Number.isFinite(sentAt)) t = at + (now - sentAt);
  else if (Math.abs(at - now) > 5 * 60_000 && at > now) t = now;
  return Math.min(now, Math.max(t, now - 7 * 86_400_000));
}

/**
 * Should the player report this position? Before the playhead has got to a resume point (hls.js seeks to `startPosition` only after the
 * first segment; a native player after loadedmetadata) the element reads 0.x s: reporting that would tell the server "back at the start".
 * A stream that really plays from the start (the seek failed) is trusted once it has played 8 s, so nothing is ever left unsaved.
 */
export function positionTrusted(positionSec: number, o: { startSec: number; reached: boolean }): boolean {
  if (o.reached) return true;
  return !(positionSec < 8 && o.startSec - positionSec > 30);
}

/** What the player knows about the last report, for the Settings > About line */
export interface ResumeDiag {
  itemId: string;
  positionSec: number;
  event: string;
  /** device clock, ms epoch */
  at: number;
}

/** "12:03 from this app, 5 s ago" */
export function describeAge(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 90) return `${s} s ago`;
  const m = Math.round(s / 60);
  if (m < 90) return `${m} min ago`;
  const h = Math.round(m / 60);
  if (h < 48) return `${h} h ago`;
  return `${Math.round(h / 24)} d ago`;
}

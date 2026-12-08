// Resume math. Jellyfin stores positions in ticks (1 tick = 100 ns).

const TICKS_PER_SECOND = 10_000_000;
export const ticksToSec = (t: number | null | undefined): number => (t ? t / TICKS_PER_SECOND : 0);

export interface ResumeConfig {
  /** below this percentage we start from the beginning (Jellyfin default MinResumePct = 5) */
  minResumePct: number;
  /** at/above this percentage the item counts as played (Jellyfin default MaxResumePct = 90) */
  maxResumePct: number;
  /** items shorter than this never resume (Jellyfin default MinResumeDurationSeconds = 300) */
  minResumeDurationSec: number;
  /** this far in (seconds) counts as started even under minResumePct: 5 % of a 3-hour film is 9 minutes */
  minResumeSec?: number;
}

/** a full minute in is "started" (Continue Watching, Resume) even before 5 %; Jellyfin's 5 % alone hid a long film stopped at 1:18 (8 Dec 2026) */
export const RESUME_MIN_SEC = 60;

const JELLYFIN_RESUME_DEFAULTS: ResumeConfig = { minResumePct: 5, maxResumePct: 90, minResumeDurationSec: 300, minResumeSec: RESUME_MIN_SEC };

export type ResumeDecision = 'start' | 'resume' | 'played';

export function resumeDecision(positionSec: number, durationSec: number, cfg: ResumeConfig = JELLYFIN_RESUME_DEFAULTS): ResumeDecision {
  if (!durationSec || durationSec <= 0) return 'start';
  if (durationSec < cfg.minResumeDurationSec) return positionSec >= durationSec * (cfg.maxResumePct / 100) ? 'played' : 'start';
  const pct = (positionSec / durationSec) * 100;
  if (pct >= cfg.maxResumePct) return 'played';
  if (pct < cfg.minResumePct && !(cfg.minResumeSec && positionSec >= cfg.minResumeSec)) return 'start';
  return 'resume';
}

export function formatClock(sec: number): string {
  const s = Math.max(0, Math.floor(sec));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const ss = String(s % 60).padStart(2, '0');
  return h ? `${h}:${String(m).padStart(2, '0')}:${ss}` : `${m}:${ss}`;
}

export function formatRuntime(min?: number): string {
  if (!min) return '';
  const h = Math.floor(min / 60);
  const m = min % 60;
  return h ? (m ? `${h}h ${m}m` : `${h}h`) : `${m}m`;
}

export function remainingLabel(positionSec: number, durationSec: number): string {
  const left = Math.max(0, Math.round((durationSec - positionSec) / 60));
  if (left < 1) return 'Less than a minute left';
  return `${formatRuntime(left)} left`;
}

/** Progress is reported every `intervalSec` (10 s) while playing. */
export function progressReportDue(lastReportAtMs: number | null, nowMs: number, intervalSec = 10): boolean {
  return lastReportAtMs === null || nowMs - lastReportAtMs >= intervalSec * 1000;
}

/** Which media segment (if any) the playhead is in, for Skip Intro / Skip Credits. */
export function activeSegment<T extends { startSec: number; endSec: number }>(segments: T[], positionSec: number): T | undefined {
  return segments.find((s) => positionSec >= s.startSec && positionSec < s.endSec - 0.5);
}

/** Trickplay: which sprite sheet and which tile within it for a scrub position. */
export function trickplayTile(positionSec: number, tp: { intervalSec: number; tileCols: number; tileRows: number; count: number }): { sheet: number; col: number; row: number } {
  const idx = Math.max(0, Math.min(tp.count - 1, Math.floor(positionSec / tp.intervalSec)));
  const perSheet = tp.tileCols * tp.tileRows;
  const sheet = Math.floor(idx / perSheet);
  const within = idx % perSheet;
  return { sheet, col: within % tp.tileCols, row: Math.floor(within / tp.tileCols) };
}

// ---------- the Play / Resume / Watch again button ----------
// One rule for every Play button, Up Next card and menu: the label, the ring and the "time left" all come from here, and the
// thresholds are the ones the server uses to decide where Play starts (resumeDecision, Jellyfin's 5 % / 90 % / 300 s), so a
// button that says Resume always resumes and one that says Play always starts at the beginning.
export type PlayCtaKind = 'play' | 'resume' | 'again';
export interface PlayCta {
  kind: PlayCtaKind;
  /** 0..1 of the ring that is lit: 0 for Play, the watched fraction for Resume, 1 for Watch again */
  fraction: number;
  /** "Play" | "Resume" | "Watch again" */
  label: string;
  /** "1h 12m left" while partly watched, else '' */
  left: string;
}
export function playCta(i: { progress?: number; played?: boolean; runtimeSec?: number; positionSec?: number }): PlayCta {
  const p = Number.isFinite(i.progress) ? Math.max(0, Math.min(1, i.progress!)) : 0;
  const runtimeSec = i.runtimeSec && i.runtimeSec > 0 ? i.runtimeSec : 0;
  // the server never resumes an item shorter than 5 minutes; a runtime that is not known does not block resuming
  const resumable = runtimeSec === 0 || runtimeSec >= JELLYFIN_RESUME_DEFAULTS.minResumeDurationSec;
  const pct = p * 100;
  // started = 5 % in, or a minute in (the same rule as the ledger's, shared/ledger.ts resumable)
  const posSec = i.positionSec ?? (runtimeSec ? p * runtimeSec : 0);
  const started = p > 0 && (pct >= JELLYFIN_RESUME_DEFAULTS.minResumePct || posSec >= RESUME_MIN_SEC);
  if (pct >= JELLYFIN_RESUME_DEFAULTS.maxResumePct || (i.played && !(resumable && started))) return { kind: 'again', fraction: 1, label: 'Watch again', left: '' };
  if (resumable && started) return { kind: 'resume', fraction: p, label: 'Resume', left: runtimeSec ? remainingLabel(p * runtimeSec, runtimeSec) : '' };
  return { kind: 'play', fraction: 0, label: 'Play', left: '' };
}

/** Where playback starts for a saved position: a few seconds earlier, so the sentence being spoken when it stopped is heard again (no rewind near the very start). */
export const RESUME_REWIND_SEC = 4;
export function resumeStart(positionSec: number, rewindSec = RESUME_REWIND_SEC): number {
  return positionSec > rewindSec * 4 ? Math.max(0, positionSec - rewindSec) : positionSec;
}

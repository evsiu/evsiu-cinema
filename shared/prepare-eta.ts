// What the Preparing screen may honestly say about time (pure; tests/unit/r33-prepare-eta.test.ts).
//
// Only a release that is really loading has numbers (Radarr / Sonarr's queue: size, sizeleft, timeleft). Everything before it
// (finding a source, waiting for approval) and after it (adding to the library) has no measurable progress, so the screen shows
// the step and the elapsed time instead of a made-up percentage. The speed is measured from the bytes that really arrived
// between polls; the estimate is bytes left ÷ that speed, and falls back to Radarr / Sonarr's own `timeleft` until two samples exist.
import type { PrepareEvent } from './types';
import type { Stamped } from './prepare-budget';

export interface Measure {
  /** a release is loading and its size is known */
  measured: boolean;
  /** 0..1 of the real download (only when measured) */
  fraction: number;
  sizeBytes?: number;
  doneBytes?: number;
  leftBytes?: number;
  /** bytes per second over the recent samples (needs two polls that moved) */
  speedBps?: number;
  /** seconds left: from the measured speed, else the arr's own estimate */
  etaSec?: number;
  etaFrom?: 'speed' | 'arr';
}

/** window of samples used for the speed: long enough to smooth the poll interval, short enough to follow a slowdown */
const WINDOW_MS = 90_000;

export function measure(events: Stamped[]): Measure {
  const last = events[events.length - 1]?.e as PrepareEvent | undefined;
  if (!last || last.stage !== 'downloading' || !last.sizeBytes || last.leftBytes === undefined) return { measured: false, fraction: 0 };
  const size = last.sizeBytes;
  const left = Math.min(size, Math.max(0, last.leftBytes));
  const at = events[events.length - 1]!.at;
  // samples of the current download only (the same size), inside the window
  const pts = events.filter((x) => x.e.stage === 'downloading' && x.e.sizeBytes === size && x.e.leftBytes !== undefined && at - x.at <= WINDOW_MS);
  let speedBps: number | undefined;
  if (pts.length >= 2) {
    const a = pts[0]!;
    const dt = (at - a.at) / 1000;
    const moved = a.e.leftBytes! - left;
    if (dt >= 4 && moved > 0) speedBps = moved / dt;
  }
  let etaSec: number | undefined;
  let etaFrom: Measure['etaFrom'];
  if (speedBps) {
    etaSec = Math.ceil(left / speedBps);
    etaFrom = 'speed';
  } else if (last.etaSec !== undefined) {
    etaSec = last.etaSec;
    etaFrom = 'arr';
  }
  return { measured: true, fraction: size > 0 ? 1 - left / size : 0, sizeBytes: size, doneBytes: size - left, leftBytes: left, speedBps, etaSec, etaFrom };
}

export function fmtBytes(n: number): string {
  if (n >= 1e9) return `${(n / 1e9).toFixed(n >= 1e10 ? 0 : 1)} GB`;
  if (n >= 1e6) return `${Math.round(n / 1e6)} MB`;
  return `${Math.round(n / 1e3)} KB`;
}
export const fmtSpeed = (bps: number): string => `${fmtBytes(bps)}/s`;
export function fmtEta(sec: number): string {
  if (sec < 45) return 'under a minute';
  if (sec < 3600) return `about ${Math.max(1, Math.round(sec / 60))} min`;
  const h = Math.floor(sec / 3600);
  const m = Math.round((sec % 3600) / 60);
  return `about ${h} h${m ? ` ${m} min` : ''}`;
}
export function fmtElapsed(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

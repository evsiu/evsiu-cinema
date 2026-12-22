// One line per play in the server log ("play-report"), from every web/TV-browser player: how the play went, so a device
// is checked from one play without a debugger. The Android TV app sends its own (clients/android-tv core/PlayReport.kt).
// Read-only: nothing here changes a decision.
import { sendClientLog } from '../app/crumbs';

export interface PlayReportInfo {
  decision: string;
  protocol?: string;
  quality?: string;
  live: boolean;
  audioOut?: { codec: string; channels: number; passthrough: boolean };
  engine: string;
}

export interface PlayWatch {
  /** sends the report once (later calls do nothing) */
  end(): void;
}

/** what a Chromium/Gecko/WebKit build calls itself, short: "Chrome/83", "Firefox/148", "Safari" */
export function engineOf(ua: string): string {
  const m = /\b(Chrome|Firefox|Edg)\/(\d+)/.exec(ua);
  if (m) return `${m[1]}/${m[2]}`;
  return /Safari\//.test(ua) ? 'Safari' : 'other';
}

export function watchPlay(v: HTMLVideoElement, info: PlayReportInfo, now: () => number = () => performance.now()): PlayWatch {
  const opened = now();
  let firstFrameMs: number | null = null;
  let rebuffers = 0;
  let errors: string[] = [];
  let sent = false;
  const onPlaying = () => {
    if (firstFrameMs === null) firstFrameMs = Math.round(now() - opened);
  };
  const onWaiting = () => {
    if (firstFrameMs !== null && !v.seeking) rebuffers++;
  };
  const onError = () => {
    if (errors.length < 5) errors = [...errors, `media:${v.error?.code ?? '?'}`];
  };
  v.addEventListener('playing', onPlaying);
  v.addEventListener('waiting', onWaiting);
  v.addEventListener('error', onError);
  return {
    end() {
      if (sent) return;
      sent = true;
      v.removeEventListener('playing', onPlaying);
      v.removeEventListener('waiting', onWaiting);
      v.removeEventListener('error', onError);
      const q = typeof v.getVideoPlaybackQuality === 'function' ? v.getVideoPlaybackQuality() : null;
      // a play that never started and was left at once (a misclick) is not worth a line
      if (firstFrameMs === null && errors.length === 0) return;
      sendClientLog('play-report', {
        ...info,
        video: v.videoWidth ? `${v.videoWidth}x${v.videoHeight}` : null,
        firstFrameMs,
        watchedSec: Math.round(v.currentTime || 0),
        openSec: Math.round((now() - opened) / 1000),
        rebuffers,
        droppedFrames: q?.droppedVideoFrames ?? null,
        totalFrames: q?.totalVideoFrames ?? null,
        errors,
      });
    },
  };
}

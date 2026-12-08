// Speculative work for the next Play (round 6 "fastest video load"). Everything here is idempotent and cheap to call
// again; it runs on a 600 ms dwell over Play (title page) and again when Play is pressed, in parallel with the BFF's
// /api/play, so none of it sits on the critical path any more:
//   - the BFF hint: head + tail into the RAM head store and PlaybackInfo computed for this device (server/src/catalog/catalog.ts
//     hint → pbCache), so /api/play answers from RAM;
//   - the hls.js chunk, on browsers without native HLS (Chrome/Edge), which only needs it for remux/transcode sessions;
//   - the player chunk itself.
import type { CinemaSource } from '../../../shared/types';
import { preferHlsJs } from './hls';

let hlsP: Promise<unknown> | null = null;
let playerP: Promise<unknown> | null = null;

/** on unless a measurement harness injects window.__evsiuFastLoad = false before load (scripts/ttff.mjs "before" arm);
 * there is no URL or settings switch for it */
export const fastLoad = (): boolean => {
  try {
    return (window as unknown as { __evsiuFastLoad?: boolean }).__evsiuFastLoad !== false;
  } catch {
    return true;
  }
};

/** the same decision hls.ts makes: native only when canPlayType says so AND hls.js is not preferred (Chrome 142+ answers "maybe" for HLS yet is forced onto hls.js) */
function nativeHls(): boolean {
  try {
    return !!document.createElement('video').canPlayType('application/vnd.apple.mpegurl') && !preferHlsJs();
  } catch {
    return false;
  }
}

/** load (and parse) hls.js ahead of need; a no-op where HLS is native or in the single-file demo */
export function preloadHls(): Promise<unknown> | null {
  if (import.meta.env.VITE_DEMO === '1' || nativeHls()) return null;
  hlsP ??= import('hls.js').catch(() => (hlsP = null));
  return hlsP;
}

function preloadPlayer(): void {
  playerP ??= import('./Player').catch(() => (playerP = null));
}

const preconnected = new Set<string>();
/** a cross-origin BFF (the packaged TV app talks to http://<nas>:8095): open the socket the <video> element
 * (crossorigin="anonymous") will use before Play, in case the API's keep-alive socket has idled out */
function preconnect(origin: string | undefined): void {
  if (!origin || preconnected.has(origin) || typeof document === 'undefined') return;
  preconnected.add(origin);
  const l = document.createElement('link');
  l.rel = 'preconnect';
  l.href = origin;
  l.crossOrigin = 'anonymous';
  document.head.appendChild(l);
}

/** Play is about to be pressed (600 ms dwell) — or was just pressed */
export function warmPlay(source: CinemaSource, titleId: string, episodeId?: string): void {
  if (!fastLoad()) return;
  source.hintPlay?.(titleId, episodeId);
  preconnect(source.streamOrigin);
  preloadPlayer();
  preloadHls();
}

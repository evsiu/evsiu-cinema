// What a page may believe and expect of the engine that plays its video. In a desktop browser or an Android web view the page's own engine
// decodes the picture and answers for it. A TV's engine (LG webOS) hands the stream to the TV, which draws the picture itself behind the page:
//   - its counters (decoded frames, decoded sound bytes) may stand at 0 for a film that plays perfectly, so a 0 says nothing until that
//     counter has been seen to count. Read as "no picture" and "no sound" they restarted every film every few seconds (LG, 24 Dec 2026)
//   - requestVideoFrameCallback may exist and never call; a picture drawn to a canvas is black
//   - there is one decoder for the whole page, and media buffers far smaller than a desktop's
// See clients/webos/README.md for where each of these comes from.
import { isWebOsUa } from '../../../shared/quality/caps';

/** the page runs in a TV's own engine (the same rule as MediaCaps.tvEngine, for code that runs before the capabilities are measured) */
export const tvEngine = (ua: string = typeof navigator === 'undefined' ? '' : navigator.userAgent): boolean => isWebOsUa(ua);

type Counting = {
  currentSrc?: string;
  getVideoPlaybackQuality?: () => { totalVideoFrames: number };
  webkitAudioDecodedByteCount?: number;
};
/** counters seen above 0, by kind and way of playing: the TV's file player and its media source are two different players */
const counted = new Set<string>();
const believe = (kind: string, v: Counting, n: number | undefined, tv: boolean): number | undefined => {
  const key = `${kind}:${(v.currentSrc ?? '').startsWith('blob:') ? 'mse' : 'file'}`;
  if (n) counted.add(key);
  return n === 0 && tv && !counted.has(key) ? undefined : n;
};
/** frames decoded so far; undefined when this engine doesn't say (a 0 from it proves nothing) */
export const framesDecoded = (v: Counting, tv = tvEngine()): number | undefined => believe('frames', v, v.getVideoPlaybackQuality?.().totalVideoFrames, tv);
/** bytes of sound decoded so far; undefined when this engine doesn't say */
export const soundDecoded = (v: Counting, tv = tvEngine()): number | undefined => believe('sound', v, v.webkitAudioDecodedByteCount, tv);

export interface MediaRoom { video: number; audio: number }
const MB = 1024 * 1024;
/**
 * How much the engine's media source holds, in bytes, less a margin for what is still on its way. LG: 50 MB of picture and 4 MB of sound
 * (WebAppMgr's --mse-video-buffer-size-limit / --mse-audio-buffer-size-limit). A desktop holds about 150 MB and limits only the picture.
 */
export const mediaRoom = (tv = tvEngine()): MediaRoom => (tv ? { video: 42 * MB, audio: 3.4 * MB } : { video: 120e6, audio: Infinity });

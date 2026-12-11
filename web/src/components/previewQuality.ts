// What picture this device should get for a trailer preview (sent with the status ask as ?h=<px>&v=<px>; the BFF picks the
// rung, see pickPreviewVariant in server/src/playback/previews.ts).
//
// 10 Dec 2026 ("preview trailers look laggy and low resolution"): every device got YouTube's 1080p H.264 at 1.5-2.7 Mbit/s,
// soft on a TV and blocky in motion, while most trailers also carry VP9 at 1440p / 2160p (~11 Mbit/s for 4K). Now:
//   • need = the device pixels the video covers: the hero / title page backdrop is as wide as the window (16:9 → 9/16 of
//     the width), a tile panel is ~0.3 of it (≥ 560 CSS px, as TilePreview lays it out);
//   • vp9 = the tallest VP9 this device decodes smoothly AND power-efficiently (hardware): MediaCapabilities, else none
//     (a "maybe" from canPlayType says nothing about software decode on a Fire TV stick).
import { nativePreviewOn, nativeScreenHeight, nativeVp9Max } from '../native/nativePreview';

/** native = the Fire TV app's own player behind the page (PR 172): 4K / VP9 as the box decodes it. Its own status entry:
 *  the page's fallback <video> ('full') must never get that clip (the web view plays VP9 as sound with no picture). */
export type PreviewSurface = 'full' | 'tile' | 'native';

type MC = { decodingInfo(c: unknown): Promise<{ supported: boolean; smooth?: boolean; powerEfficient?: boolean }> };

// v2 + a time: before 10 Dec any failed clip (a YouTube 403 too) set the old '1' for good, and Edison's desktop asked v=0
// (H.264 only) ever since. A real decode failure now keeps VP9 off for a day, then it is tried again.
let vp9: Promise<number> | null = null;
/** why deviceVp9Max answered what it did (the preview report sends it: 11 Dec Edison's desktop Chrome asked H.264 only and nobody could tell why) */
let vp9Why = 'unknown';
export const vp9Reason = (): string => vp9Why;
/**
 * A VP9 clip failed to play here (an engine that said yes and could not): H.264 for the rest of this page's life. Not remembered across
 * loads any more: a day-long flag in localStorage (PR 184) kept Edison's desktop on 1080 H.264 after one bad clip (a mux cut short reads
 * as a decode error too), and the next page load costs at most one quick fallback if VP9 really fails.
 */
export function noteVp9Failed(): void {
  vp9 = Promise.resolve(0);
  vp9Why = 'failed-here';
}
function dropOldFlags(): void {
  try {
    localStorage.removeItem('evsiu.preview.vp9off');
    localStorage.removeItem('evsiu.preview.vp9off2');
  } catch {
    /* no storage */
  }
}
/**
 * Did this <video> fail because it can't decode the VP9 it was given (not because the server or YouTube refused the
 * request)? A decode error, or "not supported" after the file had already opened. A 502/403 fails before any metadata
 * (readyState 0): that one says nothing about the codec and must not turn VP9 off for good (10 Dec: a YouTube 403 on a
 * VP9 1080 clip would otherwise have).
 */
export function vp9DecodeFailed(v: HTMLVideoElement | null | undefined): boolean {
  const code = v?.error?.code;
  return code === 3 || (code === 4 && (v?.readyState ?? 0) >= 1);
}
/** the tallest VP9 (MP4) rung this device plays smoothly in hardware: 2160, 1440, 1080 or 0 */
export function deviceVp9Max(): Promise<number> {
  return (vp9 ??= (async () => {
    try {
      dropOldFlags();
      // Android web views (the Fire TV / Android TV app): H.264 only. 10 Dec 19:27Z the Fire TV Stick 4K Max (Amazon WebView 152)
      // said VP9 2160 decodes smoothly and power-efficiently, got the 4K VP9 hero clip and played its sound with NO picture —
      // and no error event, so nothing could fall back. Its native player is what shows 4K; the web view gets 1080 H.264.
      if (typeof navigator !== 'undefined' && /; wv\)|AFT\w|evsiuCinemaTV/.test(navigator.userAgent)) return ((vp9Why = 'tv-web-view'), 0);
      if (typeof document === 'undefined' || !document.createElement('video').canPlayType('video/mp4; codecs="vp09.00.50.08"')) return ((vp9Why = 'no-canplay'), 0);
      const mc = (navigator as Navigator & { mediaCapabilities?: MC }).mediaCapabilities;
      if (!mc?.decodingInfo) return ((vp9Why = 'no-mediacapabilities'), 0);
      const said: string[] = [];
      for (const [h, w, bitrate] of [
        [2160, 3840, 14_000_000],
        [1440, 2560, 6_000_000],
        [1080, 1920, 3_500_000],
      ] as const) {
        const r = await mc
          .decodingInfo({ type: 'file', video: { contentType: 'video/mp4; codecs="vp09.00.50.08"', width: w, height: h, bitrate, framerate: 24 } })
          .catch(() => null);
        said.push(`${h}:${r ? `${r.supported ? 'S' : '-'}${r.smooth ? 'm' : '-'}${r.powerEfficient ? 'P' : '-'}` : 'err'}`);
        if (r?.supported && r.smooth && r.powerEfficient) return ((vp9Why = `mc ${said.join(' ')}`), h);
      }
      vp9Why = `mc ${said.join(' ')}`;
    } catch {
      vp9Why = 'mc-threw'; // no media element / capabilities: H.264
    }
    return 0;
  })());
}

/** a TV web view (Fire TV / Android TV app, Tizen, webOS): it composites at 1920x1080 whatever devicePixelRatio says */
const tvView = (): boolean =>
  typeof document !== 'undefined' && (document.documentElement.classList.contains('native-tv') || document.documentElement.classList.contains('layout-tv') || /AFT\w|evsiuCinemaTV|Tizen|Web0S|SMART-TV/i.test(navigator.userAgent));

/**
 * The device-pixel height the preview picture covers on this surface (10 px steps, 144-2160), with 1.25x headroom for the
 * letterbox zoom (a 2.39:1 trailer is scaled ~1.33x to fill). A TV asks for 1080 flat: the Fire TV web view says
 * 1920x1080 at devicePixelRatio 4 (it asked for 4320, 10 Dec) yet draws its page — and the video — at 1920x1080.
 */
export function previewNeed(surface: PreviewSurface): number {
  if (typeof window === 'undefined') return 1080;
  if (tvView()) return surface === 'tile' ? 720 : 1080;
  const dpr = Math.min(3, window.devicePixelRatio || 1);
  const vw = Math.min(window.innerWidth || 1280, window.screen?.width || Infinity);
  const width = surface === 'tile' ? Math.min(vw - 32, Math.max(560, vw * 0.3)) : vw;
  const px = ((width * 9) / 16) * dpr * 1.25;
  return Math.max(144, Math.min(2160, Math.round(px / 10) * 10));
}

/** the status query: { h, v } for this surface */
export async function previewWant(surface: PreviewSurface): Promise<{ need: number; vp9: number; native?: boolean }> {
  // the TV app's own player shows the banner / backdrop trailer at the screen's full resolution, VP9 in hardware
  if (surface === 'native' && nativePreviewOn()) {
    const screen = nativeScreenHeight();
    return { need: screen, vp9: Math.min(nativeVp9Max(), screen), native: true };
  }
  return { need: previewNeed(surface), vp9: await deviceVp9Max() };
}

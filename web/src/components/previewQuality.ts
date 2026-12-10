// What picture this device should get for a trailer preview (sent with the status ask as ?h=<px>&v=<px>; the BFF picks the
// rung, see pickPreviewVariant in server/src/playback/previews.ts).
//
// 10 Dec 2026 ("preview trailers look laggy and low resolution"): every device got YouTube's 1080p H.264 at 1.5-2.7 Mbit/s,
// soft on a TV and blocky in motion, while most trailers also carry VP9 at 1440p / 2160p (~11 Mbit/s for 4K). Now:
//   • need = the device pixels the video covers: the hero / title page backdrop is as wide as the window (16:9 → 9/16 of
//     the width), a tile panel is ~0.3 of it (≥ 560 CSS px, as TilePreview lays it out);
//   • vp9 = the tallest VP9 this device decodes smoothly AND power-efficiently (hardware): MediaCapabilities, else none
//     (a "maybe" from canPlayType says nothing about software decode on a Fire TV stick).
export type PreviewSurface = 'full' | 'tile';

type MC = { decodingInfo(c: unknown): Promise<{ supported: boolean; smooth?: boolean; powerEfficient?: boolean }> };

const VP9_OFF_KEY = 'evsiu.preview.vp9off';
let vp9: Promise<number> | null = null;
/** a VP9 clip failed to play here (an engine that said yes and could not): H.264 from now on, on this device */
export function noteVp9Failed(): void {
  vp9 = Promise.resolve(0);
  try {
    localStorage.setItem(VP9_OFF_KEY, '1');
  } catch {
    /* private mode: this session only */
  }
}
/** the tallest VP9 (MP4) rung this device plays smoothly in hardware: 2160, 1440, 1080 or 0 */
export function deviceVp9Max(): Promise<number> {
  return (vp9 ??= (async () => {
    try {
      if (localStorage.getItem(VP9_OFF_KEY) === '1') return 0;
      if (typeof document === 'undefined' || !document.createElement('video').canPlayType('video/mp4; codecs="vp09.00.50.08"')) return 0;
      const mc = (navigator as Navigator & { mediaCapabilities?: MC }).mediaCapabilities;
      if (!mc?.decodingInfo) return 0;
      for (const [h, w, bitrate] of [
        [2160, 3840, 14_000_000],
        [1440, 2560, 6_000_000],
        [1080, 1920, 3_500_000],
      ] as const) {
        const r = await mc
          .decodingInfo({ type: 'file', video: { contentType: 'video/mp4; codecs="vp09.00.50.08"', width: w, height: h, bitrate, framerate: 24 } })
          .catch(() => null);
        if (r?.supported && r.smooth && r.powerEfficient) return h;
      }
    } catch {
      /* no media element / capabilities: H.264 */
    }
    return 0;
  })());
}

/** the device-pixel height the preview picture covers on this surface (10 px steps, 144-4320) */
export function previewNeed(surface: PreviewSurface): number {
  if (typeof window === 'undefined') return 1080;
  const dpr = window.devicePixelRatio || 1;
  const vw = window.innerWidth || 1280;
  const width = surface === 'tile' ? Math.min(vw - 32, Math.max(560, vw * 0.3)) : vw;
  const px = ((width * 9) / 16) * dpr;
  return Math.max(144, Math.min(4320, Math.round(px / 10) * 10));
}

/** the status query: { h, v } for this surface */
export async function previewWant(surface: PreviewSurface): Promise<{ need: number; vp9: number }> {
  return { need: previewNeed(surface), vp9: await deviceVp9Max() };
}

// Native trailer previews in the Fire TV / Android TV app ("pv:1", clients/android-tv PreviewLayer.kt).
//
// 10 Dec 2026 (Edison: "why can't we get 4K for Fire TV?"): the app's web view draws the page at 1920x1080 and upscales it,
// so a preview <video> can never look better than 1080p there, and a 4K VP9 clip in it played sound with no picture.
// The app's own Media3 player reaches the screen through the hardware video plane at full resolution, so the banner /
// title page trailer plays there instead, on a surface BEHIND the web view:
//   1. the app plays the clip (still hidden behind the opaque page) and says "frame" once the first picture is out;
//   2. the page turns see-through only inside the preview box (html.npv: the page background moves to #npv-bg, a fixed
//      layer with a hole the size of the box) and fades its artwork out there, so the picture shows under the scrims and text;
//   3. on the way out the artwork fades back in first, then the app stops the clip.
// Self-contained (no bridge.ts import): Preview.tsx is in the first-load bundle.

type PvNative = {
  features?(): string;
  pvMax?(): string;
  pvPlay?(json: string): boolean;
  pvVolume?(v: number): void;
  pvStop?(): void;
};
/** what the app's player did with a clip (sent with its last event): decoders, picture size, dropped frames, audio underruns */
export type PvStats = { video?: string; audio?: string; size?: string; dropped?: number; underruns?: number; firstFrameMs?: number; view?: string };
export type PvEvent = { type: 'frame' | 'ended' | 'error' | 'stopped'; pos?: number; code?: string; stats?: PvStats };

const win = (): (Window & { evsiuNative?: PvNative; __evsiuPreviewEvent?: (json: string) => void }) | null => (typeof window === 'undefined' ? null : (window as never));

function app(): PvNative | null {
  try {
    const n = win()?.evsiuNative;
    return n && typeof n.pvPlay === 'function' && typeof n.features === 'function' && /(^|,)pv:1(,|$)/.test(n.features() || '') ? n : null;
  } catch {
    return null;
  }
}

/** this app plays previews itself (and a debug switch hasn't turned it off) */
export function nativePreviewOn(): boolean {
  try {
    if (localStorage.getItem('evsiu.preview.native') === '0') return false;
  } catch {
    /* private mode */
  }
  return !!app();
}

let max: { vp9: number; screen: number } | null = null;
function pvMax(): { vp9: number; screen: number } {
  if (max) return max;
  try {
    const o = JSON.parse(app()?.pvMax?.() || '{}') as { vp9?: unknown; screen?: unknown };
    max = { vp9: Math.max(0, Number(o.vp9) || 0), screen: Math.max(0, Number(o.screen) || 0) };
  } catch {
    max = { vp9: 0, screen: 0 };
  }
  return max;
}
/** the tallest VP9 the box decodes in hardware (MediaCodecList): what the server may send the native player */
export function nativeVp9Max(): number {
  return pvMax().vp9;
}
/**
 * The picture height the app's player should get: the TV's current output mode (an app older than this answers no screen: 2160).
 * A 4K clip on a stick that sends 1080p to the TV is only extra decoding and memory (11 Dec: no picture, crackling sound).
 */
export function nativeScreenHeight(): number {
  const h = pvMax().screen;
  return h >= 480 ? Math.min(2160, h) : 2160;
}

let listener: ((e: PvEvent) => void) | null = null;
function hook(): void {
  const w = win();
  if (!w || w.__evsiuPreviewEvent) return;
  w.__evsiuPreviewEvent = (json: string) => {
    try {
      listener?.(JSON.parse(json) as PvEvent);
    } catch {
      /* not ours */
    }
  };
}

/** the box as fractions of the viewport (the app maps them onto its own view size) */
const fractions = (box: DOMRect): number[] => {
  const vw = window.innerWidth || 1920;
  const vh = window.innerHeight || 1080;
  return [box.left / vw, box.top / vh, box.width / vw, box.height / vh].map((n) => Math.round(n * 10000) / 10000);
};

/**
 * Play `url` behind the page under `box`. Events reach `on` until the next play or stop. False: the app refused (play it in
 * the page instead).
 */
export function pvPlay(url: string, box: HTMLElement, opts: { bars?: { top: number; bottom: number; left: number; right: number }; volume: number; startSec?: number }, on: (e: PvEvent) => void): boolean {
  const n = app();
  if (!n?.pvPlay) return false;
  hook();
  listener = on;
  const b = opts.bars;
  const json = JSON.stringify({
    url: new URL(url, location.href).href,
    rect: fractions(box.getBoundingClientRect()),
    bars: b ? [b.top, b.bottom, b.left, b.right] : undefined,
    volume: Math.max(0, Math.min(1, opts.volume)),
    start: opts.startSec && opts.startSec > 0 ? Math.round(opts.startSec * 10) / 10 : undefined,
  });
  try {
    return n.pvPlay(json);
  } catch {
    return false;
  }
}

export function pvVolume(v: number): void {
  try {
    app()?.pvVolume?.(Math.max(0, Math.min(1, v)));
  } catch {
    /* gone */
  }
}

/** stop the clip; `on` hears its "stopped" (with the position) unless another play took over */
export function pvStop(on?: (e: PvEvent) => void): void {
  if (on && listener !== on) return;
  try {
    app()?.pvStop?.();
  } catch {
    /* gone */
  }
}

/** the page turns see-through inside `box` only (null: opaque again) */
export function pvHole(box: HTMLElement | null): void {
  const html = document.documentElement;
  let bg = document.getElementById('npv-bg');
  if (!box) {
    html.classList.remove('npv');
    return;
  }
  if (!bg) {
    // the colour the page shows (body, else html), kept on the layer that now carries it
    const color = [document.body, html].map((e) => getComputedStyle(e).backgroundColor).find((c) => c && c !== 'transparent' && !/rgba\(.*,\s*0\)$/.test(c)) ?? '#000';
    bg = document.createElement('div');
    bg.style.boxShadow = `0 0 0 200vmax ${color}`;
    bg.id = 'npv-bg';
    bg.setAttribute('aria-hidden', 'true');
    document.body.appendChild(bg);
  }
  const r = box.getBoundingClientRect();
  // the layer sits exactly on the box and paints the page colour AROUND it with a spread shadow: every web view since
  // Chromium 1x draws that (clip-path: path() needs 88+, and where it was ignored the layer covered the box too — the banner
  // stayed the page colour while the trailer played behind it)
  bg.style.left = `${Math.round(r.left)}px`;
  bg.style.top = `${Math.round(r.top)}px`;
  bg.style.width = `${Math.round(r.width)}px`;
  bg.style.height = `${Math.round(r.height)}px`;
  html.classList.add('npv');
}

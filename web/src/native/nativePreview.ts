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

/** the box or a near ancestor that fades the art out with a single mask gradient, and the page colour it fades to */
function maskedAncestor(box: HTMLElement): { el: HTMLElement; mask: string; color: string } | null {
  let e: HTMLElement | null = box;
  for (let i = 0; e && i < 4; i++, e = e.parentElement) {
    const cs = getComputedStyle(e) as CSSStyleDeclaration & { webkitMaskImage?: string };
    const m = cs.maskImage || cs.webkitMaskImage || '';
    if (m && m !== 'none') {
      const html = document.documentElement;
      const color = [document.body, html].map((x) => getComputedStyle(x).backgroundColor).find((c) => c && c !== 'transparent' && !/rgba\(.*,\s*0\)$/.test(c)) ?? 'rgb(0, 0, 0)';
      return { el: e, mask: m, color };
    }
  }
  return null;
}

/**
 * A mask gradient turned into the overlay that looks the same over a picture that can't be masked: where the mask lets the
 * picture through (alpha a), the overlay paints the page colour at 1 - a. One gradient only (several mask layers intersect, which
 * one overlay can't copy): anything else gives null and the hole stays plain.
 */
export function fadeOver(mask: string, color: string): string | null {
  if (!/^(repeating-)?(linear|radial|conic)-gradient\(/.test(mask.trim()) || /\)\s*,\s*(repeating-)?(linear|radial|conic)-gradient\(/.test(mask)) return null;
  const c = /rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)/.exec(color);
  if (!c) return null;
  const [, r, g, b] = c;
  let any = false;
  const out = mask.replace(/rgba?\(([^()]*)\)/g, (_m, inner: string) => {
    const parts = inner.split(/[,\s/]+/).filter(Boolean);
    const a = parts.length >= 4 ? Number(parts[3]) : 1;
    if (!Number.isFinite(a)) return _m;
    any = true;
    return `rgba(${r}, ${g}, ${b}, ${Math.round((1 - a) * 1000) / 1000})`;
  });
  return any ? out : null;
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
  // the banner's art fades out at its edges (a mask on .hero-art); the native picture behind the hole can't be masked, so the hole
  // paints the same fade over it in the page colour instead (Edison, 12 Dec 2026: "the banner fades out at the edges, but the
  // trailers have a hard line cutoff")
  const fade = maskedAncestor(box);
  const over = fade && fadeOver(fade.mask, fade.color);
  if (over && fade) {
    const fr = fade.el.getBoundingClientRect();
    bg.style.backgroundImage = over;
    bg.style.backgroundSize = `${Math.round(fr.width)}px ${Math.round(fr.height)}px`;
    bg.style.backgroundPosition = `${Math.round(fr.left - r.left)}px ${Math.round(fr.top - r.top)}px`;
    bg.style.backgroundRepeat = 'no-repeat';
  } else bg.style.backgroundImage = '';
  // the layer sits exactly on the box and paints the page colour AROUND it with a spread shadow: every web view since
  // Chromium 1x draws that (clip-path: path() needs 88+, and where it was ignored the layer covered the box too — the banner
  // stayed the page colour while the trailer played behind it)
  bg.style.left = `${Math.round(r.left)}px`;
  bg.style.top = `${Math.round(r.top)}px`;
  bg.style.width = `${Math.round(r.width)}px`;
  bg.style.height = `${Math.round(r.height)}px`;
  html.classList.add('npv');
}

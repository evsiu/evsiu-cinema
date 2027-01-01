// "Glass lite": live backdrop-filter blur is one of the most expensive things a TV GPU can do. Lite mode swaps it for a
// translucent fill + specular border (and pre-blurred artwork where blur is part of the look). Auto-selected on Tizen,
// or low-end devices and browsers drawing without a graphics card (decided once at start, never from frame timing); Settings can force
// either mode.
import { fastMode } from './fast';

export type LiteReason = 'tv' | 'software' | 'weak' | null;

/**
 * Why Auto picks lite on this device (null = full Liquid Glass). Decided once per load from the device, never from frame timing.
 *  tv        a TV layout or TV browser (Fire TV, Tizen, webOS): one blurred layer at 4K costs more than the stick can spare
 *  software  the browser draws without a graphics card (see SOFTWARE): every blur is painted by the CPU
 *  weak      <= 4 cores or <= 2 GB, unless it is a desktop browser drawing on a real graphics card: the glass is GPU work there, so a
 *            4-core laptop with a GPU keeps the clear look (phones and tablets with few cores still get lite)
 */
export function liteReason(): LiteReason {
  const n = navigator as Navigator & { deviceMemory?: number };
  const ua = navigator.userAgent;
  if (document.documentElement.classList.contains('layout-tv') || /Tizen|Web0S|SMART-TV|AFT\w|evsiuCinemaTV/i.test(ua)) return 'tv';
  const r = renderer();
  if (r && SOFTWARE.test(r)) return 'software';
  const few = (n.hardwareConcurrency ?? 8) <= 4 || (n.deviceMemory ?? 8) <= 2;
  if (!few) return null;
  const desktop = /Windows NT|Macintosh|X11|CrOS/.test(ua) && !/Android|Mobile|iPad|iPhone/.test(ua);
  return desktop && r ? null : 'weak';
}

export function lowEndDevice(): boolean {
  return liteReason() !== null;
}

/** Zidoo players by model name in the user agent (the system web view names the model; the Gecko build adds evsiuModel/<model>) (Z9X 8K, Z9X Pro, Z10 Pro, Z2000 Pro, UHD3000/5000/8000) */
const ZIDOO = /(^|[^A-Za-z0-9])(Z9X|Z10|Z2000|UHD[358]000)(?![0-9])/;
/**
 * The browser draws without a graphics card (Chrome's SwiftShader, Mesa llvmpipe, Windows' basic display driver / WARP): GPU acceleration
 * is off, blocklisted or missing. Every blurred glass layer is then painted by the CPU: a friend's fresh install scrolled at 12-20 fps in
 * full glass and 60 fps in lite on such a Chrome (11 Dec 2026). Edison's Vivaldi had "Use hardware acceleration" off (ANGLE d3d11-warp)
 * and showed the lite look on an RTX 4090 PC (11 Dec): turning acceleration on in the browser brings the clear glass back.
 */
const SOFTWARE = /SwiftShader|llvmpipe|softpipe|Software Rasterizer|Basic Render Driver|WARP/i;
let rendererName: string | undefined;
/** The WebGL renderer string, asked once per load ('' when WebGL is off or hidden: that says nothing certain either way). */
export function renderer(): string {
  if (rendererName !== undefined) return rendererName;
  rendererName = '';
  try {
    const c = document.createElement('canvas');
    const gl = (c.getContext('webgl') ?? c.getContext('experimental-webgl')) as WebGLRenderingContext | null;
    if (!gl) return rendererName; // no WebGL says nothing certain (a privacy setting, an old browser)
    const ext = gl.getExtension('WEBGL_debug_renderer_info');
    rendererName = String(gl.getParameter(ext ? ext.UNMASKED_RENDERER_WEBGL : gl.RENDERER) ?? '');
    gl.getExtension('WEBGL_lose_context')?.loseContext();
  } catch {
    /* no canvas */
  }
  return rendererName;
}

/**
 * A 4K TV box (the Zidoo Z9X 8K, 3840 x 2160 menus): the clear Liquid Glass look, drawn once instead of every frame. A live
 * backdrop-filter re-blurs what is behind it on every frame that anything moves; at 4K that took 183-233 ms a frame on this box
 * (its own report, 21 Dec 2026). `glass-baked` (styles/glass-baked.css) keeps the tint, sheen, chromatic edge and the measured rim of
 * the desktop glass, and sheets show the page's artwork already blurred, all at full resolution.
 */
export const bakedGlass = (ua = navigator.userAgent): boolean => ZIDOO.test(ua);

type GlassMode = 'auto' | 'full' | 'lite';
let chosen: GlassMode = 'auto';
/** Fast mode was switched: the same choice, decided again */
export const refreshGlass = (): void => applyGlassMode(chosen);

export function applyGlassMode(choice: GlassMode): void {
  const html = document.documentElement;
  chosen = choice;
  // Fast mode is lite on every device, the Zidoo's baked look included
  const mode = fastMode() ? 'lite' : choice;
  const baked = mode !== 'lite' && bakedGlass();
  html.classList.toggle('glass-baked', baked);
  const set = (lite: boolean) => {
    html.classList.toggle('glass-lite', lite);
    html.dataset.glass = lite ? 'lite' : 'full';
    try {
      window.dispatchEvent(new Event('evsiu-glass')); // Effects (Auto) follows
    } catch {
      /* no window */
    }
  };
  if (mode !== 'auto') {
    delete html.dataset.glassWhy;
    return set(mode === 'lite' || baked);
  }
  // decided once from the device, never from a frame-time sample: the old "frames slower than 20 ms 2.5 s after load -> lite" check flipped
  // capable desktops to the matte lite look on a busy first second or a browser capping a tab at 30 fps (Edge efficiency mode), and back to
  // Liquid Glass on the next load (Edison, 10 Dec: "keeps switching from the liquid glass effect to matte"). TVs and weak hardware stay lite.
  const why = liteReason();
  if (why) html.dataset.glassWhy = why;
  else delete html.dataset.glassWhy;
  set(why !== null);
}

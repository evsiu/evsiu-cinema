// Public API of the weather renderer: one <canvas> inside a host element, three renderers behind one controller.
//   'gl'  WebGL1 SDF shader (default where a hardware GPU context exists)
//   '2d'  Canvas2D twin (automatic fallback: no WebGL, software GL, context lost at creation)
//   static frame (context lost later, or tier 'off' / prefers-reduced-motion)
// A video renderer ('video') can be added later with `renderers.video = ...` without touching callers; it is not shipped.
import { canvas2dRenderer } from './wx2d';
import { create as coreCreate, renderers, tierOf, sizeOf, vec, LOOP, BLEND_MS } from './wxCore';
import { glRenderer } from './wxGl';

export type Condition = 'clear' | 'partly' | 'cloudy' | 'rain' | 'storm' | 'snow' | 'fog';
export type Tier = 'full' | 'lite' | 'off';
export type Size = 'chip' | 'hero';
export type RendererKind = 'gl' | '2d';

export const CONDITIONS: readonly Condition[] = ['clear', 'partly', 'cloudy', 'rain', 'storm', 'snow', 'fog'];

export interface WxInfo { w: number; h: number; scale: number; tier: Tier; size: Size; fallback: boolean; frames: number; gpuBytes: number; fps: number }
export interface Weather {
  render(cond: Condition, isDay: boolean, tier?: Tier | 'auto', size?: Size | 'auto', opt?: { ms?: number; instant?: boolean }): Weather;
  destroy(): void;
  info(): WxInfo;
  /** the renderer actually running ('gl' degrades to '2d') */
  kind: RendererKind;
  /** true once the scene is a static frame (context lost, or no renderer could start) */
  fallback: boolean;
  degraded?: boolean;
  lost?: boolean;
  onTier?: (tier: Tier, why: string) => void;
  canvas?: HTMLCanvasElement;
}
export interface CreateOptions { renderer?: RendererKind; tier?: Tier | 'auto'; size?: Size | 'auto'; allowSoftware?: boolean }

renderers.gl = glRenderer;
renderers['2d'] = canvas2dRenderer;

export const create = (host: HTMLElement, o: CreateOptions = {}): Weather => coreCreate(host, o) as unknown as Weather;
export { renderers, tierOf, sizeOf, vec, LOOP, BLEND_MS };

/** `?wx=gl|2d|static` forces a renderer on a real device (a Fire TV with no devtools); anything else leaves the automatic ladder alone */
export function wxOverride(search: string): { renderer?: RendererKind; tier?: Tier } {
  const m = /[?&]wx=([a-z0-9]+)/i.exec(search);
  const v = m?.[1].toLowerCase();
  if (v === 'gl') return { renderer: 'gl' };
  if (v === '2d') return { renderer: '2d' };
  if (v === 'static') return { tier: 'off' };
  return {};
}

/** live backdrops, for the diagnostics panel / boot log: which renderer was chosen and the measured frame rate */
const live = new Set<Weather>();
export function trackWeather(w: Weather): () => void { live.add(w); return () => { live.delete(w); }; }
export function weatherDiagnostics(): Array<{ renderer: RendererKind | 'static'; fallback: boolean; degraded: boolean; tier: Tier; fps: number; size: string }> {
  return [...live].map((w) => {
    const i = w.info();
    return { renderer: w.fallback ? 'static' : w.kind, fallback: w.fallback, degraded: !!w.degraded, tier: i.tier, fps: i.fps, size: `${i.w}x${i.h}` };
  });
}

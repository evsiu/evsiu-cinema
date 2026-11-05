// Which loader a device gets. The real GPU shader (Paper Shaders metaballs) only where it will hold frame rate; the same look
// from our own small canvas where WebGL is missing or slow; a plain ring + arc when motion is off.
//   shader  Effects = full, WebGL2 works, and (on a TV) the short GPU probe passed
//   canvas  Effects = lite, or a TV/low-end device until its probe passes, or WebGL2 missing
//   ring    Effects = off (reduced motion) or the loader's own frame check failed twice
import type { FxTier } from '../app/fx';

export type LoaderTier = 'shader' | 'canvas' | 'ring';

export interface LoaderEnv {
  fx: FxTier;
  webgl2: boolean;
  tv: boolean;
  /** result of the one-time GPU probe on this device: true passes, false fails, null not run yet */
  probe: boolean | null;
  /** the loader dropped itself a tier after slow frames (sticky for the session) */
  demoted?: boolean;
}

export function resolveLoaderTier(env: LoaderEnv): LoaderTier {
  if (env.fx === 'off') return 'ring';
  if (env.demoted) return 'ring';
  if (env.fx === 'lite') return 'canvas';
  if (!env.webgl2) return 'canvas';
  if (env.tv && env.probe !== true) return 'canvas'; // TVs earn the shader: untested or failed -> canvas
  return 'shader';
}

let webgl2: boolean | null = null;
/** WebGL2 available? (cached; one throw-away context) */
export function hasWebgl2(): boolean {
  if (webgl2 !== null) return webgl2;
  try {
    const c = document.createElement('canvas');
    const gl = c.getContext('webgl2');
    webgl2 = !!gl;
    (gl?.getExtension('WEBGL_lose_context') as { loseContext?: () => void } | null)?.loseContext?.();
  } catch {
    webgl2 = false;
  }
  return webgl2;
}

/** the slow-frame rule: a median frame time above this many ms over a window means the device cannot spare the shader */
export const SLOW_FRAME_MS = 24;

/** decide from a window of frame intervals (ms): too slow -> demote */
export function tooSlow(intervalsMs: number[]): boolean {
  if (intervalsMs.length < 20) return false;
  const s = [...intervalsMs].sort((a, b) => a - b);
  return s[Math.floor(s.length / 2)]! > SLOW_FRAME_MS;
}

// Effects: how much motion the app uses. `html[data-fx]` is full | lite | off; the stored choice (this device) is auto | full | lite | off.
//   Auto  -> Off when the system asks for reduced motion, Lite on a TV / low-end device / slow frame pacing, otherwise Full.
//   Full  -> every one-shot and ambient loop. Lite -> one-shots, the LIVE ping and spinners (no sheen, parallax, tilt, stagger).
//   Off   -> no loops and nothing longer than a fade (styles/fx.css). An explicit Full/Lite/Off choice always wins over reduced motion.
// Fast mode (app/fast.ts) is Off whatever is chosen here.
// "Glass effects" (blur) stays its own setting; this one is motion. It is device-level (like the layout), not per profile.
import { load, save } from '../data/store';
import { fastMode } from './fast';
import { lowEndDevice } from './glass';

export type FxPref = 'auto' | 'full' | 'lite' | 'off';
export type FxTier = 'full' | 'lite' | 'off';
export const FX_PREFS: FxPref[] = ['auto', 'full', 'lite', 'off'];
export const FX_LABEL: Record<FxPref, string> = { auto: 'Automatic', full: 'Full', lite: 'Lite', off: 'Off' };

export interface FxEnv {
  reducedMotion: boolean;
  tv: boolean;
  lowEnd: boolean;
}

/** the pure rule: stored choice + environment -> the tier in force */
export function resolveFx(pref: FxPref, env: FxEnv): FxTier {
  if (pref === 'full' || pref === 'lite' || pref === 'off') return pref;
  if (env.reducedMotion) return 'off';
  return env.tv || env.lowEnd ? 'lite' : 'full';
}

export function isFxPref(v: unknown): v is FxPref {
  return v === 'auto' || v === 'full' || v === 'lite' || v === 'off';
}

function param(): FxPref | null {
  try {
    const q = new URLSearchParams(globalThis.location?.search ?? '').get('fx');
    return isFxPref(q) ? q : null;
  } catch {
    return null;
  }
}

export function loadFxPref(): FxPref {
  const q = param();
  if (q) return q;
  const v = load<unknown>('fx', 'auto');
  return isFxPref(v) ? v : 'auto';
}

function readEnv(): FxEnv {
  const html = document.documentElement;
  let reducedMotion = false;
  try {
    reducedMotion = !!globalThis.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
  } catch {
    /* no matchMedia */
  }
  const tv = html.classList.contains('layout-tv') || html.classList.contains('native-tv');
  return { reducedMotion, tv, lowEnd: tv || html.classList.contains('glass-lite') || lowEndDevice() };
}

let current: FxPref = 'auto';
let wired = false;

/** set html[data-fx] (and data-fx-pref) from the stored choice. Safe to call again after the choice, the layout or the glass mode changes. */
export function applyFx(pref: FxPref = current): FxTier {
  current = pref;
  const html = document.documentElement;
  const tier = fastMode() ? 'off' : resolveFx(pref, readEnv());
  html.dataset.fx = tier;
  html.dataset.fxPref = pref;
  if (!wired) {
    wired = true;
    // Auto follows the system setting live, and the glass mode (the frame-pacing check can flip it to lite after a few seconds)
    try {
      globalThis.matchMedia?.('(prefers-reduced-motion: reduce)').addEventListener?.('change', () => applyFx());
    } catch {
      /* old WebView */
    }
    globalThis.addEventListener?.('evsiu-glass', () => applyFx());
  }
  return tier;
}

export function setFxPref(pref: FxPref): FxTier {
  save('fx', pref);
  return applyFx(pref);
}

/** the tier in force right now */
export function currentFx(): FxTier {
  const v = typeof document !== 'undefined' ? document.documentElement.dataset.fx : undefined;
  return v === 'lite' || v === 'off' ? v : 'full';
}

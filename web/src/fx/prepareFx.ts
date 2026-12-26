// What the swarm shows beyond progress (docs/notes/swarm-fx-integration-2026-11-06.md). Pure: PrepareView feeds in what it already knows, this returns
// the `fx` input for SwarmLoader. Small loaders (< 80 px of canvas) get nothing here: they stay solid and unadorned.
import type { FxInput } from './swarmFx';

export interface PrepareFxIn {
  /** css px of the canvas */
  size: number;
  ready: boolean;
  /** the request itself failed (persistent) */
  failed: boolean;
  /** no acceptable copy right now (quiet: amber, spread out) */
  noRelease: boolean;
  /** not released yet (nothing is wrong: an hourglass) */
  notOut: boolean;
  cancelling: boolean;
  /** the download is paused in the client */
  paused: boolean;
  offline: boolean;
  /** retries counted by the progress model (view.retries) */
  retries: number;
  /** reduced motion / fx off: a static outline ring, no forming shape */
  still: boolean;
}

/** the colour and gradient setting shared by every fx loader: hybrid stage colour, lively 0.6, hue drift 5 */
export const BASE_FX: FxInput = { stageColor: 'hybrid', lively: 0.6, hueDrift: 5 };
/** below this canvas size the loader stays the plain solid swarm */
export const FX_MIN_PX = 80;

/** the first retry is quiet (the lab's gating note: one failed source is normal); from the second the swarm flashes red, each a little longer-lived (the engine's wear) */
export const flashSeq = (retries: number): number => Math.max(0, retries - 1);

export function prepareFx(i: PrepareFxIn): FxInput | undefined {
  if (i.size < FX_MIN_PX) return undefined;
  const fx: FxInput = { ...BASE_FX, errSeq: flashSeq(i.retries) };
  // a shape formed from the swarm only where motion is allowed; with it off the old merge-and-settle stays
  if (!i.still && !i.failed) fx.finish = 'check2';
  if (i.failed) {
    // persistent failure: the swarm forms an exclamation mark, muted red (reduced motion: the static ring)
    fx.err = 1;
    fx.errKind = 'fatal';
    fx.glyph = 'g:exclaim';
  } else if (i.cancelling) {
    fx.err = 1;
    fx.errKind = 'cancelled';
    fx.glyph = 'g:cross';
  } else if (i.offline) {
    fx.err = 1;
    fx.errKind = 'offline';
    if (i.size >= 200) fx.glyph = 'g:wifioff';
  } else if (i.notOut) {
    fx.glyph = 'g:hourglass';
  } else if (i.noRelease) {
    fx.err = 1;
    fx.errKind = 'nofound';
    fx.glyph = 'g:question';
  } else if (i.paused) {
    fx.glyph = 'g:pause';
  }
  if (i.ready) delete fx.glyph;
  return fx;
}

/** same rule the loader uses for "motion is still" (fx off, or reduced motion without fx full) */
export function swarmStill(): boolean {
  if (typeof document === 'undefined') return true;
  const fx = document.documentElement.dataset.fx ?? 'full';
  return fx === 'off' || (typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches && fx !== 'full');
}

/** how long Preparing waits, after "ready", for the swarm to finish its tick before the player starts; the swarm calls back sooner (P.done, about 2.5 s). A TV
 *  that draws it slowly must not wait for its slower clock: it was 6 s, and Samsung's 2022 TV browser on a test machine used all of it */
export const FINISH_SAFETY_MS = 2800;
export const FINISH_PLAIN_MS = 400;
/** the tick's frames are counted for this long; below 10 frames a second it is a slide show, not a tick, and nobody waits for the rest of it */
export const FINISH_LOOK_MS = 1000;
export const tickTooSlow = (frames: number, ms = FINISH_LOOK_MS): boolean => frames < ms / 100;

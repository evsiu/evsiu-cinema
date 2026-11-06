// Hold-Select detector: a pure state machine (no DOM) so it can be unit tested with a fake clock.
//   idle --down--> charging --(hold ms)--> open | shake --> idle
//                     |--up before the threshold--> select (a normal press) --> idle
// A held key repeats keydown; repeats are ignored. A blur (window loses focus) or a missed keyup is caught by the watchdog.
export type HoldPhase = 'idle' | 'charging' | 'open' | 'shake';

export interface HoldClock {
  set(fn: () => void, ms: number): unknown;
  clear(handle: unknown): void;
}

export interface HoldHandlers {
  /** the threshold passed with the key still down: return false when there is nothing to open (the tile shakes) */
  onOpen(): boolean | void;
  /** released before the threshold: an ordinary press */
  onSelect(): void;
  /** charging was abandoned (blur, watchdog, cancel) */
  onCancel?(): void;
  onPhase?(p: HoldPhase): void;
}

import { HOLD_DEFAULT_MS } from '../../../shared/hold';
export { HOLD_SPEEDS, HOLD_DEFAULT_MS } from '../../../shared/hold';
export const SHAKE_MS = 360;
export const HOLD_WATCHDOG_MS = 3000;

const realClock: HoldClock = { set: (fn, ms) => setTimeout(fn, ms), clear: (h) => clearTimeout(h as ReturnType<typeof setTimeout>) };

export interface Hold {
  phase(): HoldPhase;
  /** key went down; `repeat` = an auto-repeat of a key already down (ignored) */
  down(repeat?: boolean): void;
  up(): void;
  /** window blur, focus moved, layer closed … */
  cancel(): void;
  /** the layer that `open` showed has closed: back to idle */
  closed(): void;
  setMs(ms: number): void;
}

export function createHold(h: HoldHandlers, o: { ms?: number; clock?: HoldClock; watchdogMs?: number } = {}): Hold {
  const clock = o.clock ?? realClock;
  const watchdogMs = o.watchdogMs ?? HOLD_WATCHDOG_MS;
  let ms = o.ms ?? HOLD_DEFAULT_MS;
  let phase: HoldPhase = 'idle';
  let t: unknown = null;
  let dog: unknown = null;
  const set = (p: HoldPhase) => {
    if (p === phase) return;
    phase = p;
    h.onPhase?.(p);
  };
  const clear = () => {
    if (t !== null) clock.clear(t);
    if (dog !== null) clock.clear(dog);
    t = dog = null;
  };
  const idle = () => {
    clear();
    set('idle');
  };
  return {
    phase: () => phase,
    setMs(v) {
      ms = v;
    },
    down(repeat = false) {
      if (repeat || phase !== 'idle') return;
      set('charging');
      t = clock.set(() => {
        t = null;
        if (phase !== 'charging') return;
        if (h.onOpen() === false) {
          set('shake');
          t = clock.set(() => {
            t = null;
            if (phase === 'shake') idle();
          }, SHAKE_MS);
        } else set('open');
      }, ms);
      dog = clock.set(() => {
        dog = null;
        // a keyup that never came: do not stay stuck charging / open
        if (phase === 'charging') {
          idle();
          h.onCancel?.();
        } else if (phase === 'open') idle();
      }, watchdogMs);
    },
    up() {
      if (phase === 'charging') {
        idle();
        h.onSelect();
      } else if (phase === 'open') idle(); // the layer stays; the key is simply up
    },
    cancel() {
      if (phase === 'charging') {
        idle();
        h.onCancel?.();
      } else if (phase !== 'idle') idle();
    },
    closed() {
      if (phase === 'open') idle();
    },
  };
}

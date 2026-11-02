// Channel prewarm scheduling (pure, unit-tested in tests/unit/live-warm.test.ts). The guide tells the server "this channel is about to be
// opened" once the focus has RESTED on it: not while the D-pad is sweeping across rows. Hard limits on the client side too, so a held arrow
// key can never turn into a stream of requests: a rest time, a minimum gap between two requests, and one request per channel per cooldown.
// (The server has its own caps and stays silent while anything is playing: server/src/livestart.ts WarmLimiter.)
export interface WarmOptions { restMs: number; minGapMs: number; sameMs: number }
export const WARM_DEFAULTS: WarmOptions = { restMs: 500, minGapMs: 2500, sameMs: 9000 };

export interface WarmScheduler {
  /** the focus is now on this channel (or on nothing: undefined) */
  rest(name: string | undefined): void;
  dispose(): void;
}

export function createWarmScheduler(
  send: (name: string) => void,
  o: WarmOptions = WARM_DEFAULTS,
  now: () => number = Date.now,
  timers: { set: (fn: () => void, ms: number) => unknown; clear: (t: unknown) => void } = { set: (fn, ms) => setTimeout(fn, ms), clear: (t) => clearTimeout(t as ReturnType<typeof setTimeout>) },
): WarmScheduler {
  let timer: unknown;
  let lastSent = -Infinity;
  const sentAt = new Map<string, number>();
  const arm = (name: string, ms: number) => {
    timer = timers.set(() => {
      timer = undefined;
      const t = now();
      const wait = lastSent + o.minGapMs - t;
      if (wait > 0) return arm(name, wait);
      if (t - (sentAt.get(name) ?? -Infinity) < o.sameMs) return;
      lastSent = t;
      sentAt.set(name, t);
      if (sentAt.size > 200) sentAt.delete(sentAt.keys().next().value as string);
      send(name);
    }, ms);
  };
  return {
    rest(name) {
      if (timer !== undefined) { timers.clear(timer); timer = undefined; }
      if (name) arm(name, o.restMs);
    },
    dispose() {
      if (timer !== undefined) timers.clear(timer);
      timer = undefined;
    },
  };
}

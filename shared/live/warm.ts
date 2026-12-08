// Channel prewarm scheduling (pure, unit-tested in tests/unit/live-warm.test.ts). The guide tells the server "this channel is about to be
// opened" once the focus has RESTED on it: not while the D-pad is sweeping across rows. Hard limits on the client side too, so a held arrow
// key can never turn into a stream of requests: a rest time, a minimum gap between two requests, and one request per channel per cooldown.
// (The server has its own caps and stays silent while anything is playing: server/src/live/livestart.ts WarmLimiter.)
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

// ---- the channels beside the one that is playing ----
// A channel-up / channel-down press is the likeliest next tune-in of a viewer who is watching live TV, so once a channel has been playing
// for a moment the server resolves the two channels next to it (the same one-pass resolve a press runs), and a zap finds them in RAM.
// Two waves (the result lives 30 s at most on the server) and a few seconds between channels; the server has its own budget for this
// (4 a minute, one at a time) and the whole thing is cancelled by leaving the channel, so a viewer who keeps zapping never triggers it.
export const AHEAD_WAVES_MS = [3500, 16_000];
export const AHEAD_GAP_MS = 3200;

/** the names of the channels next to `currentId` in the zapping lineup: channel up first, then down (none for a lineup of one) */
export function neighbourNames(list: { id: string; name: string }[], currentId: string): string[] {
  const i = list.findIndex((c) => c.id === currentId);
  if (i < 0 || list.length < 2) return [];
  const up = list[(i + 1) % list.length]!;
  const down = list[(i - 1 + list.length) % list.length]!;
  return [...new Set([up.name, down.name])].filter((n) => n && n !== list[i]!.name);
}

/** when each neighbour is asked for: [delay in ms, name] */
export function aheadSchedule(names: string[]): [number, string][] {
  return AHEAD_WAVES_MS.flatMap((w) => names.map((n, k): [number, string] => [w + k * AHEAD_GAP_MS, n]));
}

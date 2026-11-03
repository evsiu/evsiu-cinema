// Ads on sports channels that follow the broadcast's own flow (docs/sports-ads.md). Pure: no DOM, no clock, no network.
//
// Break SIGNAL: only the channel's own marks (CUE-OUT/IN, SCTE-35, relay tag; shared/ad-spans.ts). This file never decides THAT a break
// happens, only what is shown while one runs: how long it was announced to be classes it (a 30 s timeout is not a 4 minute halftime),
// the class picks the format, and the planner lays out creatives with the chrome (corner bug, lower-third, banner strip, stingers) timed
// against each creative. The game-state feed (timeouts, period ends) is NOT a signal: its latency against the picture was never measured.
//
// Creatives are the house videos of the ads folder (placeholders; no ad network). The sponsor label of the chrome is the creative's name.

export interface Creative { id: string; name: string; url: string; /** length in seconds, once known (video metadata) */ durSec?: number }
export type Layout = 'full' | 'lbar';
export type BreakClass = 'short' | 'standard' | 'long' | 'unknown';
export type BannerVariant = 'slide' | 'sweep' | 'rise';

/** announced length up to this is a timeout class break, from LONG_MIN_SEC up it is a period / halftime class break */
export const SHORT_MAX_SEC = 45;
export const LONG_MIN_SEC = 150;
/** a creative whose length is not known yet is planned as this long */
export const ASSUMED_CREATIVE_SEC = 15;
/** with no announced length, plan this far ahead (the same bound as shared/ad-spans.ts' default) */
export const DEFAULT_HORIZON_SEC = 300;
export const STINGER_IN_MS = 700;
export const STINGER_BETWEEN_MS = 450;
export const BANNER_VARIANTS: readonly BannerVariant[] = ['slide', 'sweep', 'rise'];

/** what the device can draw: `canSqueeze` = the channel's picture can be scaled while our video plays (not on a TV: one video plane); `landscape` = the stage is wide enough for an L-bar */
export interface Caps { canSqueeze: boolean; landscape: boolean }

export function classifyBreak(announcedSec?: number): BreakClass {
  if (announcedSec === undefined || !Number.isFinite(announcedSec) || announcedSec <= 0) return 'unknown';
  if (announcedSec <= SHORT_MAX_SEC) return 'short';
  if (announcedSec >= LONG_MIN_SEC) return 'long';
  return 'standard';
}

/**
 * Which layout the n-th creative of a break gets. Timeouts and ordinary commercial breaks squeeze the channel back (the L-bar) where the
 * device can; a long break alternates the whole picture with the L-bar; a break of unknown length, a window the channel itself framed
 * (`boxed`: our video fills that window) and every device that cannot squeeze get the plain cover.
 */
export function layoutFor(cls: BreakClass, caps: Caps, boxed: boolean, index: number): Layout {
  if (!caps.canSqueeze || !caps.landscape || boxed) return 'full';
  if (cls === 'short' || cls === 'standard') return 'lbar';
  if (cls === 'long') return index % 2 === 0 ? 'full' : 'lbar';
  return 'full';
}

/** timings in ms from the start of one creative */
export interface ChromeScript {
  /** the corner icon: on for the whole creative */ bug: boolean;
  lowerThird?: { at: number; dur: number };
  /** banner strip (an L-bar's bottom row is on for the whole creative) */ banner?: { at: number; dur: number };
  /** the animated wipe over the cut into this creative */ stinger?: { dur: number };
}

export function chromeScript(layout: Layout, durSec: number | undefined, o: { first: boolean; cls: BreakClass }): ChromeScript {
  const d = Math.max(0, durSec ?? ASSUMED_CREATIVE_SEC) * 1000;
  const stinger = d >= 3000 ? { dur: o.first && o.cls !== 'short' ? STINGER_IN_MS : STINGER_BETWEEN_MS } : undefined;
  const s: ChromeScript = { bug: d >= 5000 };
  if (stinger) s.stinger = stinger;
  if (layout === 'lbar') {
    if (d >= 5000) s.banner = { at: 0, dur: d };
    return s;
  }
  const ltAt = (stinger?.dur ?? 0) + 300;
  if (d >= 8000) s.lowerThird = { at: ltAt, dur: 4500 };
  if (d >= 12000) {
    const at = Math.max((s.lowerThird ? s.lowerThird.at + s.lowerThird.dur : 0) + 1500, Math.round(d * 0.55));
    if (at + 5000 <= d - 1000) s.banner = { at, dur: 5000 };
  }
  return s;
}

export interface PlanItem {
  index: number; /** ms since the break started */ at: number; creative: Creative; layout: Layout; durSec: number;
  script: ChromeScript; variant: BannerVariant;
  /** the break ends before this creative does (it is cut where the channel comes back) */ clipped: boolean;
}

/** one pick from `list`, never `last` (a single-element list repeats it) */
export function pickCreative(list: readonly Creative[], last: string | undefined, rnd: () => number): Creative | undefined {
  if (!list.length) return undefined;
  const pool = list.length > 1 ? list.filter((c) => c.id !== last) : list;
  return pool[Math.min(pool.length - 1, Math.floor(rnd() * pool.length))];
}
export function pickVariant(last: BannerVariant | undefined, rnd: () => number): BannerVariant {
  const pool = BANNER_VARIANTS.filter((v) => v !== last);
  return pool[Math.min(pool.length - 1, Math.floor(rnd() * pool.length))]!;
}

export interface PlanInput {
  /** every creative */ pool: readonly Creative[];
  /** a pool of its own per layout (defaults to `pool`) */ pools?: Partial<Record<Layout, readonly Creative[]>>;
  /** the channel's announced break length; unknown = plan DEFAULT_HORIZON_SEC ahead (the break ends whenever the channel says so) */ announcedSec?: number;
  caps: Caps; boxed: boolean;
  /** the creative / banner style shown last, also from an earlier break: this plan never opens with them */ lastCreative?: string; lastVariant?: BannerVariant;
  rnd?: () => number; maxItems?: number;
}

/**
 * The creatives of one break in order with their start times: random from the pool, never the same twice in a row (also against the last
 * one of the previous break), each with its layout and chrome. The plan runs to the announced end (or the default horizon) and the last
 * creative is cut there: an abrupt end is accepted, content is never missed.
 */
export function planBreak(o: PlanInput): PlanItem[] {
  const rnd = o.rnd ?? Math.random;
  const cls = classifyBreak(o.announcedSec);
  const horizon = (o.announcedSec && o.announcedSec > 0 ? o.announcedSec : DEFAULT_HORIZON_SEC) * 1000;
  const out: PlanItem[] = [];
  let t = 0;
  let last = o.lastCreative;
  let lastV = o.lastVariant;
  for (let i = 0; i < (o.maxItems ?? 40) && t < horizon; i++) {
    const layout = layoutFor(cls, o.caps, o.boxed, i);
    const c = pickCreative(o.pools?.[layout] ?? o.pool, last, rnd);
    if (!c) break;
    const durSec = c.durSec ?? ASSUMED_CREATIVE_SEC;
    const variant = pickVariant(lastV, rnd);
    out.push({ index: i, at: t, creative: c, layout, durSec, script: chromeScript(layout, durSec, { first: i === 0, cls }), variant, clipped: t + durSec * 1000 > horizon });
    t += durSec * 1000;
    last = c.id;
    lastV = variant;
  }
  return out;
}

/** the plan item playing `ms` into the break (the last one once past the end) */
export function itemAt(plan: readonly PlanItem[], ms: number): PlanItem | undefined {
  let cur: PlanItem | undefined;
  for (const p of plan) if (p.at <= ms) cur = p;
  return cur;
}

/** is a chrome element (a `{at, dur}` of the script) on `ms` into its creative */
export const onAt = (e: { at: number; dur: number } | undefined, ms: number): boolean => !!e && ms >= e.at && ms < e.at + e.dur;

/** the sports ads apply to a live session when it is a game (linked) or its current programme is flagged sports */
export function isSportsLive(live: { game?: unknown; now?: { isSports?: boolean } } | undefined): boolean {
  return !!live && (!!live.game || !!live.now?.isSports);
}

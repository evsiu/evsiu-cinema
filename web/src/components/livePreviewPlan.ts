// Which live-tile previews stream, what is warmed for the next focus move, which rendition a tile starts on, and when a tile
// that has not shown a picture falls back to its logo. Pure (unit-tested in tests/unit/live-preview-plan.test.ts).
//
// Decoder budget (why): a Fire TV Stick has one hardware H.264 decoder that decodes a stream well and a second one poorly (the grey,
// juddering tiles of the four-at-once strip). So on a TV exactly one tile streams, the FOCUSED one (or the first tile before the
// D-pad has touched the row); every other tile keeps its logo, and the focus neighbours are only WARMED on the server (playlist +
// start rendition + first segment in RAM, no decoder involved), so moving focus costs one request, not a cold tune-in.

/** the highest start-rendition bandwidth of a tile preview; the same number the server primes with (server/src/livestart.ts PREVIEW_MAX_BW) */
export const PREVIEW_MAX_BW = 5_000_000;
/** a tile with no first frame by now shows its logo for good and its session is dropped */
export const FIRST_FRAME_BUDGET_MS = 9_000;
/** after a failure the tile is not retried for this long (the user can still press it to open the channel) */
export const RETRY_AFTER_MS = 30_000;
/** how long the focus rests on a tile before it starts streaming (a held D-pad sweeps across the row without starting anything) */
export const TV_DWELL_MS = 250;

export interface PlanInput {
  /** the strip's channel ids in tile order */
  ids: string[];
  /** the tile the focus is on (null: not touched yet) */
  focusId: string | null;
  tv: boolean;
  /** decoder budget off a TV (phone 2, desktop 4) */
  max: number;
  /** ids whose preview failed lately: skipped */
  failed?: ReadonlySet<string>;
}
export interface Plan {
  /** channel ids that stream now, focused first */
  play: string[];
  /** channel ids whose start is prepared on the server, nearest first (never an id that plays) */
  warm: string[];
}

export function planPreviews({ ids, focusId, tv, max, failed }: PlanInput): Plan {
  if (!ids.length) return { play: [], warm: [] };
  const at = Math.max(0, focusId ? ids.indexOf(focusId) : 0);
  // nearest to the focus first, the right neighbour before the left one (the row is walked rightwards)
  const order = ids.map((id, i) => ({ id, d: Math.abs(i - at), right: i >= at ? 0 : 1 })).sort((a, b) => a.d - b.d || a.right - b.right).map((x) => x.id);
  const ok = order.filter((id) => !failed?.has(id));
  const budget = tv ? 1 : Math.max(1, max);
  const play = ok.slice(0, budget);
  const warm = order.filter((id) => !play.includes(id)).slice(0, tv ? 2 : 1);
  return { play, warm };
}

export interface LevelInfo { bitrate: number; height?: number; videoCodec?: string }

/**
 * The rendition a tile starts on and is capped at: the best H.264 with bandwidth <= maxBw (720p-class), else the best that fits,
 * else the lowest. The same rule the server uses to prime the start rendition, so the first playlist + segment are already in RAM.
 * Returns an index into `levels` (hls.js lists them by bitrate), -1 when there are none.
 */
export function pickPreviewLevel(levels: LevelInfo[], maxBw = PREVIEW_MAX_BW): number {
  if (!levels.length) return -1;
  const hevc = (l: LevelInfo) => /hvc1|hev1|av01|vp09/i.test(l.videoCodec ?? '');
  const idx = levels.map((_, i) => i);
  const byBw = (a: number, b: number) => levels[b]!.bitrate - levels[a]!.bitrate;
  const fits = idx.filter((i) => levels[i]!.bitrate <= maxBw);
  const best = fits.filter((i) => !hevc(levels[i]!)).sort(byBw)[0] ?? fits.sort(byBw)[0];
  if (best !== undefined) return best;
  return idx.sort((a, b) => levels[a]!.bitrate - levels[b]!.bitrate)[0]!;
}

export type TileState = 'logo' | 'loading' | 'video';

/**
 * What a tile shows. The picture is only ever shown after a real frame was painted and while it keeps playing:
 * - not wanted / failed / timed out: the logo
 * - wanted, no frame yet: the logo (the video element is transparent: never a black tile)
 * - a frame painted and not stalled: the video (crossfade, opacity only)
 */
export function tileState(s: { wanted: boolean; failed: boolean; frame: boolean; stalled: boolean; waitedMs: number }): TileState {
  if (!s.wanted || s.failed) return 'logo';
  if (s.frame && !s.stalled) return 'video';
  if (!s.frame && s.waitedMs >= FIRST_FRAME_BUDGET_MS) return 'logo';
  return 'loading';
}

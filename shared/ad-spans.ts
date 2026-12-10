// Where a live channel's own ad breaks lie on the player's timeline, read from the media playlist's tags (CUE-OUT / CUE-OUT-CONT / CUE-IN,
// EXT-X-DATERANGE SCTE35, the relay's `#EXT-X-EVSIU-AD[:OFFSET=,END=]`). The player compares its playhead with these spans every few tens of
// milliseconds, so a cover starts and stops AT the break (inside a segment, when the splice is), not at the next timeupdate or segment edge.
// Port of clients/android-tv/core AdCues.spans (the native player runs the same maths); both are covered by tests with the same cases.
import { cueFromTags } from './ad-cues';

/** one segment of the playlist: start on the player's clock (seconds), its length, and the tag lines that precede it */
export interface CueSeg { start: number; dur: number; tags: readonly (readonly string[])[] }
/**
 * One break. `end` is where it ends according to the tags (the segment edge, `END` inside a segment, or the safety bound while no end has
 * been seen yet); `hardEnd` is the safety bound (announced length, 300 s when unknown, + 4 s); `announcedEnd` = start + the announced length.
 * `frag` = made of tagged segments (ends at the first untagged one); false = CUE-OUT ... CUE-IN.
 */
export interface AdSpan { start: number; end: number; hardEnd: number; announcedEnd?: number; frag: boolean }
/**
 * A bare-CUE-OUT break in progress (the cover is up), handed back in on the next look at the playlist, for when its CUE-OUT slid out of the
 * window. `start` / `announcedEnd`: where it began and its announced end; the carry is only used when `start` lies BEFORE the window (a
 * CUE-OUT still in the window is read again, with its length: carrying it over that lost the length and with it the "Back to live in" time).
 */
export interface AdCarry { hardEnd: number; start?: number; announcedEnd?: number }

const DEFAULT_SEC = 300;
const SLACK_SEC = 4;
const MAX_LEAD_SEC = 30;

export function adSpans(segs: readonly CueSeg[], carry?: AdCarry | null): AdSpan[] {
  const out: AdSpan[] = [];
  let open = false;
  let frag = false;
  let start = 0;
  let hardEnd = 0;
  let announcedEnd: number | undefined;
  let announcedKnown = false;
  if (carry && segs.length && (carry.start === undefined || carry.start < segs[0]!.start - 0.5)) {
    open = true;
    start = segs[0]!.start;
    hardEnd = carry.hardEnd;
    if (carry.announcedEnd !== undefined) { announcedEnd = carry.announcedEnd; announcedKnown = true; }
  }
  const close = (at: number) => {
    out.push({ start, end: Math.max(start, Math.min(at, hardEnd)), hardEnd, ...(announcedEnd !== undefined ? { announcedEnd } : {}), frag });
    open = false;
    announcedEnd = undefined;
    announcedKnown = false;
  };
  // a CUE-OUT-CONT says how long is left from THIS segment's start: that is the freshest end there is
  const remainder = (segStart: number, elapsed: number | undefined, total: number | undefined) => {
    if (elapsed === undefined || total === undefined || announcedKnown) return;
    announcedEnd = segStart + Math.max(0, total - elapsed);
    hardEnd = announcedEnd + SLACK_SEC;
  };
  for (const s of segs) {
    const c = cueFromTags(s.tags);
    const inAd = !!(c.out || c.cont || c.ad);
    if (open && s.start >= hardEnd) close(hardEnd);
    if (!open) {
      if (!inAd) continue;
      open = true;
      frag = !!(c.ad || c.cont);
      start = s.start + Math.min(c.startOffset ?? 0, MAX_LEAD_SEC);
      const announced = typeof c.out === 'number' ? c.out : undefined;
      hardEnd = start + (announced ?? DEFAULT_SEC) + SLACK_SEC;
      announcedEnd = announced !== undefined ? start + announced : undefined;
      announcedKnown = announced !== undefined;
      if (announced === undefined) remainder(s.start, c.elapsed, c.total);
      if (c.endOffset !== undefined) close(s.start + c.endOffset);
      continue;
    }
    if (c.ad || c.cont) frag = true;
    if (c.cont) remainder(s.start, c.elapsed, c.total);
    if (c.endOffset !== undefined && inAd) { close(s.start + c.endOffset); continue; }
    if (c.inn || (frag && !inAd)) {
      close(s.start);
      // (a CUE-IN segment that is itself an ad again starts the next break)
      if (inAd) { open = true; frag = !!(c.ad || c.cont); start = s.start; hardEnd = start + DEFAULT_SEC + SLACK_SEC; announcedEnd = undefined; announcedKnown = false; }
    }
  }
  if (open) close(hardEnd);
  return out;
}

/** the break the playhead (the player's clock, seconds) is inside, if any */
export function spanAt(spans: readonly AdSpan[], t: number): AdSpan | undefined {
  return spans.find((s) => t >= s.start && t < s.end);
}

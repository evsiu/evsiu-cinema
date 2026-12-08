// Finds a live channel's ad breaks when its playlist says nothing: cable-style feeds carry SCTE-35 inside the MPEG-TS segments
// (a PMT stream of type 0x86). Segments are read once each (they are cached for playback anyway); the break's state is followed
// across the playlist window and the ad segments are tagged `#EXT-X-EVSIU-AD`, exactly like Pluto-style stitched ads.
// Fragmented-MP4 / CMAF playlists (`#EXT-X-MAP`) carry SCTE-35 as `emsg` boxes instead (emsg.ts): the same pipeline, read per segment.
import { HAS_MARKERS, playlistSegments, tagSegments } from '../live/livehls';
import { fmp4SegmentInfo, parseInit, type InitInfo } from './emsg';
import { ptsDelta, scte35Events, scte35Pids, segmentStartPts, type SpliceEvent } from './scte35';

interface St { ad: boolean; left?: number }
/** what is known of one segment: its SCTE-35 events and the PTS of its first picture */
interface Seg { events: SpliceEvent[]; pts?: number }
const PROBE_TTL = 20 * 60_000;

/** where an event lands: the segment holding the splice point (by PTS when both are known, else the segment carrying the message) and how far into it */
export function placeEvent(e: SpliceEvent, own: number, segs: readonly { dur: number; pts?: number }[]): { idx: number; offset: number } | null {
  if (e.ptsSec === undefined) return { idx: own, offset: 0 };
  let hit = -1;
  let off = 0;
  for (let j = own; j < segs.length; j++) {
    const p = segs[j]!.pts;
    if (p === undefined) continue;
    const d = ptsDelta(p, e.ptsSec);
    if (d < -0.05) break; // this segment starts after the splice: the previous one holds it
    hit = j;
    off = Math.max(0, d);
  }
  if (hit < 0) return { idx: own, offset: 0 }; // no timestamps to go by: the segment with the message (the old behaviour)
  // the splice is past the end of the last segment we can see: it has not arrived yet, so nothing is covered yet
  if (hit === segs.length - 1 && off > segs[hit]!.dur + 0.5) return null;
  if (hit < segs.length - 1 && segs[hit + 1]!.pts === undefined && off > segs[hit]!.dur + 0.5) return null; // an unread segment follows
  return { idx: hit, offset: Math.min(off, segs[hit]!.dur) };
}

export class AdTracker {
  private probes = new Map<string, { scte: boolean; at: number }>();
  private info = new Map<string, Seg>();
  private enter = new Map<string, St>();
  private inits = new Map<string, InitInfo | null>();
  constructor(private getSeg: (url: string) => Promise<Uint8Array | null>, private now: () => number = Date.now) {}

  /** `key` identifies the channel's media playlist; returns the playlist with its ad segments tagged (or untouched) */
  async mark(key: string, text: string, base: string, budgetMs = 5000): Promise<string> {
    if (HAS_MARKERS.test(text)) return text;
    const segs = playlistSegments(text, base);
    if (segs.length < 2) return text;
    const map = /#EXT-X-MAP:[^\n]*URI="([^"]+)"/i.exec(text);
    const fmp4 = /#EXT-X-MAP:/i.test(text);
    let init: InitInfo | undefined;
    if (fmp4) {
      // the init segment gives the track timescales (tfdt ticks -> seconds); fetched once per URL. No init: v1 emsg times are still placed by their own clock
      let initUrl: string | undefined;
      try { initUrl = map ? new URL(map[1]!, base).toString() : undefined; } catch { /* unparsable */ }
      if (initUrl) {
        if (!this.inits.has(initUrl)) {
          const ib = await this.getSeg(initUrl).catch(() => null);
          this.inits.set(initUrl, ib ? parseInit(ib) : null);
          while (this.inits.size > 100) this.inits.delete(this.inits.keys().next().value as string);
        }
        init = this.inits.get(initUrl) ?? undefined;
      }
    }
    let pr = this.probes.get(key);
    // an emsg only exists in the segments that carry a cue, so there is nothing to probe for in fMP4: its new segments are all read
    if (!fmp4 && (!pr || this.now() - pr.at > PROBE_TTL)) {
      const b = await this.getSeg(segs[segs.length - 2]!.url).catch(() => null);
      pr = { scte: !!b && scte35Pids(b).length > 0, at: this.now() };
      this.probes.set(key, pr);
      if (this.probes.size > 500) this.probes.delete(this.probes.keys().next().value as string);
    }
    if (!fmp4 && !pr?.scte) return text;
    // read the segments not seen yet (a few at a time, within the budget; unread ones are retried on the next poll)
    const todo = segs.filter((s) => !this.info.has(s.url));
    const deadline = this.now() + budgetMs;
    let i = 0;
    await Promise.all(Array.from({ length: Math.min(4, todo.length) }, async () => {
      while (i < todo.length && this.now() < deadline) {
        const s = todo[i++]!;
        const b = await this.getSeg(s.url).catch(() => null);
        if (!b) continue;
        if (fmp4) this.info.set(s.url, fmp4SegmentInfo(b, init));
        else { const pts = segmentStartPts(b); this.info.set(s.url, { events: scte35Events(b), ...(pts !== undefined ? { pts } : {}) }); }
      }
    }));
    // place every event: in the segment its PTS falls in (the cue message normally travels a few seconds ahead of the splice)
    const sp = segs.map((s) => ({ dur: s.dur, pts: this.info.get(s.url)?.pts }));
    const at: { kind: 'out' | 'in'; dur?: number; offset: number; pts: number }[][] = segs.map(() => []);
    segs.forEach((s, k) => {
      for (const e of this.info.get(s.url)?.events ?? []) {
        const pl = placeEvent(e, k, sp);
        if (pl) at[pl.idx]!.push({ kind: e.kind, ...(e.durationSec ? { dur: e.durationSec } : {}), offset: pl.offset, pts: e.ptsSec ?? 0 });
      }
    });
    // follow the break across the window
    let st: St = { ...(this.enter.get(segs[0]!.url) ?? { ad: false }) };
    const tags: (boolean | string)[] = [];
    segs.forEach((s, k) => {
      if (k > 0 && st.left !== undefined) {
        st.left -= segs[k - 1]!.dur;
        if (st.left <= 0.5) st = { ad: false };
      }
      this.enter.set(s.url, { ...st });
      const wasAd = st.ad;
      let offset: number | undefined;
      let end: number | undefined;
      for (const e of at[k]!.sort((a, b) => a.offset - b.offset)) {
        if (e.kind === 'out') { st = { ad: true, ...(e.dur ? { left: e.dur + e.offset } : {}) }; if (!wasAd && e.offset > 0.05) offset = e.offset; end = undefined; }
        else { if (st.ad) end = e.offset; st = { ad: false }; }
      }
      const attrs: string[] = [];
      if (offset !== undefined) attrs.push(`OFFSET=${offset.toFixed(3)}`);
      if (st.ad || wasAd || offset !== undefined) {
        if (!st.ad && end !== undefined && end > 0.05) attrs.push(`END=${end.toFixed(3)}`);
      }
      // a segment holding only the tail of a break (the in at some offset) is still an ad segment for that long
      tags.push(st.ad || (wasAd && end !== undefined && end > 0.05) || (offset !== undefined && end !== undefined) ? attrs.join(',') || true : false);
    });
    while (this.info.size > 600) this.info.delete(this.info.keys().next().value as string);
    while (this.enter.size > 600) this.enter.delete(this.enter.keys().next().value as string);
    return tags.some(Boolean) ? tagSegments(text, base, (_abs, idx) => tags[idx] ?? false) : text;
  }
}

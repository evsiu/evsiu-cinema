// Finds a live channel's ad breaks when its playlist says nothing: cable-style feeds carry SCTE-35 inside the MPEG-TS segments
// (a PMT stream of type 0x86). Segments are read once each (they are cached for playback anyway); the break's state is followed
// across the playlist window and the ad segments are tagged `#EXT-X-EVSIU-AD`, exactly like Pluto-style stitched ads.
import { HAS_MARKERS, playlistSegments, tagSegments } from './livehls';
import { scte35Events, scte35Pids, type SpliceEvent } from './scte35';

interface St { ad: boolean; left?: number }
const PROBE_TTL = 20 * 60_000;

export class AdTracker {
  private probes = new Map<string, { scte: boolean; at: number }>();
  private events = new Map<string, SpliceEvent[]>();
  private enter = new Map<string, St>();
  constructor(private getSeg: (url: string) => Promise<Uint8Array | null>, private now: () => number = Date.now) {}

  /** `key` identifies the channel's media playlist; returns the playlist with its ad segments tagged (or untouched) */
  async mark(key: string, text: string, base: string, budgetMs = 5000): Promise<string> {
    if (HAS_MARKERS.test(text)) return text;
    const segs = playlistSegments(text, base);
    if (segs.length < 2 || /#EXT-X-MAP:/i.test(text)) return text; // fragmented MP4 carries SCTE-35 differently: not read here
    let pr = this.probes.get(key);
    if (!pr || this.now() - pr.at > PROBE_TTL) {
      const b = await this.getSeg(segs[segs.length - 2]!.url).catch(() => null);
      pr = { scte: !!b && scte35Pids(b).length > 0, at: this.now() };
      this.probes.set(key, pr);
      if (this.probes.size > 500) this.probes.delete(this.probes.keys().next().value as string);
    }
    if (!pr.scte) return text;
    // read the segments not seen yet (a few at a time, within the budget; unread ones are retried on the next poll)
    const todo = segs.filter((s) => !this.events.has(s.url));
    const deadline = this.now() + budgetMs;
    let i = 0;
    await Promise.all(Array.from({ length: Math.min(4, todo.length) }, async () => {
      while (i < todo.length && this.now() < deadline) {
        const s = todo[i++]!;
        const b = await this.getSeg(s.url).catch(() => null);
        if (b) this.events.set(s.url, scte35Events(b));
      }
    }));
    // follow the break across the window
    let st: St = { ...(this.enter.get(segs[0]!.url) ?? { ad: false }) };
    const ad: boolean[] = [];
    segs.forEach((s, k) => {
      if (k > 0 && st.left !== undefined) {
        st.left -= segs[k - 1]!.dur;
        if (st.left <= 0.5) st = { ad: false };
      }
      this.enter.set(s.url, { ...st });
      for (const e of this.events.get(s.url) ?? []) st = e.kind === 'out' ? { ad: true, ...(e.durationSec ? { left: e.durationSec } : {}) } : { ad: false };
      ad.push(st.ad);
    });
    while (this.events.size > 600) this.events.delete(this.events.keys().next().value as string);
    while (this.enter.size > 600) this.enter.delete(this.enter.keys().next().value as string);
    return ad.some(Boolean) ? tagSegments(text, base, (_abs, idx) => ad[idx] === true) : text;
  }
}

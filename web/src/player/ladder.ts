// A converted film comes in several qualities (server/src/playback/ladder.ts): this picks which one to load, so a line that dips gives a
// softer picture for a while instead of a stop. hls.js's own rules don't fit: it thinks a change is free, but here each one starts a new
// conversion on the server (about 3 s), and it never drops a piece that is too slow before the film has started.

/** starting another quality's conversion takes about this long before its first bytes come (s) */
const CHANGE_SEC = 3;
/** a piece is judged once it has been coming in for this long (s): the first bytes after a pause arrive in a burst or a trickle */
const LOOK_SEC = 1;
/** with less than this loaded ahead, a line slower than the film makes it go down (s) */
const LOW_SEC = 20;
/** it goes up only with this much loaded ahead (s) and this much more line than the better quality takes */
const HIGH_SEC = 12;
const ROOM_UP = 1.5;
const ROOM_DOWN = 1.15;
/** the next pieces may be this much bigger than the last ones */
const NEED_ROOM = 1.2;
/** the first wait before going up again (s), doubled each time going up turned out too much */
const REST_SEC = 8;
const REST_MAX = 240;

/** what the piece on its way looks like */
export interface Coming {
  /** its length in the film (s) */
  sec: number;
  /** seconds since its first byte */
  forSec: number;
  loaded: number;
  /** its size, when the server said it */
  total?: number;
}

export class LadderChooser {
  level: number;
  private fast = 0;
  private slow = 0;
  private movedAt = -Infinity;
  private wentUpAt = -Infinity;
  private rest = REST_SEC;
  /** what the film itself takes in the best quality (bits/s), learned from its pieces: a quiet film stays far under the quality's limit */
  private need = 0;
  /** `rates`: bits/s of each quality, lowest first */
  constructor(private rates: number[], level = rates.length - 1) {
    this.level = level;
  }

  /** the line, on the careful side (bits/s) */
  get line(): number {
    return Math.min(this.fast, this.slow);
  }

  /** what a quality takes of the line (bits/s) */
  private takes(i: number): number {
    return this.need ? Math.min(this.rates[i]!, this.need) : this.rates[i]!;
  }

  private fitting(line: number): number {
    for (let i = this.rates.length - 1; i > 0; i--) if (this.takes(i) * ROOM_DOWN <= line) return i;
    return 0;
  }

  private go(level: number, now: number): number {
    if (level < this.level && now - this.wentUpAt < 60) this.rest = Math.min(REST_MAX, this.rest * 2);
    if (level > this.level) this.wentUpAt = now;
    this.movedAt = now;
    return (this.level = level);
  }

  /** a piece is in: the quality for the next one. `ahead`: seconds of film loaded ahead; `filmSec`: how much film the piece holds */
  loaded(bytes: number, sec: number, ahead: number, now: number, filmSec = 0): number {
    // (only the best quality tells: a lower one is a smaller picture. A busier scene counts at once, a quieter one slowly)
    if (filmSec > 0 && bytes > 0 && this.level === this.rates.length - 1) {
      const took = ((bytes * 8) / filmSec) * NEED_ROOM;
      this.need = Math.max(took, this.need ? this.need + (took - this.need) * 0.2 : took);
    }
    if (bytes > 50_000 && sec > 0) {
      const bps = (bytes * 8) / Math.max(sec, 0.02);
      const mix = (old: number, share: number) => (old ? old + (bps - old) * share : bps);
      this.fast = mix(this.fast, 0.6);
      this.slow = mix(this.slow, 0.2);
    }
    if (!this.line) return this.level;
    if (ahead < LOW_SEC && this.takes(this.level) > this.fast) {
      const to = Math.min(this.level, this.fitting(this.fast));
      return to < this.level ? this.go(to, now) : this.level;
    }
    const up = this.level + 1;
    if (up < this.rates.length && ahead >= HIGH_SEC && now - this.movedAt >= this.rest && this.takes(up) * ROOM_UP <= this.line) {
      let to = up;
      while (to + 1 < this.rates.length && this.takes(to + 1) * ROOM_UP <= this.line) to++;
      return this.go(to, now);
    }
    return this.level;
  }

  /** a piece still on its way: the lower quality to drop it for, or null to let it come */
  coming(p: Coming, ahead: number, now: number): number | null {
    if (this.level === 0 || p.forSec < LOOK_SEC) return null;
    const bps = (p.loaded * 8) / p.forSec;
    const size = p.total || (p.sec * this.takes(this.level)) / 8;
    const left = (Math.max(0, size - p.loaded) * 8) / Math.max(bps, 1);
    // in time, or nearly here anyway
    if (left < ahead - 0.5) return null;
    const to = Math.min(this.level - 1, this.fitting(bps));
    if (left < CHANGE_SEC + (p.sec * this.takes(to)) / Math.max(bps, 1)) return null;
    this.fast = bps;
    this.slow = this.slow ? Math.min(this.slow, (this.slow + bps) / 2) : bps;
    return this.go(to, now);
  }
}

/** the address that asks the server for the lower qualities too; one that is not our server's own stays as it is (a saved film) */
export function askLadder(url: string): string {
  return /\/api\/stream\/[^?]*master\.m3u8/i.test(url) ? `${url}${url.includes('?') ? '&' : '?'}ladder=1` : url;
}

interface Frag { type?: string; sn?: number | 'initSegment'; level?: number; duration: number; stats: { loaded: number; total: number; aborted?: boolean; loading: { start: number; first: number; end: number } }; abortRequests?: () => void }
/** the slice of hls.js this needs (a fake in the unit test) */
export interface LadderHls {
  levels: { bitrate: number }[];
  startLevel: number;
  loadLevel: number;
  on(ev: string, fn: (ev: string, d: { frag?: Frag }) => void): void;
  off(ev: string, fn: (ev: string, d: { frag?: Frag }) => void): void;
  trigger(ev: string, d: unknown): unknown;
}

const aheadOf = (v: HTMLVideoElement): number => {
  const t = v.currentTime;
  for (let i = 0; i < v.buffered.length; i++) if (t >= v.buffered.start(i) - 0.3 && t < v.buffered.end(i)) return v.buffered.end(i) - t;
  return 0;
};

/** picks the quality of a film that has several. Returns the detach */
export function climbLadder(h: LadderHls, events: Record<'MANIFEST_PARSED' | 'FRAG_LOADING' | 'FRAG_LOADED' | 'FRAG_BUFFERED' | 'FRAG_LOAD_EMERGENCY_ABORTED', string>, v: HTMLVideoElement, onMove?: (from: number, to: number, lineMbps: number) => void): () => void {
  let pick: LadderChooser | null = null;
  /** the piece on its way */
  let now: Frag | null = null;
  let next: { after: Frag; from: number; to: number } | null = null;
  const clock = () => performance.now() / 1000;
  const film = (f?: Frag): f is Frag => !!f && f.type === 'main' && f.sn !== 'initSegment';
  const move = (from: number, to: number) => {
    if (from === to) return;
    h.loadLevel = to;
    onMove?.(from, to, (pick?.line ?? 0) / 1e6);
  };
  /** the piece on its way is let go, the way hls.js itself drops one that takes too long */
  const drop = () => {
    const f = now;
    now = null;
    if (!f) return;
    f.abortRequests?.();
    h.trigger(events.FRAG_LOAD_EMERGENCY_ABORTED, { frag: f, part: null, stats: f.stats });
  };
  const onParsed = () => {
    if (h.levels.length < 2) return;
    // lowest first is how hls.js keeps them. The best one is what the server chose for this line, so it starts there
    pick = new LadderChooser(h.levels.map((l) => l.bitrate));
    h.startLevel = pick.level;
    h.loadLevel = pick.level;
  };
  const onLoading = (_e: string, d: { frag?: Frag }) => {
    if (film(d.frag)) now = d.frag;
  };
  const onLoaded = (_e: string, d: { frag?: Frag }) => {
    if (!film(d.frag)) return;
    if (now === d.frag) now = null;
    if (!pick) return;
    const s = d.frag.stats;
    const from = pick.level;
    // (not at once: until the piece is in the buffer hls.js would load it a second time in the other quality)
    const to = pick.loaded(s.loaded, ((s.loading.end || performance.now()) - s.loading.first) / 1000, Math.max(aheadOf(v), d.frag.duration), clock(), d.frag.duration);
    if (to !== from) next = { after: d.frag, from, to };
  };
  const onBuffered = (_e: string, d: { frag?: Frag }) => {
    if (!next || d.frag !== next.after) return;
    const { from, to } = next;
    next = null;
    move(from, to);
    drop(); // hls.js has asked for the next piece already, in the old quality
  };
  const id = setInterval(() => {
    const f = now;
    if (!pick || !f || f.stats.aborted || !f.stats.loading.first || f.stats.loading.end || f.level !== pick.level || next) return;
    const from = pick.level;
    const to = pick.coming({ sec: f.duration, forSec: (performance.now() - f.stats.loading.first) / 1000, loaded: f.stats.loaded, total: f.stats.total }, aheadOf(v), clock());
    if (to === null) return;
    move(from, to);
    drop();
  }, 250);
  h.on(events.MANIFEST_PARSED, onParsed);
  h.on(events.FRAG_LOADING, onLoading);
  h.on(events.FRAG_LOADED, onLoaded);
  h.on(events.FRAG_BUFFERED, onBuffered);
  return () => {
    clearInterval(id);
    h.off(events.MANIFEST_PARSED, onParsed);
    h.off(events.FRAG_LOADING, onLoading);
    h.off(events.FRAG_LOADED, onLoaded);
    h.off(events.FRAG_BUFFERED, onBuffered);
  };
}

// Finds the ad breaks of a live channel whose playlist says nothing: CNN's feeds stitch the ads in upstream (no CUE-OUT, no DATERANGE, no
// SCTE-35 PID, no discontinuity, continuous PTS/SPS: measured, docs/ads-timing-audit.md section 6), so the only trace of a break is the
// PICTURE: CNN's playout drops its own lower-third graphics while a break runs. This module reads that trace, conservatively.
//
//   * one low-resolution picture (320x180) every 0.5 s of each new segment, decoded once per segment on the relay (not per viewer) and only
//     while a player that asked for ads (`?ads=1`) polls the playlist: nobody watching = no ffmpeg;
//   * per picture: whether the break look is there (E), the programme look is there (P), or neither (unknown). The looks are PER FEED
//     (`PROFILES`), learnt from recordings of the real feeds (docs/ads-break-detection.md has the numbers);
//   * a break is declared only after `confirmSec` of unbroken break look AND a second, independent layout test over the same run
//     (motion/sidebar statistics, not the graphics), and it ends the moment the programme look is back for 1.5 s;
//   * anything unexpected (undecodable segment, a gap in the playlist, a break longer than MAX_BREAK_SEC) releases: no tag is a missed
//     break, a wrong tag is a cover over real news.
// The result is the same `#EXT-X-EVSIU-AD[:OFFSET=,END=]` tag Pluto-style stitched ads and SCTE-35 breaks already produce (adtrack.ts), so
// the web and native players cover the break at its real start and stop without knowing where the tag came from.
import { spawn } from 'node:child_process';
import { HAS_MARKERS, playlistSegments, tagSegments } from '../live/livehls';

export const FRAME_W = 320;
export const FRAME_H = 180;
export const SAMPLE_SEC = 0.5; // ffmpeg `fps=2`
export const FRAME_BYTES = FRAME_W * FRAME_H * 3;
const TW = 32; // thumbnail grid (10x10 blocks of the 320x180 picture)
const TH = 18;

/** what is measured on one picture */
export interface Feat {
  /** share of "LIVE tag" red in the lower-right (CNN USN feed: the tag is off during a break) */
  live: number;
  /** share of white in the logo plate (lower right) and of red inside it */
  plate: number;
  plateRed: number;
  /** share of white across the lower-third bar */
  ltWhite: number;
  /** share of dark pixels in the ticker band along the bottom edge */
  tick: number;
  /** mean absolute change since the previous picture in the left sidebar column / in the centre of the picture */
  left: number;
  centre: number;
}

const frac = (n: number, d: number): number => (d > 0 ? n / d : 0);

/** the 32x18 grey thumbnail (block means, truncated) used for the motion measures */
export function thumbnail(rgb: Uint8Array): Uint8Array {
  const out = new Uint8Array(TW * TH);
  for (let by = 0; by < TH; by++) {
    for (let bx = 0; bx < TW; bx++) {
      let sum = 0;
      for (let y = by * 10; y < by * 10 + 10; y++) {
        let o = (y * FRAME_W + bx * 10) * 3;
        for (let x = 0; x < 10; x++, o += 3) sum += ((rgb[o]! + rgb[o + 1]! + rgb[o + 2]!) / 3) | 0;
      }
      out[by * TW + bx] = Math.floor(sum / 100);
    }
  }
  return out;
}

const meanAbsDiff = (a: Uint8Array, b: Uint8Array, r0: number, r1: number, c0: number, c1: number): number => {
  let s = 0;
  for (let r = r0; r < r1; r++) for (let c = c0; c < c1; c++) s += Math.abs(a[r * TW + c]! - b[r * TW + c]!);
  return s / ((r1 - r0) * (c1 - c0));
};

/** measures one 320x180 rgb24 picture; `prev` is the previous picture's thumbnail (none = no motion yet) */
export function frameFeatures(rgb: Uint8Array, prev?: Uint8Array): { feat: Feat; thumb: Uint8Array } {
  const thumb = thumbnail(rgb);
  const region = (y0: number, y1: number, x0: number, x1: number, test: (r: number, g: number, b: number) => boolean): number => {
    let n = 0;
    const ya = Math.trunc(y0 * FRAME_H);
    const yb = Math.trunc(y1 * FRAME_H);
    const xa = Math.trunc(x0 * FRAME_W);
    const xb = Math.trunc(x1 * FRAME_W);
    for (let y = ya; y < yb; y++) {
      let o = (y * FRAME_W + xa) * 3;
      for (let x = xa; x < xb; x++, o += 3) if (test(rgb[o]!, rgb[o + 1]!, rgb[o + 2]!)) n++;
    }
    return frac(n, (yb - ya) * (xb - xa));
  };
  const white = (r: number, g: number, b: number): boolean => (((r + g + b) / 3) | 0) > 225 && Math.abs(r - g) < 25 && Math.abs(g - b) < 25;
  const red = (r: number, g: number, b: number): boolean => r > 150 && g < 70 && b < 70;
  const liveRed = (r: number, g: number, b: number): boolean => r > 130 && g < 90 && b < 90 && r > g + 60;
  const dark = (r: number, g: number, b: number): boolean => (((r + g + b) / 3) | 0) < 60;
  const feat: Feat = {
    live: region(0.7, 0.8, 0.83, 0.97, liveRed),
    plate: region(0.8, 0.9, 0.85, 0.96, white),
    plateRed: region(0.8, 0.9, 0.85, 0.96, red),
    ltWhite: region(0.8, 0.9, 0.03, 0.97, white),
    tick: region(0.945, 0.99, 0.03, 0.97, dark),
    left: prev ? meanAbsDiff(thumb, prev, 1, 12, 0, 4) : 0,
    centre: prev ? meanAbsDiff(thumb, prev, 1, 12, 10, 30) : 0,
  };
  return { feat, thumb };
}

/** what one picture says: break look, programme look, or nothing certain */
export type Look = 'E' | 'P' | 'U';

export interface Profile {
  id: string;
  /** tested against the media playlist URL and its first segment URL */
  match: RegExp;
  /** unbroken seconds of break look before a break is declared */
  confirmSec: number;
  look(f: Feat): Look;
  /** the second, independent test: over the pictures of the run so far (statistics of motion, not of the graphics) */
  layout(run: readonly Feat[]): boolean;
}

const median = (xs: number[]): number => {
  if (!xs.length) return 0;
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m]! : (s[m - 1]! + s[m]!) / 2;
};

export const PROFILES: Record<string, Profile> = {
  /**
   * CNN on p13.usnlive.com (3 s segments): during a break the ad plays in a window with a static "CNN Election Day" style side column and
   * the lower third loses its red LIVE tag. Measured on 4 breaks / 67 min: LIVE red >= 0.31 on every programme picture, <= 0.12 on 95 % of break
   * pictures (the rest are red ads: they count as unknown, never as programme).
   */
  usn: {
    id: 'usn',
    match: /usnlive\.com\/.*cnn/i,
    confirmSec: 9,
    look: (f) => (f.live < 0.15 ? 'E' : f.live >= 0.3 ? 'P' : 'U'),
    layout: (run) => median(run.map((f) => f.left)) < 3 && median(run.map((f) => f.centre)) > 5,
  },
  /**
   * CNN FAST on CloudFront (6 s segments, 1080p ladder): during a break the lower-third graphics are gone (an ad with only the ticker strip,
   * or the "30 seconds of calm" filler with a black band under the picture); the programme look is the white bar plus the logo plate with its red logo.
   */
  fast: {
    id: 'fast',
    match: /cc-bocx3i7bjz0dg|CNNFAST/i,
    confirmSec: 12,
    look: (f) => {
      if (((f.plate < 0.1 && f.ltWhite < 0.2) || (f.tick > 0.97 && f.ltWhite < 0.3)) && f.centre > 2) return 'E';
      if (f.plate >= 0.25 && f.plateRed >= 0.1 && f.ltWhite >= 0.25 && f.tick < 0.9) return 'P';
      return 'U';
    },
    layout: (run) => median(run.map((f) => f.centre)) > 5,
  },
};

export const MAX_BREAK_SEC = 420;
const RELEASE_PICTURES = 3; // programme look for this many pictures in a row (1.5 s) ends the break
const GAP_SEC = 4; // unknown pictures tolerated inside a candidate run

export interface Span { start: number; end?: number }

/** why a declared span ended: the programme look came back / the 420 s cut / the stream stopped being continuous / the channel went unwatched or the feed was switched off */
export type EndReason = 'programme' | 'cut' | 'dropped' | 'abandoned' | 'disabled';
/** what the audit trail (breaklog.ts) is told by the machine; `scores` are the picture measures that triggered it */
export type BreakEvent =
  | { kind: 'declared'; t: number; start: number; pictures: number; scores: Partial<Feat> }
  | { kind: 'ended'; t: number; start: number; end: number; reason: EndReason; scores: Partial<Feat> };

const SCORE_KEYS: (keyof Feat)[] = ['live', 'plate', 'plateRed', 'ltWhite', 'tick', 'left', 'centre'];
const round3 = (n: number): number => Math.round(n * 1000) / 1000;
/** median of every measure over the run (what the second test looked at) */
export function medianScores(feats: readonly Feat[]): Partial<Feat> {
  const out: Partial<Feat> = {};
  if (!feats.length) return out;
  for (const k of SCORE_KEYS) out[k] = round3(median(feats.map((f) => f[k])));
  return out;
}
const pictureScores = (f: Feat | undefined): Partial<Feat> => {
  const out: Partial<Feat> = {};
  if (f) for (const k of SCORE_KEYS) out[k] = round3(f[k]);
  return out;
};

/** the pure state machine: feed it the pictures in order, read the breaks */
export class BreakMachine {
  readonly spans: Span[] = [];
  private open = false;
  private run: { t0: number; lastE: number; feats: Feat[] } | null = null;
  private pRun = 0;
  private pStart = 0;
  private lockout = false;
  private last = 0;
  private lastFeat?: Feat;
  /** optional listener (the audit trail): called synchronously from push() / reset() */
  onEvent?: (e: BreakEvent) => void;
  constructor(private p: Profile) {}

  push(t: number, f: Feat): void {
    this.last = t;
    this.lastFeat = f;
    const look = this.p.look(f);
    if (!this.open) {
      if (look === 'P') { this.run = null; this.lockout = false; return; }
      if (this.lockout) return;
      if (look === 'E') {
        if (!this.run) { this.run = { t0: t, lastE: t, feats: [] }; return; }
        this.run.lastE = t;
        this.run.feats.push(f);
        if (t - this.run.t0 >= this.p.confirmSec && this.p.layout(this.run.feats)) {
          this.open = true;
          this.pRun = 0;
          this.spans.push({ start: this.run.t0 });
          this.onEvent?.({ kind: 'declared', t, start: this.run.t0, pictures: this.run.feats.length, scores: medianScores(this.run.feats) });
        }
      } else if (this.run) {
        if (t - this.run.lastE > GAP_SEC) this.run = null;
        else this.run.feats.push(f);
      }
      return;
    }
    const sp = this.spans[this.spans.length - 1]!;
    if (look === 'P') { if (this.pRun === 0) this.pStart = t; this.pRun++; } else this.pRun = 0;
    if (this.pRun >= RELEASE_PICTURES) this.close(sp, this.pStart, false);
    else if (t - sp.start > MAX_BREAK_SEC) this.close(sp, t, true);
    while (this.spans.length > 24) this.spans.shift();
  }

  private close(sp: Span, at: number, forced: boolean): void {
    sp.end = at;
    this.open = false;
    this.run = null;
    this.pRun = 0;
    this.lockout = forced; // a break that never ends is not trusted: wait for the programme look before another one can start
    this.onEvent?.({ kind: 'ended', t: this.last, start: sp.start, end: at, reason: forced ? 'cut' : 'programme', scores: pictureScores(this.lastFeat) });
  }

  /** the stream is not continuous any more (a gap, an undecodable segment): a running break ends where it was last seen, nothing is carried */
  reset(reason: EndReason = 'dropped'): void {
    const sp = this.spans[this.spans.length - 1];
    const was = this.open && !!sp;
    if (was) sp!.end = this.last + SAMPLE_SEC;
    this.open = false;
    this.run = null;
    this.pRun = 0;
    if (was) this.onEvent?.({ kind: 'ended', t: this.last, start: sp!.start, end: sp!.end!, reason, scores: pictureScores(this.lastFeat) });
  }

  get isOpen(): boolean { return this.open; }
}

/** decodes one MPEG-TS segment into 320x180 rgb24 pictures, one every SAMPLE_SEC (null = could not) */
export type Decoder = (seg: Uint8Array) => Promise<Uint8Array[] | null>;

export function ffmpegDecoder(bin = process.env.FFMPEG || 'ffmpeg', timeoutMs = 20_000): Decoder {
  return (seg) =>
    new Promise((resolve) => {
      const p = spawn(bin, ['-hide_banner', '-loglevel', 'error', '-threads', '1', '-i', 'pipe:0', '-vf', `fps=${1 / SAMPLE_SEC},scale=${FRAME_W}:${FRAME_H}`, '-an', '-sn', '-f', 'rawvideo', '-pix_fmt', 'rgb24', 'pipe:1'], { stdio: ['pipe', 'pipe', 'ignore'] });
      const chunks: Buffer[] = [];
      let done = false;
      const end = (v: Uint8Array[] | null) => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        p.kill('SIGKILL');
        resolve(v);
      };
      const timer = setTimeout(() => end(null), timeoutMs);
      p.on('error', () => end(null));
      p.stdin!.on('error', () => undefined);
      p.stdout!.on('data', (c: Buffer) => chunks.push(c));
      p.on('close', (code) => {
        if (code !== 0) return end(null);
        const all = Buffer.concat(chunks);
        const n = Math.floor(all.length / FRAME_BYTES);
        if (!n) return end(null);
        end(Array.from({ length: n }, (_, i) => new Uint8Array(all.buffer, all.byteOffset + i * FRAME_BYTES, FRAME_BYTES)));
      });
      p.stdin!.end(Buffer.from(seg.buffer, seg.byteOffset, seg.byteLength));
    });
}

/** `BREAK_DETECT`: `off`, or a comma list of profile ids (default: the CNN feeds) */
export function enabledProfiles(env: NodeJS.ProcessEnv = process.env): Profile[] {
  const v = (env.BREAK_DETECT ?? 'usn,fast').trim().toLowerCase();
  if (!v || v === 'off' || v === '0' || v === 'false') return [];
  return v.split(',').map((s) => PROFILES[s.trim()]).filter((p): p is Profile => !!p);
}

/** a 320x180 rgb24 picture the audit trail may keep (always a private copy) */
export type Shot = Uint8Array;

/** where the audit trail (server/src/ads/breaklog.ts) plugs in; absent = no logging, no copies, no cost */
export interface SpanSink {
  /** false = this feed's detector is switched off (persisted by the sink: the auto-safety or the admin) */
  feedEnabled(feed: string): boolean;
  declared(e: { feed: string; key: string; start: number; declaredT: number; startSeg?: string; declaredSeg?: string; pictures: number; scores: Partial<Feat>; start_shot?: Shot; mid_shot?: Shot }): string;
  midShot(id: string, shot: Shot): void;
  ended(id: string, e: { end: number; endT: number; endSeg?: string; reason: EndReason; scores: Partial<Feat>; end_shot?: Shot }): void;
}

/**
 * Keeps the few pictures the audit trail wants (the first picture of the candidate run = the span's start, one from the middle, the first
 * programme picture = the span's end) and nothing else: at most four copies of 173 KB per channel, and only while a sink is attached.
 */
class SpanRecorder {
  private cand?: { t: number; rgb: Shot };
  private lastE = -1e9;
  private firstP?: { t: number; rgb: Shot };
  private prevLook: Look = 'U';
  private cur?: { t: number; rgb: Uint8Array };
  private prev?: { t: number; rgb: Uint8Array };
  private mid?: { age: number };
  private openId: string | null = null;
  private startT = 0;
  segOf: (t: number) => string | undefined = () => undefined;
  constructor(private feed: string, private key: string, private sink: SpanSink) {}

  /** call before machine.push for every picture */
  before(t: number, rgb: Uint8Array, look: Look): void {
    this.prev = this.cur;
    this.cur = { t, rgb };
    if (this.openId) {
      if (look === 'P' && this.prevLook !== 'P') this.firstP = { t, rgb: rgb.slice() };
      else if (look !== 'P') this.firstP = undefined;
    } else if (look === 'P') this.cand = undefined;
    else if (look === 'E') {
      if (!this.cand || t - this.lastE > GAP_SEC) this.cand = { t, rgb: rgb.slice() };
      this.lastE = t;
    } else if (this.cand && t - this.lastE > GAP_SEC) this.cand = undefined;
    this.prevLook = look;
  }

  /** call after machine.push: refreshes the middle picture at 1.5x the age of the last one, so it ends up around the middle of the span */
  after(): void {
    if (!this.openId || !this.cur) return;
    const age = this.cur.t - this.startT;
    if (this.mid && age >= this.mid.age * 1.5) {
      this.mid.age = age;
      this.sink.midShot(this.openId, this.cur.rgb.slice());
    }
  }

  onEvent(e: BreakEvent): void {
    if (e.kind === 'declared') {
      const frame = this.cur?.rgb;
      this.startT = e.start;
      this.openId = this.sink.declared({
        feed: this.feed, key: this.key, start: e.start, declaredT: e.t, startSeg: this.segOf(e.start), declaredSeg: this.segOf(e.t), pictures: e.pictures, scores: e.scores,
        start_shot: this.cand?.rgb, mid_shot: frame?.slice(),
      });
      this.mid = { age: e.t - e.start };
      this.cand = undefined;
      this.firstP = undefined;
      return;
    }
    if (!this.openId) return;
    const pic = e.reason === 'programme' ? this.firstP?.rgb : e.reason === 'cut' ? this.cur?.rgb.slice() : (this.cur ?? this.prev)?.rgb.slice();
    this.sink.ended(this.openId, { end: e.end, endT: e.t, endSeg: this.segOf(Math.max(0, e.end - 0.01)), reason: e.reason, scores: e.scores, end_shot: pic });
    this.openId = null;
    this.firstP = undefined;
    this.mid = undefined;
    this.cand = undefined;
  }
}

interface SegT { t0: number; dur: number }
interface KeyState {
  profile: Profile;
  machine: BreakMachine;
  rec?: SpanRecorder;
  segs: Map<string, SegT>;
  lastUrl?: string;
  nextT: number;
  prev?: Uint8Array;
  running: Promise<void> | null;
  used: number;
}

const MAX_BACKLOG = 12; // segments read on a cold start / after a gap
const KEY_TTL = 10 * 60_000;

export class BreakDetector {
  private keys = new Map<string, KeyState>();
  constructor(
    private getSeg: (url: string) => Promise<Uint8Array | null>,
    private decode: Decoder = ffmpegDecoder(),
    private profiles: Profile[] = enabledProfiles(),
    private now: () => number = Date.now,
    private sink?: SpanSink,
  ) {}

  profileFor(url: string, firstSeg?: string): Profile | undefined {
    return this.profiles.find((p) => p.match.test(url) || (firstSeg !== undefined && p.match.test(firstSeg)));
  }

  /**
   * `key` identifies the media playlist. Returns the playlist with the breaks seen so far tagged, at once: new segments are read in the
   * background (one decode at a time per channel) and show up in the tags of the next poll. Playlists with real markers pass untouched.
   */
  mark(key: string, text: string, base: string): string {
    if (!this.profiles.length || HAS_MARKERS.test(text)) return text;
    const segs = playlistSegments(text, base);
    if (segs.length < 2) return text;
    const profile = this.profileFor(base, segs[0]!.url);
    if (!profile) return text;
    if (this.sink && !this.sink.feedEnabled(profile.id)) {
      // switched off (auto-safety after false positives, or the admin): a running span ends here and nothing more is read or tagged
      const old = this.keys.get(key);
      if (old) { old.machine.reset('disabled'); this.keys.delete(key); }
      return text;
    }
    let st = this.keys.get(key);
    if (!st) {
      const machine = new BreakMachine(profile);
      st = { profile, machine, segs: new Map(), nextT: 0, running: null, used: this.now() };
      if (this.sink) {
        const rec = new SpanRecorder(profile.id, key, this.sink);
        const s0 = st;
        rec.segOf = (t) => {
          for (const [u, g] of s0.segs) if (t >= g.t0 - 1e-6 && t < g.t0 + g.dur - 1e-6) return u.replace(/[?#].*$/, '').split('/').pop();
          return undefined;
        };
        machine.onEvent = (e) => rec.onEvent(e);
        st.rec = rec;
      }
      this.keys.set(key, st);
    }
    st.used = this.now();
    this.evict();
    if (!st.running) {
      const s = st;
      s.running = this.pump(s, segs).catch(() => undefined).finally(() => { s.running = null; });
    }
    return this.tag(st, text, base, segs);
  }

  /** resolves when the channel's background read is idle (tests, shutdown) */
  async settle(key: string): Promise<void> {
    for (let i = 0; i < 50; i++) {
      const r = this.keys.get(key)?.running;
      if (!r) return;
      await r;
    }
  }

  private evict(): void {
    if (this.keys.size < 2) return;
    const cut = this.now() - KEY_TTL;
    for (const [k, v] of this.keys) if (v.used < cut && !v.running) { v.machine.reset('abandoned'); this.keys.delete(k); }
  }

  private async pump(st: KeyState, segs: readonly { url: string; dur: number }[]): Promise<void> {
    const at = st.lastUrl ? segs.findIndex((s) => s.url === st.lastUrl) : -1;
    let todo: { url: string; dur: number }[];
    if (st.lastUrl && at < 0) {
      // the playlist moved past everything we had read: the stream is not continuous for us, nothing is carried over
      st.machine.reset();
      st.segs.clear();
      st.nextT = 0;
      st.prev = undefined;
      todo = segs.slice(-MAX_BACKLOG);
    } else todo = segs.slice(at + 1);
    if (todo.length > MAX_BACKLOG) {
      st.machine.reset();
      st.segs.clear();
      st.nextT = 0;
      st.prev = undefined;
      todo = todo.slice(-MAX_BACKLOG);
    }
    for (const s of todo) {
      const bytes = await this.getSeg(s.url).catch(() => null);
      if (!bytes) return; // not there yet: tried again on the next poll
      const frames = await this.decode(bytes).catch(() => null);
      const t0 = st.nextT;
      st.segs.set(s.url, { t0, dur: s.dur });
      st.nextT = t0 + s.dur;
      st.lastUrl = s.url;
      if (!frames) { st.machine.reset(); st.prev = undefined; continue; }
      frames.forEach((rgb, j) => {
        const { feat, thumb } = frameFeatures(rgb, st.prev);
        st.prev = thumb;
        const t = t0 + j * SAMPLE_SEC;
        st.rec?.before(t, rgb, st.profile.look(feat));
        st.machine.push(t, feat);
        st.rec?.after();
      });
    }
    while (st.segs.size > 200) st.segs.delete(st.segs.keys().next().value as string);
  }

  private tag(st: KeyState, text: string, base: string, segs: readonly { url: string; dur: number }[]): string {
    const spans = st.machine.spans;
    if (!spans.length) return text;
    const horizon = st.nextT;
    const tags: (boolean | string)[] = segs.map((s) => {
      const g = st.segs.get(s.url);
      if (!g) return false;
      const a = g.t0;
      const b = g.t0 + g.dur;
      let any = false;
      let offset: number | undefined;
      let end: number | undefined;
      for (const sp of spans) {
        const e = sp.end ?? horizon;
        if (e <= a + 0.05 || sp.start >= b - 0.05) continue;
        any = true;
        if (sp.start > a + 0.05) offset = Math.min(sp.start - a, g.dur);
        if (sp.end !== undefined && sp.end < b - 0.05) end = Math.max(0, sp.end - a);
      }
      if (!any) return false;
      const attrs: string[] = [];
      if (offset !== undefined) attrs.push(`OFFSET=${offset.toFixed(3)}`);
      if (end !== undefined && end > 0.05) attrs.push(`END=${end.toFixed(3)}`);
      return attrs.join(',') || true;
    });
    return tags.some(Boolean) ? tagSegments(text, base, (_abs, idx) => tags[idx] ?? false) : text;
  }
}

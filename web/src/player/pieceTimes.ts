// The picture's pieces and the times the player believes they have.
//
// Jellyfin copies a film's picture in pieces cut at its key frames, and its playlist says when each piece starts. A jump starts a new
// ffmpeg run in the middle, and that run does not cut where the playlist says: "at least 3 s, counted from where I began" is not "counted
// from the film's start", so a few pieces come out shorter or longer than listed and every number after them stands for another moment.
// hls.js believes the pieces and moves its whole list along. The next jump starts another run, whose numbers fit the playlist again but
// not hls.js's moved list. 24 Dec 2026, live (Night at the Museum, 4K): piece 663 began at 1990.5 s where hls.js expected 1978.5. It then
// takes the film's CLOCK for changed and moves the sound as well: the picture came 12 s away from the spot asked for, and the sound that
// was loaded lay beside it, a frozen picture for 20 to 60 s.
//
// Every piece carries its true time, so nothing has to be guessed:
//  - a jump out of the loaded part starts again from the playlist's own times (they fit the run that this jump starts);
//  - a piece that arrives is put at the time written in it (a piece an earlier run left behind can still differ), before hls.js compares.
import type Hls from 'hls.js';

import { PieceSplitter } from './earlyPicture';

/** a fragment of hls.js, as far as it is touched here */
export interface PieceFrag {
  type?: string;
  sn: number | 'initSegment';
  start: number;
  duration: number;
  initSegment?: { data?: Uint8Array | null } | null;
  setStart(v: number): void;
  setDuration(v: number): void;
}
/** what hls.js learned about a piece it had loaded: mixed with a new read of the same number it would give a time in between */
const LEARNED = ['startPTS', 'endPTS', 'startDTS', 'endDTS', 'maxStartPTS', 'minEndPTS', 'deltaPTS'] as const;
const forget = (f: PieceFrag) => {
  for (const k of LEARNED) (f as unknown as Record<string, unknown>)[k] = undefined;
};
/** smaller differences are hls.js's own to settle (a B-frame's delay) */
const OFF_SEC = 0.5;

const u32 = (b: Uint8Array, p: number) => ((b[p]! << 24) | (b[p + 1]! << 16) | (b[p + 2]! << 8) | b[p + 3]!) >>> 0;
/** walks the boxes named in `path` and gives the last one's content [from, to), the first match of each */
function box(b: Uint8Array, path: string[], from = 0, to = b.length, ok: (from: number, to: number) => boolean = () => true): [number, number] | null {
  for (let p = from; p + 8 <= to; ) {
    const size = u32(b, p);
    if (size < 8) return null;
    const end = Math.min(to, p + size);
    if (String.fromCharCode(b[p + 4]!, b[p + 5]!, b[p + 6]!, b[p + 7]!) === path[0]) {
      const hit = path.length > 1 ? box(b, path.slice(1), p + 8, end, ok) : ok(p + 8, end) ? ([p + 8, end] as [number, number]) : null;
      if (hit) return hit;
    }
    p += size;
  }
  return null;
}
/** the picture track of an init segment: its id and its ticks per second */
export function pictureTrack(init: Uint8Array): { id: number; scale: number } | null {
  const trak = box(init, ['moov', 'trak'], 0, init.length, (a, z) => {
    const h = box(init, ['mdia', 'hdlr'], a, z);
    return !!h && String.fromCharCode(init[h[0] + 8]!, init[h[0] + 9]!, init[h[0] + 10]!, init[h[0] + 11]!) === 'vide';
  });
  if (!trak) return null;
  const tkhd = box(init, ['tkhd'], ...trak);
  const mdhd = box(init, ['mdia', 'mdhd'], ...trak);
  if (!tkhd || !mdhd) return null;
  const scale = u32(init, mdhd[0] + (init[mdhd[0]] === 1 ? 20 : 12));
  return scale ? { id: u32(init, tkhd[0] + (init[tkhd[0]] === 1 ? 20 : 12)), scale } : null;
}
/** when a piece's picture starts, on the file's own clock (s) */
export function pieceStart(piece: Uint8Array, track: { id: number; scale: number }): number | null {
  const traf = box(piece, ['moof', 'traf'], 0, piece.length, (a, z) => {
    const h = box(piece, ['tfhd'], a, z);
    return !!h && u32(piece, h[0] + 4) === track.id;
  });
  const t = traf && box(piece, ['tfdt'], ...traf);
  if (!t) return null;
  return (piece[t[0]] === 1 ? u32(piece, t[0] + 4) * 4294967296 + u32(piece, t[0] + 8) : u32(piece, t[0] + 4)) / track.scale;
}

/** put `f` at the time written in it. true = it was somewhere else */
export function placePiece(f: PieceFrag, data: Uint8Array, clock: number): boolean {
  const init = f.initSegment?.data;
  const track = init ? pictureTrack(init) : null;
  const own = track ? pieceStart(data, track) : null;
  if (own === null || Math.abs(own - clock - f.start) <= OFF_SEC) return false;
  forget(f);
  f.setStart(own - clock);
  return true;
}

type OnSuccess = (r: { data?: unknown }, ...rest: unknown[]) => void;
type OnProgress = (stats: unknown, ctx: unknown, data: ArrayBuffer, net: unknown) => void;
interface Loader {
  stats: unknown;
  load(ctx: { frag?: PieceFrag }, cfg: { highWaterMark?: number }, cb: { onSuccess: OnSuccess; onProgress?: OnProgress }): void;
  abort(): void;
  destroy(): void;
}
type LoaderCtor = new (c: unknown) => Loader;
interface TimesHls {
  config?: { progressive?: boolean };
  on(ev: string, fn: (ev: string, d: Record<string, unknown>) => void): void;
  levels?: { details?: Details }[];
  bufferController?: { unblockAudio?: () => void };
  fragmentTracker?: { removeFragmentsInRange?: (start: number, end: number, type: string, gapsOnly: boolean, unbuffered: boolean) => void };
}
interface Details {
  live?: boolean;
  fragments: PieceFrag[];
}

/** with less than this loaded ahead a piece is passed on in parts (s) */
const NEAR_SEC = 10;
/** bytes that make a first look worth it: less than this and the head may not even be in */
const EARLY_BYTES = 64 * 1024;

/**
 * A film's pieces at their true times: `loader` goes into hls.js's settings (fLoader), `watch` starts once the instance exists.
 * With `Streamed` (hls.js's fetch loader) a picture piece asked for while the picture waits is passed on as it comes in (earlyPicture.ts).
 */
export function truePieceTimes(Base: LoaderCtor, Streamed?: LoaderCtor): { loader: LoaderCtor; watch: (h: TimesHls, events: typeof Hls.Events, v: HTMLVideoElement) => () => void } {
  /** the film's time 0 on the pieces' clock, as hls.js found it from the first piece */
  let clock: number | null = null;
  let waiting = () => false;
  class PieceLoader extends Base {
    private early: Loader | null = null;
    constructor(private settings: unknown) {
      super(settings);
    }
    override load(...[ctx, cfg, cb]: Parameters<Loader['load']>): void {
      const f = ctx.frag;
      if (f?.type !== 'main' || f.sn === 'initSegment') return super.load(ctx, cfg, cb);
      const place = (d: Uint8Array) => clock !== null && placePiece(f, d, clock);
      const { onProgress, onSuccess } = cb;
      if (onProgress && f.initSegment && Streamed && waiting()) {
        let cut: PieceSplitter | null = null;
        // the first piece of a film is asked for together with the film's head: until that is here the bytes wait
        let held: Uint8Array[] = [];
        const split = (d?: Uint8Array): Uint8Array[] => {
          if (d) held.push(d);
          const init = cut ? null : f.initSegment?.data;
          const track = init ? pictureTrack(init) : null;
          if (track) cut = new PieceSplitter(track.scale, track.id, place);
          if (!cut) return [];
          const out = held.flatMap((x) => cut!.push(x));
          held = [];
          return out;
        };
        const give = (stats: unknown, net: unknown, d: Uint8Array) => {
          if (d.length) onProgress(stats, ctx, (d.byteLength === d.buffer.byteLength ? d.buffer : d.slice().buffer) as ArrayBuffer, net);
        };
        const inner = (this.early = new Streamed(this.settings));
        inner.stats = this.stats; // hls.js took this one over before the load
        return inner.load(ctx, { ...cfg, highWaterMark: EARLY_BYTES }, {
          ...cb,
          onProgress: (stats, _c, data, net) => {
            for (const d of split(new Uint8Array(data))) give(stats, net, d);
          },
          onSuccess: (r, ...rest) => {
            const blocks = split();
            const last = cut?.end();
            if (last && !cut!.split) place(last);
            for (const d of [...blocks, ...(last ? [last] : held)]) give(this.stats, rest[2], d);
            onSuccess(r, ...rest);
          },
        });
      }
      super.load(ctx, cfg, {
        ...cb,
        // hls.js set to take pieces in parts gets the whole one here, just before onSuccess
        ...(onProgress ? { onProgress: (stats: unknown, c: unknown, data: ArrayBuffer, net: unknown) => (place(new Uint8Array(data)), onProgress(stats, c, data, net)) } : {}),
        onSuccess: (r, ...rest) => {
          if (!onProgress && r.data instanceof ArrayBuffer) place(new Uint8Array(r.data));
          onSuccess(r, ...rest);
        },
      });
    }
    override abort(): void {
      if (this.early) this.early.abort();
      else super.abort();
    }
    override destroy(): void {
      this.early?.destroy();
      super.destroy();
    }
  }
  const watch = (h: TimesHls, events: typeof Hls.Events, v: HTMLVideoElement) => {
    waiting = () => {
      if (v.seeking || v.readyState < 3) return true;
      // a picture that has just started, or barely keeps up: a whole piece may come too late
      const t = v.currentTime;
      for (let i = 0; i < v.buffered.length; i++) if (t >= v.buffered.start(i) && t < v.buffered.end(i)) return v.buffered.end(i) - t < NEAR_SEC;
      return true;
    };
    // on from the start: hls.js asks for the first piece before anyone else hears that the list is here
    if (Streamed && h.config) h.config.progressive = true;
    const listed = new WeakMap<Details, { start: number; duration: number }[]>();
    h.on(events.INIT_PTS_FOUND, (_e, d) => {
      if (d.id === 'main' && typeof d.initPTS === 'number' && typeof d.timescale === 'number') clock ??= d.initPTS / d.timescale;
    });
    h.on(events.LEVEL_LOADED, (_e, d) => {
      const x = d.details as Details;
      // pieces in parts: only for the fragmented MP4 this can split (hls.js reads the setting at every load)
      if (h.config) h.config.progressive = !!Streamed && !x.live && !!x.fragments[0]?.initSegment;
      if (!x.live && !listed.has(x)) listed.set(x, x.fragments.map((f) => ({ start: f.start, duration: f.duration })));
    });
    const onSeeking = (e: Event) => {
      if (e.target !== v) return;
      const t = v.currentTime;
      for (let i = 0; i < v.buffered.length; i++) if (t >= v.buffered.start(i) - 0.1 && t < v.buffered.end(i)) return;
      // hls.js holds a sound piece back until the picture beside it is in. That picture is not coming any more, and until the piece was let
      // go no sound was asked for at the new spot (up to 1.3 s on a 20 Mbit line)
      h.bufferController?.unblockAudio?.();
      for (const l of h.levels ?? []) {
        const x = l.details;
        const was = x && listed.get(x);
        if (!x || !was || was.length !== x.fragments.length || x.fragments.every((f, i) => Math.abs(f.start - was[i]!.start) < OFF_SEC)) continue;
        x.fragments.forEach((f, i) => {
          forget(f);
          f.setStart(was[i]!.start);
          f.setDuration(was[i]!.duration);
        });
        // the numbers stand for other moments now: "piece 325 is loaded" no longer holds. The buffer itself knows what it has
        h.fragmentTracker?.removeFragmentsInRange?.(0, Infinity, 'main', false, true);
      }
    };
    // before hls.js picks its next piece in its own 'seeking' handler on the element
    const doc = v.ownerDocument;
    doc.addEventListener('seeking', onSeeking, { capture: true });
    return () => doc.removeEventListener('seeking', onSeeking, { capture: true });
  };
  return { loader: PieceLoader, watch };
}

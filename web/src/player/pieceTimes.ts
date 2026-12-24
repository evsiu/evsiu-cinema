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

type LoaderCtor = new (c: unknown) => { load(ctx: { frag?: PieceFrag }, cfg: unknown, cb: { onSuccess: (r: { data?: unknown }, ...rest: unknown[]) => void }): void };
interface TimesHls {
  on(ev: string, fn: (ev: string, d: Record<string, unknown>) => void): void;
  levels?: { details?: Details }[];
  fragmentTracker?: { removeFragmentsInRange?: (start: number, end: number, type: string, gapsOnly: boolean, unbuffered: boolean) => void };
}
interface Details {
  live?: boolean;
  fragments: PieceFrag[];
}

/** a film's pieces at their true times: `loader` goes into hls.js's settings (fLoader), `watch` starts once the instance exists */
export function truePieceTimes(Base: LoaderCtor): { loader: LoaderCtor; watch: (h: TimesHls, events: typeof Hls.Events, v: HTMLVideoElement) => () => void } {
  /** the film's time 0 on the pieces' clock, as hls.js found it from the first piece */
  let clock: number | null = null;
  class PieceLoader extends Base {
    override load(ctx: { frag?: PieceFrag }, cfg: unknown, cb: { onSuccess: (r: { data?: unknown }, ...rest: unknown[]) => void }): void {
      const f = ctx.frag;
      if (f?.type !== 'main' || f.sn === 'initSegment') return super.load(ctx, cfg, cb);
      super.load(ctx, cfg, {
        ...cb,
        onSuccess: (r, ...rest) => {
          if (clock !== null && r.data instanceof ArrayBuffer) placePiece(f, new Uint8Array(r.data), clock);
          cb.onSuccess(r, ...rest);
        },
      });
    }
  }
  const watch = (h: TimesHls, events: typeof Hls.Events, v: HTMLVideoElement) => {
    const listed = new WeakMap<Details, { start: number; duration: number }[]>();
    h.on(events.INIT_PTS_FOUND, (_e, d) => {
      if (d.id === 'main' && typeof d.initPTS === 'number' && typeof d.timescale === 'number') clock ??= d.initPTS / d.timescale;
    });
    h.on(events.LEVEL_LOADED, (_e, d) => {
      const x = d.details as Details;
      if (!x.live && !listed.has(x)) listed.set(x, x.fragments.map((f) => ({ start: f.start, duration: f.duration })));
    });
    const onSeeking = (e: Event) => {
      if (e.target !== v) return;
      const t = v.currentTime;
      for (let i = 0; i < v.buffered.length; i++) if (t >= v.buffered.start(i) - 0.1 && t < v.buffered.end(i)) return;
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

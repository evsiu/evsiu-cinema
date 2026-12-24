import { describe, expect, it, vi } from 'vitest';
import type Hls from 'hls.js';
import { PieceSplitter, readHead } from '../../web/src/player/earlyPicture';
import { truePieceTimes, type PieceFrag } from '../../web/src/player/pieceTimes';

// A piece is passed on in half-second blocks while it comes in (24 Dec 2026: 7 MB pieces over a phone's connection). No byte of a frame may
// change, and anything laid out differently must come through whole. Real files, frame by frame: see the pull request.
const n32 = (...v: number[]) => v.flatMap((x) => [(x >>> 24) & 255, (x >>> 16) & 255, (x >>> 8) & 255, x & 255]);
const box = (t: string, ...b: number[][]) => [...n32(b.flat().length + 8), ...[...t].map((c) => c.charCodeAt(0)), ...b.flat()];
const SCALE = 1000;
interface Opt { start?: number; track?: number; second?: boolean; extra?: number[]; shift?: number }
/** `sizes`: one frame each, 100 ms long; the frame's bytes say which one it is */
function piece(sizes: number[], o: Opt = {}): number[] {
  const rows = sizes.flatMap((s, i) => n32(100, s, i ? 0x1010000 : 0x2000000, i * 3));
  const traf = (off: number) => box('traf', box('tfhd', n32(0x020000, o.track ?? 1)), box('tfdt', [1, 0, 0, 0], n32(0, o.start ?? 5000)), box('trun', [1, 0, 0x0f, 1], n32(sizes.length, off), rows), o.extra ?? []);
  const make = (off: number) => box('moof', box('mfhd', n32(0, 7)), traf(off), o.second ? traf(off) : []);
  const moof = make(make(0).length + 8 + (o.shift ?? 0));
  return [...box('styp', n32(1)), ...moof, ...box('mdat', sizes.flatMap((s, i) => Array<number>(s).fill(i + 1)))];
}
const feed = (s: PieceSplitter, bytes: number[], step: number) => {
  const o: Uint8Array[] = [];
  for (let i = 0; i < bytes.length; i += step) o.push(...s.push(new Uint8Array(bytes.slice(i, i + step))));
  return o;
};
const top = (b: Uint8Array) => ((b[0]! << 24) | (b[1]! << 16) | (b[2]! << 8) | b[3]!) >>> 0;
/** a block's frames and picture bytes */
const read = (b: Uint8Array) => ({ h: readHead(b, 0, top(b))!, data: [...b.slice(top(b) + 8)] });

describe('a piece in half-second blocks', () => {
  const sizes = Array.from({ length: 23 }, (_, i) => 5 + ((i * 7) % 11));
  it.each([1, 13, 100, 100_000])('gives every frame out once, in order, at its own time (%i bytes at a time)', (step) => {
    const s = new PieceSplitter(SCALE, 1);
    const got = feed(s, piece(sizes), step).map(read);
    expect(got.map((x) => x.h.frames.length)).toEqual([5, 5, 5, 5, 3]);
    expect(got.map((x) => x.h.start)).toEqual([5000, 5500, 6000, 6500, 7000]);
    expect(got.map((x) => x.h.seq)).toEqual([7, 8, 9, 10, 11]);
    expect(got.flatMap((x) => x.h.frames)).toEqual(sizes.map((size, i) => ({ size, dur: 100, flags: i ? 0x1010000 : 0x2000000, cto: i * 3 })));
    expect(got.flatMap((x) => x.data)).toEqual(sizes.flatMap((n, i) => Array<number>(n).fill(i + 1)));
    expect(s.end()).toHaveLength(0);
  });
  it('gives the first block out before the rest is in', () => {
    const s = new PieceSplitter(SCALE, 1);
    const all = piece([10, 10, 10, 10, 10, 9000]);
    expect(s.push(new Uint8Array(all.slice(0, all.length - 9000)))).toHaveLength(1);
  });
  it('goes through several heads in one piece, and tells of the first one only', () => {
    const heads = vi.fn();
    const s = new PieceSplitter(SCALE, 1, heads);
    const got = feed(s, [...piece([4, 4]), ...piece([6, 6, 6], { start: 5200 })], 9).map(read);
    expect(got.map((x) => [x.h.start, x.h.frames.length])).toEqual([[5000, 2], [5200, 3]]);
    expect(heads).toHaveBeenCalledOnce();
  });
  it.each<[string, number[]]>([
    ['sound in the same piece', piece([4, 4], { second: true })],
    ['another track', piece([4, 4], { track: 2 })],
    ['an encrypted piece', piece([4, 4], { extra: box('senc', n32(0, 0)) })],
    ['frames that do not start right behind the head', piece([4, 4], { shift: 4 })],
    ['something that is no MP4', Array.from({ length: 400 }, (_, i) => (i % 188 ? i & 255 : 0x47))],
  ])('leaves %s whole', (_n, bytes) => {
    for (const step of [7, 100_000]) {
      const s = new PieceSplitter(SCALE, 1);
      expect(feed(s, bytes, step)).toEqual([]);
      expect([...s.end()]).toEqual(bytes);
      expect(s.split).toBe(false);
    }
  });
});

describe('the loader', () => {
  const init = new Uint8Array(box('moov', box('trak', box('tkhd', n32(0, 0, 0, 1)), box('mdia', box('mdhd', n32(0, 0, 0, SCALE)), box('hdlr', n32(0, 0), [...'vide'].map((c) => c.charCodeAt(0)))))));
  const mk = (readyState: number, ahead = 30) => {
    const used: string[] = [];
    const loader = (kind: string, step: number) =>
      class {
        stats = { kind };
        load(_c: unknown, _o: unknown, cb: { onProgress?: (...a: unknown[]) => void; onSuccess: (...a: unknown[]) => void }) {
          used.push(kind);
          const b = new Uint8Array(piece(Array<number>(20).fill(50)));
          for (let i = 0; i < b.length; i += step) cb.onProgress?.(this.stats, _c, b.slice(i, i + step).buffer, 'net');
          cb.onSuccess({ data: kind === 'whole' ? b.buffer : new ArrayBuffer(0) }, this.stats, _c, 'net');
        }
        abort() { used.push(`abort ${kind}`); }
        destroy() { used.push(`destroy ${kind}`); }
      };
    const x = truePieceTimes(loader('whole', 1e9) as never, loader('parts', 60) as never);
    const fns = new Map<string, (e: string, d: Record<string, unknown>) => void>();
    const config = { progressive: false };
    const v = { ownerDocument: new EventTarget(), readyState, seeking: false, currentTime: 0, buffered: { length: 1, start: () => 0, end: () => ahead } };
    x.watch({ config, on: (e, f) => void fns.set(e, f), levels: [] }, { INIT_PTS_FOUND: 'pts', LEVEL_LOADED: 'level' } as unknown as typeof Hls.Events, v as unknown as HTMLVideoElement);
    const frag = (type = 'main') => ({ type, sn: 3, start: 1, duration: 3, initSegment: { data: init }, setStart(t: number) { this.start = t; }, setDuration() {} }) as PieceFrag;
    const load = (f: PieceFrag) => {
      const seen: { bytes: number; start: number }[] = [];
      const done = vi.fn();
      const l = new x.loader({});
      l.load({ frag: f }, {}, { onProgress: (_s, _c, d) => seen.push({ bytes: d.byteLength, start: f.start }), onSuccess: done });
      expect(done).toHaveBeenCalledOnce();
      return { l, seen };
    };
    return { used, config, fns, frag, load, x };
  };
  it('passes parts on while the picture waits, at the piece\'s true time from the first one', () => {
    const m = mk(1);
    m.fns.get('pts')!('pts', { id: 'main', initPTS: 0, timescale: 1 });
    const { l, seen } = m.load(m.frag());
    expect(m.used).toEqual(['parts']);
    expect(seen).toHaveLength(4);
    expect(seen.every((s) => s.start === 5)).toBe(true);
    l.abort();
    l.destroy();
    expect(m.used).toEqual(['parts', 'abort parts', 'destroy parts', 'destroy whole']);
  });
  it('the first piece of a film: parts as soon as the film\'s head is in, whole when it comes last', () => {
    for (const [after, blocks] of [[2, 4], [1e9, 1]] as const) {
      const m = mk(1);
      const f = m.frag();
      let asks = 0;
      Object.defineProperty(f, 'initSegment', { value: { get data() { return ++asks > after ? init : undefined; } } });
      const { seen } = m.load(f);
      expect(m.used).toEqual(['parts']);
      expect(seen.length >= blocks).toBe(true);
      if (blocks === 1) expect(seen.reduce((n, x) => n + x.bytes, 0)).toBe(piece(Array<number>(20).fill(50)).length);
      else expect(seen).toHaveLength(4);
    }
  });
  it('hands a piece over whole while the film plays, and the sound always', () => {
    for (const [ready, type] of [[4, 'main'], [1, 'audio']] as const) {
      const m = mk(ready);
      expect(m.load(m.frag(type)).seen).toHaveLength(1);
      expect(m.used).toEqual(['whole']);
    }
  });
  it('passes parts on while little is loaded ahead', () => {
    const m = mk(4, 4);
    m.load(m.frag());
    expect(m.used).toEqual(['parts']);
  });
  it('is switched on for fragmented MP4 only, never for live TV or TS pieces', () => {
    const on = (details: unknown) => {
      const m = mk(1);
      m.fns.get('level')!('level', { details });
      return m.config.progressive;
    };
    expect(on({ live: false, fragments: [{ start: 0, duration: 3, initSegment: {} }] })).toBe(true);
    expect(on({ live: true, fragments: [{ start: 0, duration: 3, initSegment: {} }] })).toBe(false);
    expect(on({ live: false, fragments: [{ start: 0, duration: 3, initSegment: null }] })).toBe(false);
  });
});

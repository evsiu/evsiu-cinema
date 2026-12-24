import { describe, expect, it, vi } from 'vitest';
import type Hls from 'hls.js';
import { pictureTrack, pieceStart, placePiece, truePieceTimes, type PieceFrag } from '../../web/src/player/pieceTimes';

// Pieces cut elsewhere than the playlist says (24 Dec 2026, live: piece 663 began at 1990.5 s, hls.js expected 1978.5 s, and the sound went
// with it). The whole player against such pieces, in a real browser: tests/av-sync/jump-race.ts
const n32 = (v: number) => [(v >>> 24) & 255, (v >>> 16) & 255, (v >>> 8) & 255, v & 255];
const box = (name: string, ...body: number[][]) => {
  const b = body.flat();
  return [...n32(b.length + 8), ...[...name].map((c) => c.charCodeAt(0)), ...b];
};
const trak = (id: number, kind: string, scale: number, v1 = false) =>
  box('trak', box('tkhd', [v1 ? 1 : 0, 0, 0, 7], ...Array.from({ length: v1 ? 4 : 2 }, () => n32(0)), n32(id)), box('mdia', box('mdhd', [v1 ? 1 : 0, 0, 0, 0], ...Array.from({ length: v1 ? 4 : 2 }, () => n32(0)), n32(scale)), box('hdlr', n32(0), n32(0), [...kind].map((c) => c.charCodeAt(0)))));
const init = (v1 = false) => new Uint8Array([...box('ftyp', n32(0)), ...box('moov', box('mvhd', n32(0)), trak(2, 'soun', 48_000), trak(1, 'vide', 16_000, v1))]);
const traf = (id: number, t: number, v1: boolean) => box('traf', box('tfhd', n32(0), n32(id)), box('tfdt', [v1 ? 1 : 0, 0, 0, 0], v1 ? n32(Math.floor(t / 2 ** 32)) : [], n32(t % 2 ** 32)));
const piece = (sec: number, v1 = true) => new Uint8Array([...box('styp', n32(0)), ...box('moof', box('mfhd', n32(0)), traf(2, 5, v1), traf(1, Math.round(sec * 16_000), v1)), ...box('mdat', n32(0))]);

class Frag implements PieceFrag {
  type = 'main';
  startPTS?: number;
  initSegment = { data: init() };
  constructor(public sn: number, public start: number, public duration: number) {}
  setStart(v: number) { this.start = v; }
  setDuration(v: number) { this.duration = v; }
}

describe('the time written in a piece', () => {
  it('reads the picture track, wherever it is in the file, in both box versions', () => {
    for (const v1 of [false, true]) {
      expect(pictureTrack(init(v1))).toEqual({ id: 1, scale: 16_000 });
      expect(pieceStart(piece(1990.45, v1), { id: 1, scale: 16_000 })).toBeCloseTo(1990.45, 3);
    }
    expect(pieceStart(piece(300_000), { id: 1, scale: 16_000 })).toBe(300_000); // past 32 bits
  });
  it('gives up on anything else (a TS piece, a cut one) instead of guessing', () => {
    expect(pictureTrack(new Uint8Array([0x47, 0x40, 0, 0x10, 0, 0, 0, 0, 0, 0]))).toBeNull();
    expect(pictureTrack(new Uint8Array())).toBeNull();
    expect(pieceStart(piece(3).slice(0, 30), { id: 1, scale: 16_000 })).toBeNull();
    expect(pieceStart(piece(3), { id: 9, scale: 16_000 })).toBeNull();
  });
  it('puts a piece where it belongs and leaves small differences to hls.js', () => {
    const f = Object.assign(new Frag(663, 1978.52, 3), { startPTS: 1978.52 });
    expect(placePiece(f, piece(1990.45), 0)).toBe(true);
    expect(f.start).toBeCloseTo(1990.45, 3);
    expect(f.startPTS).toBeUndefined();
    expect(placePiece(f, piece(1990.53), 0)).toBe(false);
    expect(f.start).toBeCloseTo(1990.45, 3);
    expect(placePiece(f, piece(2000.45), 10)).toBe(false); // a file whose clock starts at 10 s
  });
});

describe('around a jump', () => {
  const mk = () => {
    let answer = new Uint8Array();
    class Base {
      load(_c: unknown, _o: unknown, cb: { onSuccess: (r: { data?: unknown }) => void }) { cb.onSuccess({ data: answer.buffer }); }
    }
    const fns = new Map<string, (e: string, d: Record<string, unknown>) => void>();
    const x = truePieceTimes(Base as never);
    const drop = vi.fn();
    const unblockAudio = vi.fn();
    const frags = [0, 3, 6, 9].map((t, i) => new Frag(i, t, 3));
    const details = { live: false, fragments: frags };
    const doc = new EventTarget();
    const v = { ownerDocument: doc, currentTime: 0, buffered: { length: 1, start: () => 0, end: () => 5 } };
    const off = x.watch({ on: (e, f) => void fns.set(e, f), levels: [{ details }], bufferController: { unblockAudio }, fragmentTracker: { removeFragmentsInRange: drop } }, { INIT_PTS_FOUND: 'pts', LEVEL_LOADED: 'level' } as unknown as typeof Hls.Events, v as unknown as HTMLVideoElement);
    fns.get('level')!('level', { details });
    const seek = (t: number, target: unknown = v) => {
      v.currentTime = t;
      doc.dispatchEvent(Object.defineProperty(new Event('seeking'), 'target', { value: target }));
    };
    const load = (frag: Frag, data: Uint8Array<ArrayBuffer>) => {
      answer = data;
      const got = vi.fn();
      (new x.loader({}) as unknown as { load: (...a: unknown[]) => void }).load({ frag }, {}, { onSuccess: got });
      expect(got).toHaveBeenCalledOnce();
    };
    return { frags, drop, unblockAudio, seek, load, off, clock: (id: string, s: number) => fns.get('pts')!('pts', { id, initPTS: s * 1000, timescale: 1000 }) };
  };
  it('out of the loaded part: the playlist\'s own times count again, and no piece counts as loaded by its number', () => {
    const x = mk();
    x.frags.forEach((f) => f.setStart(f.start - 2));
    x.seek(4);
    expect(x.frags[3]!.start).toBe(7); // inside the loaded part nothing changes
    x.seek(9, {}); // another film's element
    expect(x.frags[3]!.start).toBe(7);
    x.seek(9);
    expect(x.frags.map((f) => f.start)).toEqual([0, 3, 6, 9]);
    expect(x.drop).toHaveBeenCalledWith(0, Infinity, 'main', false, true);
    x.seek(10); // the list is already right
    expect(x.drop).toHaveBeenCalledOnce();
    x.off();
    x.frags[3]!.setStart(1);
    x.seek(9);
    expect(x.frags[3]!.start).toBe(1);
  });
  it('a sound piece held back for the picture of the old spot is let go by a jump out of the loaded part, and only by that', () => {
    const x = mk();
    x.seek(4);
    x.seek(9, {});
    expect(x.unblockAudio).not.toHaveBeenCalled();
    x.seek(9);
    expect(x.unblockAudio).toHaveBeenCalledOnce();
    x.off();
    x.seek(12);
    expect(x.unblockAudio).toHaveBeenCalledOnce();
  });
  it('moves a piece only once the clock is known, and never the sound', () => {
    const x = mk();
    x.load(x.frags[1]!, piece(20));
    expect(x.frags[1]!.start).toBe(3);
    x.clock('audio', 9);
    x.clock('main', 1);
    x.clock('main', 14); // a later one is hls.js misled by a piece: the first counts
    x.load(x.frags[1]!, piece(20));
    expect(x.frags[1]!.start).toBe(19);
    const sound = Object.assign(new Frag(2, 6, 3), { type: 'audio' });
    x.load(sound, piece(20));
    expect(sound.start).toBe(6);
  });
});

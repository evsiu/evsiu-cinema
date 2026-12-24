// A picture piece handed to the player while it is still coming in.
//
// Jellyfin's pieces of a copied film are one block of 3 to 10 s of picture (2 to 75 MB), and a browser can show nothing of a block before all
// of it is there. On a phone's connection that is the whole wait of a start or a skip (24 Dec 2026, live, 20 Mbit/s: 7 MB pieces, 3 to 4.6 s).
// The block's head lists every frame's size and time, so the same bytes can be passed on as smaller blocks of about half a second each, as soon
// as they are in. Nothing is converted, no frame is touched; a piece laid out in any other way is passed on whole, as before.

const u32 = (b: Uint8Array, p: number) => ((b[p]! << 24) | (b[p + 1]! << 16) | (b[p + 2]! << 8) | b[p + 3]!) >>> 0;
const name = (b: Uint8Array, p: number) => String.fromCharCode(b[p + 4]!, b[p + 5]!, b[p + 6]!, b[p + 7]!);
const n32 = (...v: number[]) => v.flatMap((x) => [(x >>> 24) & 255, (x >>> 16) & 255, (x >>> 8) & 255, x & 255]);
const box = (type: string, ...body: number[][]): number[] => {
  const b = body.flat();
  return [...n32(b.length + 8), ...[...type].map((c) => c.charCodeAt(0)), ...b];
};
/** the boxes in [from, to): name, content start, end */
function boxes(b: Uint8Array, from: number, to: number): { t: string; p: number; end: number }[] | null {
  const o: { t: string; p: number; end: number }[] = [];
  for (let p = from; p < to; ) {
    const size = p + 8 <= to ? u32(b, p) : 0;
    if (size < 8 || p + size > to) return null;
    o.push({ t: name(b, p), p: p + 8, end: p + size });
    p += size;
  }
  return o;
}

interface Frame { size: number; dur: number; flags: number; cto: number }
interface Head { track: number; tfhd: number[]; start: number; frames: Frame[]; seq: number; signed: boolean }

/** what a piece's moof says about its frames; null = not the plain one-track layout this can split */
export function readHead(b: Uint8Array, from: number, to: number): Head | null {
  const top = boxes(b, from + 8, to);
  if (!top) return null;
  const trafs = top.filter((x) => x.t === 'traf');
  const mfhd = top.find((x) => x.t === 'mfhd');
  if (trafs.length !== 1 || !mfhd || top.length !== 2) return null;
  const inner = boxes(b, trafs[0]!.p, trafs[0]!.end);
  if (!inner || inner.some((x) => !['tfhd', 'tfdt', 'trun'].includes(x.t))) return null; // encryption and the like stay whole
  const tfhd = inner.find((x) => x.t === 'tfhd');
  const tfdt = inner.find((x) => x.t === 'tfdt');
  const truns = inner.filter((x) => x.t === 'trun');
  if (!tfhd || !tfdt || !truns.length) return null;
  const tf = u32(b, tfhd.p) & 0xffffff;
  const track = u32(b, tfhd.p + 4);
  let q = tfhd.p + 8;
  if (tf & 1) q += 8; // where the frames are, counted from the file's start: checked below through the first trun
  let sdi = 0;
  if (tf & 2) (sdi = u32(b, q)), (q += 4);
  let dDur = -1;
  if (tf & 8) (dDur = u32(b, q)), (q += 4);
  let dSize = -1;
  if (tf & 0x10) (dSize = u32(b, q)), (q += 4);
  let dFlags = -1;
  if (tf & 0x20) dFlags = u32(b, q);
  const start = b[tfdt.p] === 1 ? u32(b, tfdt.p + 4) * 4294967296 + u32(b, tfdt.p + 8) : u32(b, tfdt.p + 4);
  const frames: Frame[] = [];
  let signed = false;
  let bytes = 0;
  for (const r of truns) {
    const rf = u32(b, r.p) & 0xffffff;
    signed ||= b[r.p] === 1;
    const count = u32(b, r.p + 4);
    let p = r.p + 8;
    if (rf & 1) {
      // the frames must lie one after the other right behind the mdat's own head
      if (!(tf & 1) && u32(b, p) !== to - from + 8 + bytes) return null;
      p += 4;
    } else if (r !== truns[0]) return null;
    let first = -1;
    if (rf & 4) (first = u32(b, p)), (p += 4);
    for (let i = 0; i < count; i++) {
      if (p > r.end) return null;
      const f: Frame = { dur: dDur, size: dSize, flags: i === 0 && first >= 0 ? first : dFlags, cto: 0 };
      if (rf & 0x100) (f.dur = u32(b, p)), (p += 4);
      if (rf & 0x200) (f.size = u32(b, p)), (p += 4);
      if (rf & 0x400) (f.flags = u32(b, p)), (p += 4);
      if (rf & 0x800) (f.cto = u32(b, p)), (p += 4);
      if (f.dur < 0 || f.size < 0 || f.flags < 0) return null; // left to the init's defaults: rare, stays whole
      bytes += f.size;
      frames.push(f);
    }
    if (p !== r.end) return null;
  }
  // the new blocks count from their own start (default-base-is-moof), everything else is spelled out per frame
  const tfhdOut = box('tfhd', n32(0x020000 | (sdi ? 2 : 0), track), sdi ? n32(sdi) : []);
  return frames.length ? { track, tfhd: tfhdOut, start, frames, seq: u32(b, mfhd.p + 4), signed } : null;
}

function block(h: Head, from: number, to: number, time: number, data: Uint8Array, seq: number): Uint8Array<ArrayBuffer> {
  const rows: number[] = [];
  for (const f of h.frames.slice(from, to)) rows.push(...n32(f.dur, f.size, f.flags, f.cto));
  const make = (offset: number) =>
    box('moof', box('mfhd', n32(0, seq)), box('traf', h.tfhd, box('tfdt', [1, 0, 0, 0], n32(Math.floor(time / 4294967296), time % 4294967296)), box('trun', [h.signed ? 1 : 0, 0, 0x0f, 1], n32(to - from, offset), rows)));
  const moof = make(make(0).length + 8);
  const out = new Uint8Array(moof.length + 8 + data.length);
  out.set(moof);
  out.set([...n32(data.length + 8), 0x6d, 0x64, 0x61, 0x74], moof.length);
  out.set(data, moof.length + 8);
  return out;
}

/** a piece's bytes as they come in; `push` gives the blocks that are complete now, `end` the rest */
export class PieceSplitter {
  private parts: Uint8Array[] = [];
  private held = 0;
  private mode: 'head' | 'frames' | 'whole' = 'head';
  private h: Head | null = null;
  private next = 0;
  private time = 0;
  private seq = 0;
  /** `scale`: the picture track's ticks per second; `onHead`: the piece's head is in (before any block is given out) */
  constructor(private scale: number, private track: number, private onHead?: (head: Uint8Array) => void, private blockSec = 0.5) {}

  /** at least one head was read */
  get split(): boolean {
    return !!this.h;
  }

  private all(): Uint8Array {
    if (this.parts.length > 1) {
      const o = new Uint8Array(this.held);
      let p = 0;
      for (const x of this.parts) o.set(x, p), (p += x.length);
      this.parts = [o];
    }
    return this.parts[0] ?? new Uint8Array();
  }
  private keep(b: Uint8Array): void {
    this.parts = b.length ? [b] : [];
    this.held = b.length;
  }

  push(chunk: Uint8Array): Uint8Array<ArrayBuffer>[] {
    this.parts.push(chunk);
    this.held += chunk.length;
    const out: Uint8Array<ArrayBuffer>[] = [];
    // (a piece can hold several blocks, each with its own head)
    while (this.mode === 'frames' || (this.mode === 'head' && this.readTop())) if (!this.give(out)) break;
    return out;
  }

  /** the frames that are in, in blocks. true = that was all of this head's */
  private give(out: Uint8Array<ArrayBuffer>[]): boolean {
    const h = this.h!;
    // how far do the bytes reach?
    let to = this.next;
    let size = 0;
    let dur = 0;
    let used = 0;
    const cut = () => {
      const b = this.all();
      out.push(block(h, this.next, to, this.time, b.subarray(used, used + size), this.seq++));
      used += size;
      this.time += dur;
      this.next = to;
      size = dur = 0;
    };
    while (to < h.frames.length && used + size + h.frames[to]!.size <= this.held) {
      size += h.frames[to]!.size;
      dur += h.frames[to]!.dur;
      to++;
      if (dur >= this.blockSec * this.scale || to === h.frames.length) cut();
    }
    if (used) this.keep(this.all().slice(used));
    if (this.next < h.frames.length) return false;
    this.mode = 'head';
    return true;
  }

  /** what was not given out: nothing, or all of a piece that could not be split */
  end(): Uint8Array {
    const b = this.all();
    this.keep(new Uint8Array());
    return b;
  }

  /** true once the frames may be given out */
  private readTop(): boolean {
    const b = this.all();
    for (let p = 0; p + 8 <= b.length; ) {
      const size = u32(b, p);
      const t = name(b, p);
      if (t === 'mdat' || size < 8) break; // a block before any head, or a 64-bit size
      if (p + size + 8 > b.length) return false;
      if (t !== 'moof') {
        p += size;
        continue;
      }
      const h = readHead(b, p, p + size);
      const at = p + size;
      const bytes = h?.frames.reduce((n, f) => n + f.size, 0);
      if (!h || h.track !== this.track || name(b, at) !== 'mdat' || u32(b, at) !== bytes! + 8) break;
      if (!this.h) this.onHead?.(b.subarray(0, at));
      this.h = h;
      this.next = 0;
      this.time = h.start;
      this.seq = Math.max(this.seq, h.seq);
      this.mode = 'frames';
      this.keep(b.slice(at + 8));
      return true;
    }
    if (b.length >= 8) this.mode = 'whole';
    return false;
  }
}

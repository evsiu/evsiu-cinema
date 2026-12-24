// A plain MP4 head for the trailer clips made here.
//
// They are fragmented MP4 (a block per key frame, made while they are already being watched). A browser that is given a finished one hops
// through all of it first to learn where the blocks are: 37 requests one after the other for one 64 s trailer in Chrome (24 Dec 2026), a round
// trip each, so seconds on a phone away from home. A plain MP4 says all of that in its head: one request, and it plays. (The standard index of
// fragmented files, `sidx`, was tried: Chrome hops all the same.)
// Nothing is copied or moved: the new head lists every frame where it already is, with the times the blocks give, and is sent in front of the
// clip's own bytes; the blocks' small heads in between are bytes no player looks at.
const u32 = (b: Buffer, p: number) => b.readUInt32BE(p);

interface Box { t: string; at: number; p: number; end: number }
function boxes(b: Buffer, from: number, to: number): Box[] {
  const o: Box[] = [];
  for (let at = from; at + 8 <= to; ) {
    const size = u32(b, at);
    if (size < 8 || at + size > to) throw new Error('odd box');
    o.push({ t: b.toString('latin1', at + 4, at + 8), at, p: at + 8, end: at + size });
    at += size;
  }
  return o;
}
const one = (list: Box[], t: string): Box => {
  const x = list.filter((y) => y.t === t);
  if (x.length !== 1) throw new Error(`${x.length} ${t}`);
  return x[0]!;
};
const make = (t: string, ...parts: Buffer[]): Buffer => {
  const h = Buffer.alloc(8);
  h.writeUInt32BE(8 + parts.reduce((n, x) => n + x.length, 0), 0);
  h.write(t, 4, 'latin1');
  return Buffer.concat([h, ...parts]);
};
const n32 = (list: number[]): Buffer => {
  const o = Buffer.alloc(list.length * 4);
  list.forEach((x, i) => o.writeUInt32BE(x >>> 0, i * 4));
  return o;
};
/** 1,1,1,2 as (3 × 1), (1 × 2) */
const runs = (list: number[]): number[] => {
  const o: number[] = [];
  for (const x of list) if (o.length && o[o.length - 1] === x) o[o.length - 2]!++; else o.push(1, x);
  return o;
};

interface Track { sizes: number[]; durs: number[]; ctos: number[]; keys: number[]; spots: number[]; counts: number[]; time: number; signed: boolean; usual: number[] }

/** the frames of one track in one block, added to `k`. `base` = the block's start */
function read(b: Buffer, traf: Box, base: number, k: Track): void {
  const inner = boxes(b, traf.p, traf.end);
  if (inner.some((x) => !['tfhd', 'tfdt', 'trun'].includes(x.t))) throw new Error('more than frames');
  const h = one(inner, 'tfhd');
  const hf = u32(b, h.p) & 0xffffff;
  if (hf & 1 || !(hf & 0x20000)) throw new Error('not counted from the block');
  let q = h.p + 8 + (hf & 2 ? 4 : 0);
  const [dDur, dSize, dFlags] = [8, 0x10, 0x20].map((bit, i) => (hf & bit ? u32(b, (q += 4) - 4) : k.usual[i]!)) as [number, number, number];
  const d = one(inner, 'tfdt');
  const at = b[d.p] === 1 ? Number(b.readBigUInt64BE(d.p + 4)) : u32(b, d.p + 4);
  // a plain MP4 has no holes: the frame before this block lasts until it (as every player shows it); a track that starts late cannot be said
  if (at < k.time || (at > k.time && !k.durs.length)) throw new Error('times do not add up');
  if (at > k.time) k.durs[k.durs.length - 1]! += at - k.time;
  k.time = at;
  for (const r of inner.filter((x) => x.t === 'trun')) {
    const f = u32(b, r.p) & 0xffffff;
    const n = u32(b, r.p + 4);
    if (!(f & 1) || !n) throw new Error('no place given');
    k.signed ||= b[r.p] === 1;
    k.spots.push(base + b.readInt32BE(r.p + 8));
    k.counts.push(n);
    let p = r.p + 12;
    const first = f & 4 ? u32(b, (p += 4) - 4) : -1;
    for (let i = 0; i < n; i++) {
      const dur = f & 0x100 ? u32(b, (p += 4) - 4) : dDur;
      const size = f & 0x200 ? u32(b, (p += 4) - 4) : dSize;
      const flags = f & 0x400 ? u32(b, (p += 4) - 4) : i === 0 && first >= 0 ? first : dFlags;
      k.ctos.push(f & 0x800 ? u32(b, (p += 4) - 4) : 0);
      k.durs.push(dur);
      k.sizes.push(size);
      if (!(flags & 0x10000)) k.keys.push(k.sizes.length);
      k.time += dur;
    }
  }
}

/** set a duration in a copy of a mvhd / tkhd / mdhd box; `v0` = its place in the short layout, `v1` in the long one */
const lasting = (b: Buffer, x: Box, v0: number, v1: number, ticks: number): Buffer => {
  const o = Buffer.from(b.subarray(x.at, x.end));
  if (o[8] === 1) o.writeBigUInt64BE(BigInt(Math.round(ticks)), 8 + v1);
  else o.writeUInt32BE(Math.round(ticks) >>> 0, 8 + v0);
  return o;
};

/**
 * The plain head of a finished clip and where the clip's own bytes go on: head + clip.subarray(from) is the plain MP4.
 * null = not laid out the way ffmpegArgs in previews.ts makes them; it is then sent as it is, as before.
 */
export function plainHead(b: Buffer): { head: Buffer; from: number } | null {
  try {
    const top = boxes(b, 0, b.length);
    const ftyp = one(top, 'ftyp');
    const moov = one(top, 'moov');
    const from = moov.end;
    const blocks = top.filter((x) => x.t === 'moof');
    if (!blocks.length || moov.at !== ftyp.end || blocks[0]!.at !== from) return null;
    const inMoov = boxes(b, moov.p, moov.end);
    const usual = new Map(boxes(b, one(inMoov, 'mvex').p, one(inMoov, 'mvex').end).filter((x) => x.t === 'trex').map((x) => [u32(b, x.p + 4), [12, 16, 20].map((o) => u32(b, x.p + o))]));
    const traks = inMoov.filter((x) => x.t === 'trak').map((x) => {
      const kids = boxes(b, x.p, x.end);
      if (kids.some((y) => y.t === 'edts')) throw new Error('an edit list');
      const tkhd = one(kids, 'tkhd');
      const id = u32(b, tkhd.p + (b[tkhd.p] === 1 ? 20 : 12));
      return { x, kids, tkhd, id, k: { sizes: [], durs: [], ctos: [], keys: [], spots: [], counts: [], time: 0, signed: false, usual: usual.get(id) ?? [0, 0, 0] } as Track };
    });
    for (const m of blocks)
      for (const traf of boxes(b, m.p, m.end).filter((x) => x.t === 'traf')) {
        const id = u32(b, one(boxes(b, traf.p, traf.end), 'tfhd').p + 4);
        read(b, traf, m.at, traks.find((t) => t.id === id)!.k);
      }
    const mvhd = one(inMoov, 'mvhd');
    const movie = u32(b, mvhd.p + (b[mvhd.p] === 1 ? 20 : 12));
    /** the head with every frame `shift` bytes further on than in the clip */
    const build = (shift: number): Buffer => {
      let longest = 0;
      const out = traks.map(({ kids, tkhd, k }) => {
        const mdia = one(kids, 'mdia');
        const inMdia = boxes(b, mdia.p, mdia.end);
        const mdhd = one(inMdia, 'mdhd');
        const minf = one(inMdia, 'minf');
        const inMinf = boxes(b, minf.p, minf.end);
        const stbl = one(inMinf, 'stbl');
        const stsd = one(boxes(b, stbl.p, stbl.end), 'stsd');
        if (!k.sizes.length) throw new Error('an empty track');
        const long = (k.time / u32(b, mdhd.p + (b[mdhd.p] === 1 ? 20 : 12))) * movie;
        longest = Math.max(longest, long);
        const chunks: number[] = [];
        k.counts.forEach((n, i) => { if (n !== k.counts[i - 1]) chunks.push(i + 1, n, 1); });
        const dur = runs(k.durs);
        const cto = runs(k.ctos);
        const tables = make(
          'stbl', b.subarray(stsd.at, stsd.end),
          make('stts', n32([0, dur.length / 2, ...dur])),
          ...(k.ctos.some(Boolean) ? [make('ctts', n32([k.signed ? 0x01000000 : 0, cto.length / 2, ...cto]))] : []),
          ...(k.keys.length < k.sizes.length ? [make('stss', n32([0, k.keys.length, ...k.keys]))] : []),
          make('stsc', n32([0, chunks.length / 3, ...chunks])),
          make('stsz', n32([0, 0, k.sizes.length, ...k.sizes])),
          make('stco', n32([0, k.spots.length, ...k.spots.map((s) => s + shift)])),
        );
        const newMinf = make('minf', ...inMinf.map((x) => (x === stbl ? tables : b.subarray(x.at, x.end))));
        const newMdia = make('mdia', ...inMdia.map((x) => (x === minf ? newMinf : x === mdhd ? lasting(b, x, 16, 24, k.time) : b.subarray(x.at, x.end))));
        return make('trak', ...kids.map((x) => (x === mdia ? newMdia : x === tkhd ? lasting(b, x, 20, 28, long) : b.subarray(x.at, x.end))));
      });
      const rest = inMoov.filter((x) => !['mvhd', 'trak', 'mvex'].includes(x.t)).map((x) => b.subarray(x.at, x.end));
      const data = make('mdat');
      data.writeUInt32BE(8 + b.length - from, 0);
      return Buffer.concat([b.subarray(ftyp.at, ftyp.end), make('moov', lasting(b, mvhd, 16, 24, longest), ...out, ...rest), data]);
    };
    // every number in it is written at full width, so its size does not depend on the shift
    const head = build(build(0).length - from);
    return b.length + head.length < 0xffffffff ? { head, from } : null;
  } catch {
    return null;
  }
}

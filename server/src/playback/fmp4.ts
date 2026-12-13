// Takes the audio out of a fragmented-MP4 HLS piece (init segment or media segment), keeping the video byte for byte.
//
// Why: Jellyfin always muxes an audio track into its HLS video, but a gapless language switch needs the video playlist to
// be video-only (server/src/playback/audiohls.ts): hls.js/Media3 only switch an alternate-audio group without touching the picture
// when the main stream carries no audio. The audio samples are cut out of each `mdat`, the matching `traf` out of each
// `moof`, and the remaining `trun` data offsets are fixed up.
//
//   init segment  : ftyp + moov(mvhd, trak*, mvex(trex*))   → the `soun` trak and its trex are dropped
//   media segment : [styp] (moof(mfhd, traf*) mdat)+         → audio traf + its samples are dropped
//
// Returns null (caller must not serve the piece) for anything it does not understand — an unknown layout never reaches a
// player half-edited.

interface Box {
  type: string;
  start: number;
  size: number;
  headerSize: number;
}

function boxes(b: Buffer, from = 0, to = b.length): Box[] | null {
  const out: Box[] = [];
  let p = from;
  while (p < to) {
    if (p + 8 > to) return null;
    let size = b.readUInt32BE(p);
    const type = b.toString('latin1', p + 4, p + 8);
    let header = 8;
    if (size === 1) {
      if (p + 16 > to) return null;
      const big = b.readBigUInt64BE(p + 8);
      if (big > BigInt(Number.MAX_SAFE_INTEGER)) return null;
      size = Number(big);
      header = 16;
    } else if (size === 0) size = to - p;
    if (size < header || p + size > to) return null;
    out.push({ type, start: p, size, headerSize: header });
    p += size;
  }
  return out;
}

const kids = (b: Buffer, box: Box, skip = 0): Box[] | null => boxes(b, box.start + box.headerSize + skip, box.start + box.size);
const find = (list: Box[], type: string): Box | undefined => list.find((x) => x.type === type);

function wrap(type: string, parts: Buffer[]): Buffer {
  const len = parts.reduce((n, x) => n + x.length, 8);
  const h = Buffer.alloc(8);
  h.writeUInt32BE(len, 0);
  h.write(type, 4, 'latin1');
  return Buffer.concat([h, ...parts]);
}

/** track ids whose handler is `soun` (null when the layout is not understood) */
function audioTrackIds(b: Buffer, moov: Box): Set<number> | null {
  const ids = new Set<number>();
  const tr = kids(b, moov);
  if (!tr) return null;
  for (const trak of tr.filter((x) => x.type === 'trak')) {
    const k = kids(b, trak);
    const tkhd = k && find(k, 'tkhd');
    const mdia = k && find(k, 'mdia');
    const mk = mdia && kids(b, mdia);
    const hdlr = mk && find(mk, 'hdlr');
    if (!tkhd || !hdlr) return null;
    const id = b.readUInt8(tkhd.start + tkhd.headerSize) === 1 ? b.readUInt32BE(tkhd.start + tkhd.headerSize + 20) : b.readUInt32BE(tkhd.start + tkhd.headerSize + 12);
    const handler = b.toString('latin1', hdlr.start + hdlr.headerSize + 8, hdlr.start + hdlr.headerSize + 12);
    if (handler === 'soun') ids.add(id);
  }
  return ids;
}

export function stripAudioInit(b: Buffer): Buffer | null {
  const top = boxes(b);
  const moov = top && find(top, 'moov');
  if (!top || !moov) return null;
  const audio = audioTrackIds(b, moov);
  if (!audio) return null;
  if (!audio.size) return b;
  const inner = kids(b, moov)!;
  const kept: Buffer[] = [];
  for (const c of inner) {
    if (c.type === 'trak') {
      const k = kids(b, c)!;
      const tkhd = find(k, 'tkhd')!;
      const id = b.readUInt8(tkhd.start + tkhd.headerSize) === 1 ? b.readUInt32BE(tkhd.start + tkhd.headerSize + 20) : b.readUInt32BE(tkhd.start + tkhd.headerSize + 12);
      if (audio.has(id)) continue;
    }
    if (c.type === 'mvex') {
      const mk = kids(b, c)!;
      kept.push(wrap('mvex', mk.filter((x) => !(x.type === 'trex' && audio.has(b.readUInt32BE(x.start + x.headerSize + 4)))).map((x) => b.subarray(x.start, x.start + x.size))));
      continue;
    }
    kept.push(b.subarray(c.start, c.start + c.size));
  }
  const out: Buffer[] = [];
  for (const t of top) out.push(t.type === 'moov' ? wrap('moov', kept) : b.subarray(t.start, t.start + t.size));
  return Buffer.concat(out);
}

interface Traf {
  box: Box;
  trackId: number;
  /** absolute byte range of this traf's samples in the segment buffer */
  dataStart: number;
  dataLen: number;
  /** position of the trun data_offset field, absolute in the segment buffer */
  offsetField: number;
}

function parseTraf(b: Buffer, traf: Box, moofStart: number): Traf | null {
  const k = kids(b, traf);
  const tfhd = k && find(k, 'tfhd');
  if (!k || !tfhd) return null;
  const truns = k.filter((x) => x.type === 'trun');
  if (truns.length !== 1) return null;
  const tflags = b.readUIntBE(tfhd.start + tfhd.headerSize + 1, 3);
  const trackId = b.readUInt32BE(tfhd.start + tfhd.headerSize + 4);
  let q = tfhd.start + tfhd.headerSize + 8;
  let base = moofStart;
  if (tflags & 0x1) {
    base = Number(b.readBigUInt64BE(q));
    q += 8;
  } else if (!(tflags & 0x20000)) return null; // neither an explicit base nor default-base-is-moof
  if (tflags & 0x2) q += 4;
  if (tflags & 0x8) q += 4;
  const defSize = tflags & 0x10 ? b.readUInt32BE(q) : 0;
  const trun = truns[0];
  const rflags = b.readUIntBE(trun.start + trun.headerSize + 1, 3);
  const count = b.readUInt32BE(trun.start + trun.headerSize + 4);
  let r = trun.start + trun.headerSize + 8;
  if (!(rflags & 0x1)) return null;
  const offsetField = r;
  const dataOffset = b.readInt32BE(r);
  r += 4;
  if (rflags & 0x4) r += 4;
  let len = 0;
  for (let i = 0; i < count; i++) {
    if (rflags & 0x100) r += 4;
    if (rflags & 0x200) {
      len += b.readUInt32BE(r);
      r += 4;
    } else len += defSize;
    if (rflags & 0x400) r += 4;
    if (rflags & 0x800) r += 4;
  }
  return { box: traf, trackId, dataStart: base + dataOffset, dataLen: len, offsetField };
}

export function stripAudioSegment(b: Buffer, audioIds: Set<number>): Buffer | null {
  const top = boxes(b);
  if (!top) return null;
  const out: Buffer[] = [];
  for (let i = 0; i < top.length; i++) {
    const t = top[i];
    if (t.type !== 'moof') {
      if (t.type === 'mdat') continue; // consumed together with its moof below
      out.push(b.subarray(t.start, t.start + t.size));
      continue;
    }
    const mdat = top[i + 1];
    if (!mdat || mdat.type !== 'mdat') return null;
    const mk = kids(b, t);
    if (!mk) return null;
    const trafs: Traf[] = [];
    for (const c of mk.filter((x) => x.type === 'traf')) {
      const tr = parseTraf(b, c, t.start);
      if (!tr) return null;
      trafs.push(tr);
    }
    const keep = trafs.filter((x) => !audioIds.has(x.trackId));
    if (keep.length === trafs.length) {
      out.push(b.subarray(t.start, t.start + t.size), b.subarray(mdat.start, mdat.start + mdat.size));
      i++;
      continue;
    }
    // new moof: every child but the audio trafs
    const parts = mk.filter((x) => x.type !== 'traf' || keep.some((y) => y.box === x)).map((x) => Buffer.from(b.subarray(x.start, x.start + x.size)));
    const newMoofSize = 8 + parts.reduce((n, x) => n + x.length, 0);
    // patch the data offsets of the kept trafs: samples now follow a smaller moof and an mdat header, in kept order
    let cursor = newMoofSize + 8;
    const datas: Buffer[] = [];
    for (const tr of keep) {
      const idx = mk.filter((x) => x.type !== 'traf' || keep.some((y) => y.box === x)).indexOf(tr.box);
      const p = parts[idx];
      const rel = tr.offsetField - tr.box.start;
      p.writeInt32BE(cursor, rel);
      cursor += tr.dataLen;
      datas.push(b.subarray(tr.dataStart, tr.dataStart + tr.dataLen));
      if (tr.dataStart + tr.dataLen > mdat.start + mdat.size) return null;
    }
    out.push(wrap('moof', parts), wrap('mdat', datas));
    i++;
  }
  return Buffer.concat(out);
}

/** the audio track ids declared by an init segment (what stripAudioSegment needs to know) */
export function audioIdsOfInit(init: Buffer): Set<number> | null {
  const top = boxes(init);
  const moov = top && find(top, 'moov');
  return moov ? audioTrackIds(init, moov) : null;
}

// ---------- timeline: edit lists baked into the fragments ----------
//
// MSE (hls.js on Chrome, Edge, the Fire TV WebView) ignores an fMP4 edit list; AVPlayer and Media3 apply it. ffmpeg puts
// two things there: a video track's B-frame delay (its first frame is presented 2 frames after decode time 0) and an AAC
// encoder's priming (1024 samples before the first real one). Ignored on one track and not the other, they move sound
// against picture by 20-85 ms (measured by tests/av-sync, A/V sync report 2026-12). So the BFF bakes each track's edit
// into its fragments' baseMediaDecodeTime and removes the edit lists: every player then sees one and the same timeline.

export interface TrackEdit {
  id: number;
  handler: string;
  timescale: number;
  /** seconds a player that applies the edit list presents this track's samples EARLIER than their raw timestamps (media_time minus any leading empty edit) */
  shiftSec: number;
  /** the first real edit's media_time alone, in seconds: what the encoder put before the track's first real sample (AAC
   *  priming). ffmpeg's MP4 muxer pairs it with an equal empty edit (its avoid-negative-timestamps shift), so shiftSec
   *  comes out ~0 while the priming is still in the samples. */
  mediaSec: number;
}

const u32 = (b: Buffer, p: number) => b.readUInt32BE(p);

/** each track of an init segment with the presentation shift its edit list asks for (0 without one); null when not understood */
export function trackEdits(init: Buffer): TrackEdit[] | null {
  const top = boxes(init);
  const moov = top && find(top, 'moov');
  const mk = moov && kids(init, moov);
  if (!mk) return null;
  const mvhd = find(mk, 'mvhd');
  if (!mvhd) return null;
  const mvV1 = init.readUInt8(mvhd.start + mvhd.headerSize) === 1;
  const movieScale = u32(init, mvhd.start + mvhd.headerSize + (mvV1 ? 20 : 12));
  const out: TrackEdit[] = [];
  for (const trak of mk.filter((x) => x.type === 'trak')) {
    const k = kids(init, trak);
    const tkhd = k && find(k, 'tkhd');
    const mdia = k && find(k, 'mdia');
    const md = mdia && kids(init, mdia);
    const mdhd = md && find(md, 'mdhd');
    const hdlr = md && find(md, 'hdlr');
    if (!k || !tkhd || !mdhd || !hdlr) return null;
    const id = init.readUInt8(tkhd.start + tkhd.headerSize) === 1 ? u32(init, tkhd.start + tkhd.headerSize + 20) : u32(init, tkhd.start + tkhd.headerSize + 12);
    const mdV1 = init.readUInt8(mdhd.start + mdhd.headerSize) === 1;
    const timescale = u32(init, mdhd.start + mdhd.headerSize + (mdV1 ? 20 : 12));
    const handler = init.toString('latin1', hdlr.start + hdlr.headerSize + 8, hdlr.start + hdlr.headerSize + 12);
    let shiftSec = 0;
    let mediaSec = 0;
    const edts = find(k, 'edts');
    const ek = edts && kids(init, edts);
    const elst = ek && find(ek, 'elst');
    if (elst && timescale > 0 && movieScale > 0) {
      const v1 = init.readUInt8(elst.start + elst.headerSize) === 1;
      const n = u32(init, elst.start + elst.headerSize + 4);
      let p = elst.start + elst.headerSize + 8;
      let empty = 0;
      for (let i = 0; i < n; i++) {
        const dur = v1 ? Number(init.readBigUInt64BE(p)) : u32(init, p);
        const mt = v1 ? Number(init.readBigInt64BE(p + 8)) : init.readInt32BE(p + 4);
        p += v1 ? 20 : 12;
        if (mt === -1) {
          empty += dur / movieScale; // an empty edit delays the track
          continue;
        }
        shiftSec = mt / timescale - empty;
        mediaSec = mt / timescale;
        break;
      }
    }
    out.push({ id, handler, timescale, shiftSec, mediaSec });
  }
  return out;
}

/** the init segment with every edit list turned into a `free` box (same size: offsets elsewhere stay valid) */
export function dropEdits(init: Buffer): Buffer | null {
  const top = boxes(init);
  const moov = top && find(top, 'moov');
  const mk = moov && kids(init, moov);
  if (!mk) return null;
  const out = Buffer.from(init);
  for (const trak of mk.filter((x) => x.type === 'trak')) {
    const k = kids(init, trak);
    if (!k) return null;
    for (const e of k.filter((x) => x.type === 'edts')) out.write('free', e.start + 4, 'latin1');
  }
  return out;
}

/** add `ticks` (per track id, in that track's timescale; may be negative) to the baseMediaDecodeTime of each traf; null when
 *  not understood or when a time would go below 0 */
export function shiftTracks(seg: Buffer, ticksById: Map<number, number>): Buffer | null {
  const top = boxes(seg);
  if (!top) return null;
  const out = Buffer.from(seg);
  for (const moof of top.filter((x) => x.type === 'moof')) {
    const mk = kids(seg, moof);
    if (!mk) return null;
    for (const traf of mk.filter((x) => x.type === 'traf')) {
      const k = kids(seg, traf);
      const tfhd = k && find(k, 'tfhd');
      if (!k || !tfhd) return null;
      const ticks = ticksById.get(u32(seg, tfhd.start + tfhd.headerSize + 4));
      if (!ticks) continue;
      const tfdt = find(k, 'tfdt');
      if (!tfdt) return null;
      const q = tfdt.start + tfdt.headerSize;
      if (seg.readUInt8(q) === 1) {
        // Jellyfin writes a first segment that starts before zero as a negative 64-bit tfdt (two's complement), which
        // ffmpeg and the browsers read as signed: keep that convention instead of overflowing the unsigned field.
        const v = seg.readBigInt64BE(q + 4) + BigInt(ticks);
        out.writeBigInt64BE(v, q + 4);
      } else {
        const v = u32(seg, q + 4) + ticks;
        if (v < 0 || v > 0xffffffff) return null;
        out.writeUInt32BE(v, q + 4);
      }
    }
  }
  return out;
}

/**
 * How far to move each track so all of them present on the timeline of the picture, with no edit list anywhere: the
 * video keeps its raw timestamps (its B-frame delay included, as MSE shows it) and every other track is moved by
 * (video shift - its own shift). Map of track id → ticks in that track's timescale (tracks needing no move are left out).
 */
export function alignToVideo(edits: TrackEdit[]): Map<number, number> {
  const video = edits.find((e) => e.handler === 'vide');
  const vs = video?.shiftSec ?? 0;
  const out = new Map<number, number>();
  for (const e of edits) {
    if (e === video) continue;
    const ticks = Math.round((vs - e.shiftSec) * e.timescale);
    if (ticks) out.set(e.id, ticks);
  }
  return out;
}

/**
 * The same edits as stripAudioSegment / shiftTracks, made while the piece streams through: each `moof` is rewritten as soon as it
 * and its `mdat` header have arrived, then the `mdat` payload flows on with the dropped tracks' sample bytes skipped. A 4K piece
 * is 20-60 MB; holding all of it before sending the first byte cost ~0.4 s on the LAN and seconds on a TV over Wi-Fi, while the
 * player could already have been decoding its first frames (13 Dec, The Odyssey: a jump's piece 49 MB).
 *
 * push() takes the next bytes and returns what can go out now; end() says whether the piece ended on a box boundary. Any layout it
 * does not understand makes push() return null: the caller then stops (before the first output: falls back to the buffered path).
 * The kept tracks' samples are written in their order in the file, so output = input minus the cut bytes, never reordered.
 */
export class FragmentRewriter {
  private buf: Buffer = Buffer.alloc(0);
  /** payload bytes of the current mdat still to pass (or skip) */
  private left = 0;
  /** where in the current mdat payload we are, and the kept [from, to) ranges of that payload, in order */
  private at = 0;
  private keep: [number, number][] | null = null;
  /** bytes out so far, and the input offset of buf[0] (a traf may give an absolute base-data-offset) */
  out = 0;
  private pos = 0;
  /** moof+mdat pairs rewritten so far (once one is, the layout is known to be understood) */
  fragments = 0;

  constructor(private readonly opts: { audioIds?: Set<number>; shift?: Map<number, number> }) {}

  push(chunk: Buffer): Buffer[] | null {
    const outs: Buffer[] = [];
    this.buf = this.buf.length ? Buffer.concat([this.buf, chunk]) : chunk;
    for (;;) {
      if (this.left > 0) {
        if (!this.buf.length) break;
        const n = Math.min(this.left, this.buf.length);
        const piece = this.buf.subarray(0, n);
        if (this.keep) {
          for (const [a, b] of this.keep) {
            const s = Math.max(a, this.at);
            const e = Math.min(b, this.at + n);
            if (e > s) outs.push(piece.subarray(s - this.at, e - this.at));
          }
        } else outs.push(piece);
        this.at += n;
        this.left -= n;
        this.pos += n;
        this.buf = this.buf.subarray(n);
        continue;
      }
      if (this.buf.length < 8) break;
      let size = this.buf.readUInt32BE(0);
      const type = this.buf.toString('latin1', 4, 8);
      let header = 8;
      if (size === 1) {
        if (this.buf.length < 16) break;
        const big = this.buf.readBigUInt64BE(8);
        if (big > BigInt(Number.MAX_SAFE_INTEGER)) return null;
        size = Number(big);
        header = 16;
      }
      if (size === 0 || size < header) return null;
      if (type === 'mdat') return null; // an mdat without its moof just before it
      if (type !== 'moof') {
        if (this.buf.length < size) break;
        outs.push(this.buf.subarray(0, size));
        this.pos += size;
        this.buf = this.buf.subarray(size);
        continue;
      }
      // a moof: wait for it and the header of the mdat after it
      if (this.buf.length < size + 16) {
        if (this.buf.length < size + 8) break;
        if (this.buf.readUInt32BE(size) === 1) break; // 64-bit mdat size still incomplete
      }
      const mSize32 = this.buf.readUInt32BE(size);
      if (this.buf.toString('latin1', size + 4, size + 8) !== 'mdat') return null;
      const mHeader = mSize32 === 1 ? 16 : 8;
      const mSize = mSize32 === 1 ? Number(this.buf.readBigUInt64BE(size + 8)) : mSize32;
      if (mSize < mHeader) return null;
      const r = this.rewrite(this.buf.subarray(0, size + mHeader), size, mHeader, mSize - mHeader);
      if (!r) return null;
      this.fragments++;
      outs.push(r.head);
      this.keep = r.keep;
      this.at = 0;
      this.left = mSize - mHeader;
      this.pos += size + mHeader;
      this.buf = this.buf.subarray(size + mHeader);
    }
    for (const o of outs) this.out += o.length;
    return outs;
  }

  /** the piece ended where a box ends (anything else: a cut-off download) */
  end(): boolean {
    return this.left === 0 && this.buf.length === 0;
  }

  /** the new moof + mdat header, and which payload ranges stay */
  private rewrite(b: Buffer, moofSize: number, mdatHeader: number, payload: number): { head: Buffer; keep: [number, number][] | null } | null {
    const moof: Box = { type: 'moof', start: 0, size: moofSize, headerSize: b.readUInt32BE(0) === 1 ? 16 : 8 };
    if (moof.headerSize !== 8) return null;
    let mo = b.subarray(0, moofSize);
    if (this.opts.shift?.size) {
      const shifted = shiftTracks(Buffer.from(mo), this.opts.shift);
      if (!shifted) return null;
      mo = shifted;
    }
    const ids = this.opts.audioIds;
    const mk = kids(mo, moof);
    if (!mk) return null;
    if (!ids?.size) return { head: Buffer.concat([mo, b.subarray(moofSize, moofSize + mdatHeader)]), keep: null };
    const trafs: Traf[] = [];
    for (const c of mk.filter((x) => x.type === 'traf')) {
      const tr = parseTraf(mo, c, this.pos);
      if (!tr) return null;
      trafs.push(tr);
    }
    const payloadStart = this.pos + moofSize + mdatHeader;
    for (const tr of trafs) if (tr.dataStart < payloadStart || tr.dataStart + tr.dataLen > payloadStart + payload) return null;
    const kept = trafs.filter((x) => !ids.has(x.trackId));
    if (kept.length === trafs.length) return { head: Buffer.concat([mo, b.subarray(moofSize, moofSize + mdatHeader)]), keep: null };
    // the kept samples, in file order (the output never reorders bytes)
    const order = [...kept].sort((a, c) => a.dataStart - c.dataStart);
    for (let i = 1; i < order.length; i++) if (order[i].dataStart < order[i - 1].dataStart + order[i - 1].dataLen) return null;
    const children = mk.filter((x) => x.type !== 'traf' || kept.some((y) => y.box === x));
    const parts = children.map((x) => Buffer.from(mo.subarray(x.start, x.start + x.size)));
    const newMoofSize = 8 + parts.reduce((n, x) => n + x.length, 0);
    let cursor = newMoofSize + 8;
    for (const tr of order) {
      const p = parts[children.indexOf(tr.box)];
      p.writeInt32BE(cursor, tr.offsetField - tr.box.start);
      cursor += tr.dataLen;
    }
    const dataLen = order.reduce((n, x) => n + x.dataLen, 0);
    const mdatHead = Buffer.alloc(8);
    mdatHead.writeUInt32BE(8 + dataLen, 0);
    mdatHead.write('mdat', 4, 'latin1');
    return { head: Buffer.concat([wrap('moof', parts), mdatHead]), keep: order.map((x) => [x.dataStart - payloadStart, x.dataStart - payloadStart + x.dataLen]) };
  }
}

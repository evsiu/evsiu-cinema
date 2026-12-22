import { createHash } from 'node:crypto';
import { promises as fsp } from 'node:fs';
import { join } from 'node:path';

/**
 * The first picture piece of every Jellyfin stream-copy job, sliced (deploy/truenas/jellyfin-ffmpeg/ffmpeg, part 4).
 *
 * Jellyfin's hls output keeps a whole piece in memory and writes it at once (one moof+mdat: 20-75 MB for a 4K Blu-ray, 3-10 s of
 * picture between keyframes), and Jellyfin hands it out only once the NEXT piece exists. After a jump into a part not stored yet the
 * player waits for both before it has a single frame. The wrapper has the same ffmpeg write the first seconds a second time, video only,
 * in ~1 s slices, into `<transcodes>/evsiu-first/` (never beside Jellyfin's pieces: Jellyfin parses every `<job>*.mp4` there as a piece
 * number and fails with 500s and stuck jumps). One ffmpeg, one read of the film. This module finds that file and turns it into the piece
 * Jellyfin will make, slice by slice, as ffmpeg writes it:
 *  - ftyp/moov are skipped (the player has Jellyfin's init);
 *  - the piece ends where Jellyfin's hls output ends it: before the first sync sample whose presentation time is at least
 *    the piece length after the piece's first sample (the file has a fragment boundary at every keyframe);
 *  - the last sample's duration is set to the shortest duration in the piece, as Jellyfin's muxer writes it (its packet duration,
 *    not the distance to the next frame), so the next piece from Jellyfin follows on without a 1 ms overlap.
 * A fragment that cannot be the last (it ends before the piece length) goes out at once; a later one waits only for the next moof header.
 */

export const SIDE_TAG = '.evsiu-first-';
/** seconds of film in the file when its name doesn't say (-l) */
export const SIDE_READ_SEC = 14;

export function pathKey(file: string): string {
  return createHash('md5').update(file).digest('hex').slice(0, 12);
}

export interface SideFile {
  path: string;
  hlsTime: number;
  /** seconds of film the file holds at most; SIDE_READ_SEC when the name doesn't say */
  limitSec?: number;
}

/** The side file of piece `piece` of `file` written by a job that started at or after `sinceMs` (epoch ms, same host clock), newest. */
export async function findSide(dir: string, piece: number, file: string | string[], sinceMs: number): Promise<SideFile | null> {
  // Jellyfin hands ffmpeg the file's real path (a library symlink resolved: /media/movies/x.mkv -> the mount), so the caller
  // passes both the path it knows and its real path
  const wants = [...new Set(Array.isArray(file) ? file : [file])].map((f) => `${SIDE_TAG}${piece}-${pathKey(f)}-h`);
  let names: string[];
  try {
    names = await fsp.readdir(dir);
  } catch {
    return null;
  }
  let best: { path: string; hlsTime: number; limitSec: number; at: number } | null = null;
  for (const n of names) {
    if (!n.endsWith('.mp4')) continue;
    const want = wants.find((w) => n.includes(w));
    if (!want) continue;
    // -h<hls_time>[-l<seconds read>]-t<start ms>.mp4
    const m = /^(\d+(?:\.\d+)?)(?:-l(\d+))?-t(\d+)\.mp4$/.exec(n.slice(n.indexOf(want) + want.length));
    if (!m) continue;
    const hlsTime = Number(m[1]);
    const limitSec = m[2] ? Number(m[2]) : SIDE_READ_SEC;
    const at = Number(m[3]);
    if (!(hlsTime > 0) || !(limitSec > hlsTime) || at < sinceMs) continue;
    if (!best || at > best.at) best = { path: join(dir, n), hlsTime, limitSec, at };
  }
  return best && { path: best.path, hlsTime: best.hlsTime, ...(best.limitSec !== SIDE_READ_SEC ? { limitSec: best.limitSec } : {}) };
}

/** Poll for the side file until it shows up, `waitMs` passes, or `signal` aborts. */
export async function waitForSide(dir: string, piece: number, file: string | string[], sinceMs: number, waitMs: number, signal: AbortSignal, everyMs = 40): Promise<SideFile | null> {
  const end = Date.now() + waitMs;
  for (;;) {
    if (signal.aborted) return null;
    const f = await findSide(dir, piece, file, sinceMs);
    if (f) return f;
    if (Date.now() >= end) return null;
    await new Promise((r) => setTimeout(r, everyMs));
  }
}

interface Box {
  type: string;
  start: number;
  body: number;
  end: number;
}

function boxAt(b: Buffer, i: number): Box | null {
  if (i + 8 > b.length) return null;
  let size = b.readUInt32BE(i);
  const type = b.toString('latin1', i + 4, i + 8);
  let body = i + 8;
  if (size === 1) {
    if (i + 16 > b.length) return null;
    const big = b.readBigUInt64BE(i + 8);
    if (big > BigInt(Number.MAX_SAFE_INTEGER)) throw new Error('box too large');
    size = Number(big);
    body = i + 16;
  } else if (size === 0) throw new Error('open-ended box');
  if (size < body - i) throw new Error('bad box size');
  return { type, start: i, body, end: i + size };
}

function* children(b: Buffer, from: number, to: number): Generator<Box> {
  let i = from;
  while (i < to) {
    const x = boxAt(b, i);
    if (!x || x.end > to) throw new Error('truncated box');
    yield x;
    i = x.end;
  }
}

/** The video timescale of the side file's moov (one track). */
export function timescaleOf(moov: Buffer): number | null {
  const find = (from: number, to: number, path: string[]): Box | null => {
    for (const c of children(moov, from, to)) {
      if (c.type !== path[0]) continue;
      if (path.length === 1) return c;
      const r = find(c.body, c.end, path.slice(1));
      if (r) return r;
    }
    return null;
  };
  const root = boxAt(moov, 0);
  if (!root || root.type !== 'moov') return null;
  const mdhd = find(root.body, root.end, ['trak', 'mdia', 'mdhd']);
  if (!mdhd) return null;
  const v = moov[mdhd.body];
  const ts = moov.readUInt32BE(mdhd.body + (v === 1 ? 20 : 12));
  return ts > 0 ? ts : null;
}

export interface FragInfo {
  /** decode time of the first sample */
  dts: number;
  /** presentation time of the first sample */
  pts: number;
  /** first sample is a sync sample */
  sync: boolean;
  /** sum and minimum of the sample durations */
  dur: number;
  minDur: number;
  /** byte offset, inside the moof, of the last sample's duration field (null: durations come from a default) */
  lastDurAt: number | null;
}

/** What one moof (with a single video traf) says about its samples. */
export function fragInfo(moof: Buffer): FragInfo {
  const root = boxAt(moof, 0);
  if (!root || root.type !== 'moof') throw new Error('not a moof');
  let traf: Box | null = null;
  for (const c of children(moof, root.body, root.end)) {
    if (c.type === 'traf') {
      if (traf) throw new Error('more than one track');
      traf = c;
    }
  }
  if (!traf) throw new Error('no traf');
  let defDur: number | null = null;
  let defFlags: number | null = null;
  let dts: number | null = null;
  let info: FragInfo | null = null;
  for (const c of children(moof, traf.body, traf.end)) {
    if (c.type === 'tfhd') {
      const fl = moof.readUInt32BE(c.body) & 0xffffff;
      let p = c.body + 8;
      if (fl & 0x1) p += 8;
      if (fl & 0x2) p += 4;
      if (fl & 0x8) (defDur = moof.readUInt32BE(p)), (p += 4);
      if (fl & 0x10) p += 4;
      if (fl & 0x20) defFlags = moof.readUInt32BE(p);
    } else if (c.type === 'tfdt') {
      dts = moof[c.body] === 1 ? Number(moof.readBigUInt64BE(c.body + 4)) : moof.readUInt32BE(c.body + 4);
    } else if (c.type === 'trun') {
      if (info) throw new Error('more than one trun');
      if (dts === null) throw new Error('trun before tfdt');
      const v = moof[c.body];
      const fl = moof.readUInt32BE(c.body) & 0xffffff;
      const n = moof.readUInt32BE(c.body + 4);
      if (n < 1) throw new Error('empty trun');
      let p = c.body + 8;
      if (fl & 0x1) p += 4;
      let first: number | null = null;
      if (fl & 0x4) (first = moof.readUInt32BE(p)), (p += 4);
      let dur = 0;
      let minDur = Infinity;
      let lastDurAt: number | null = null;
      let cto0 = 0;
      let flags0: number | null = null;
      for (let k = 0; k < n; k++) {
        let d = defDur;
        if (fl & 0x100) {
          if (k === n - 1) lastDurAt = p;
          d = moof.readUInt32BE(p);
          p += 4;
        }
        if (fl & 0x200) p += 4;
        let f = defFlags;
        if (fl & 0x400) (f = moof.readUInt32BE(p)), (p += 4);
        let cto = 0;
        if (fl & 0x800) (cto = v === 0 ? moof.readUInt32BE(p) : moof.readInt32BE(p)), (p += 4);
        if (k === 0) {
          flags0 = first ?? f;
          cto0 = cto;
        }
        if (d === null) throw new Error('no sample duration');
        dur += d;
        minDur = Math.min(minDur, d);
      }
      if (p > c.end) throw new Error('trun past its box');
      if (flags0 === null) throw new Error('no sample flags');
      info = { dts, pts: dts + cto0, sync: ((flags0 >>> 16) & 1) === 0, dur, minDur, lastDurAt };
    }
  }
  if (!info) throw new Error('no trun');
  return info;
}

/** Number the (single) traf of a moof as track `id`, in place. */
export function setTrackId(moof: Buffer, id: number): void {
  const root = boxAt(moof, 0);
  if (!root || root.type !== 'moof') throw new Error('not a moof');
  for (const c of children(moof, root.body, root.end)) {
    if (c.type !== 'traf') continue;
    for (const t of children(moof, c.body, c.end)) if (t.type === 'tfhd') moof.writeUInt32BE(id, t.body + 4);
  }
}

/**
 * The moof with its last sample's duration set to `d`. Jellyfin's muxer closes a piece with the packet duration (the
 * shortest frame time), while the side file closes each fragment with the gap to the next frame. When every sample of
 * the fragment had the same duration ffmpeg stores it once in tfhd, so the trun is rebuilt with a duration per sample
 * (moof grows by 4 bytes per sample; data_offset follows).
 */
export function withLastDuration(moof: Buffer, d: number): Buffer {
  const root = boxAt(moof, 0);
  if (!root || root.type !== 'moof' || root.end !== moof.length) throw new Error('not a moof');
  let traf: Box | null = null;
  for (const c of children(moof, root.body, root.end)) if (c.type === 'traf') traf = c;
  if (!traf) throw new Error('no traf');
  let defDur: number | null = null;
  let trun: Box | null = null;
  for (const c of children(moof, traf.body, traf.end)) {
    if (c.type === 'tfhd') {
      const fl = moof.readUInt32BE(c.body) & 0xffffff;
      if (fl & 0x1) throw new Error('tfhd base_data_offset');
      let p = c.body + 8;
      if (fl & 0x2) p += 4;
      if (fl & 0x8) defDur = moof.readUInt32BE(p);
    } else if (c.type === 'trun') trun = c;
  }
  if (!trun) throw new Error('no trun');
  if ([root, traf, trun].some((b) => b.body - b.start !== 8)) throw new Error('64-bit box size');
  const fl = moof.readUInt32BE(trun.body) & 0xffffff;
  const n = moof.readUInt32BE(trun.body + 4);
  let hdr = trun.body + 8;
  if (fl & 0x1) hdr += 4;
  if (fl & 0x4) hdr += 4;
  const row = 4 * [0x100, 0x200, 0x400, 0x800].filter((b) => fl & b).length;
  if (hdr + n * row > trun.end) throw new Error('trun past its box');
  if (fl & 0x100) {
    const out = Buffer.from(moof);
    out.writeUInt32BE(d, hdr + (n - 1) * row);
    return out;
  }
  if (defDur === null) throw new Error('no sample duration');
  if (defDur === d) return moof;
  if (!(fl & 0x1)) throw new Error('trun without data_offset');
  const grow = 4 * n;
  const rows: Buffer[] = [];
  for (let k = 0; k < n; k++) {
    const r = Buffer.alloc(4 + row);
    r.writeUInt32BE(k === n - 1 ? d : defDur, 0);
    moof.copy(r, 4, hdr + k * row, hdr + (k + 1) * row);
    rows.push(r);
  }
  const head = Buffer.from(moof.subarray(trun.start, hdr));
  head.writeUInt32BE(head.readUInt32BE(0) + grow, 0);
  head.writeUInt32BE((head.readUInt32BE(8) & 0xff000000) | fl | 0x100, 8);
  head.writeInt32BE(head.readInt32BE(16) + grow, 16);
  const out = Buffer.concat([moof.subarray(0, trun.start), head, ...rows, moof.subarray(hdr + n * row)]);
  out.writeUInt32BE(root.end - root.start + grow, root.start);
  out.writeUInt32BE(traf.end - traf.start + grow, traf.start);
  return out;
}

export interface CutterOut {
  /** bytes to send now (whole moof+mdat pairs) */
  out: Buffer[];
  /** the piece is complete: nothing more after `out` */
  done: boolean;
}

/**
 * Turns the growing side file into the piece: push() the file's bytes as they arrive, end() when ffmpeg has exited.
 * Throws on anything it does not understand (the caller then falls back to Jellyfin's own piece if nothing went out yet).
 */
export class PieceCutter {
  private buf: Buffer = Buffer.alloc(0);
  private ts: number | null = null;
  private firstPts: number | null = null;
  private minDur = Infinity;
  /** a fragment that may be the piece's last, waiting for the next moof to tell */
  private held: { moof: Buffer; mdat: Buffer[]; info: FragInfo } | null = null;
  private cur: { moof: Buffer; info: FragInfo; left: number; mdat: Buffer[] } | null = null;
  private finished = false;
  fragments = 0;

  /** `trackId`: the picture's track id in Jellyfin's init (the side file, video only, numbers it 1) */
  constructor(
    private readonly hlsTime: number,
    private readonly trackId?: number,
    private readonly limitSec = SIDE_READ_SEC,
  ) {}

  push(chunk: Buffer): CutterOut {
    if (this.finished) return { out: [], done: true };
    this.buf = this.buf.length ? Buffer.concat([this.buf, chunk]) : chunk;
    const out: Buffer[] = [];
    for (;;) {
      if (this.cur) {
        if (this.cur.left > 0) {
          if (!this.buf.length) break;
          const n = Math.min(this.cur.left, this.buf.length);
          this.cur.mdat.push(this.buf.subarray(0, n));
          this.buf = this.buf.subarray(n);
          this.cur.left -= n;
          if (this.cur.left > 0) break;
        }
        const f = this.cur;
        this.cur = null;
        if (this.place(f, out)) return { out, done: true };
        continue;
      }
      const x = boxAt(this.buf, 0);
      if (!x) break;
      if (x.type === 'mdat') throw new Error('mdat without moof');
      if (x.type === 'moof') {
        // need the moof and the mdat header right after it
        const m = boxAt(this.buf, x.end);
        if (x.end > this.buf.length || !m) break;
        if (m.type !== 'mdat') throw new Error('moof not followed by mdat');
        const moof = Buffer.from(this.buf.subarray(0, x.end));
        const info = fragInfo(moof);
        if (this.trackId !== undefined) setTrackId(moof, this.trackId);
        // the next fragment is here: the held one learns whether it was the last
        if (this.held) {
          const h = this.held;
          this.held = null;
          if (this.ends(info)) {
            out.push(...this.close(h));
            this.finished = true;
            return { out, done: true };
          }
          out.push(h.moof, ...h.mdat);
        } else if (this.firstPts !== null && this.ends(info)) {
          this.finished = true;
          return { out, done: true };
        }
        if (this.firstPts === null) {
          if (!info.sync) throw new Error('piece does not start on a keyframe');
          this.firstPts = info.pts;
        }
        this.minDur = Math.min(this.minDur, info.minDur);
        this.fragments++;
        const hdr = this.buf.subarray(x.end, m.body);
        this.cur = { moof, info, left: m.end - m.body, mdat: [Buffer.from(hdr)] };
        this.buf = this.buf.subarray(m.body);
        continue;
      }
      // ffmpeg closes the file with an index (mfra) when it reaches the read limit or the film's end: nothing follows
      if (this.fragments > 0 && x.type === 'mfra') {
        this.buf = Buffer.alloc(0);
        const e = this.end();
        return { out: [...out, ...e.out], done: true };
      }
      // ftyp, moov, free, ...: before the first fragment only
      if (this.fragments > 0) throw new Error(`unexpected ${x.type} between fragments`);
      if (x.end > this.buf.length) break;
      if (x.type === 'moov') this.ts = timescaleOf(Buffer.from(this.buf.subarray(0, x.end)));
      this.buf = this.buf.subarray(x.end);
    }
    return { out, done: false };
  }

  /** ffmpeg closed the file: the piece ends with what is here (the title's last piece) */
  private end(): CutterOut {
    // the held fragment is the last one, unless ffmpeg stopped at the wrapper's limit (`limitSec`): then the piece is longer than that and Jellyfin's copy is the one to send.
    if (this.held && this.ts !== null && this.firstPts !== null && this.held.info.pts + this.held.info.dur - this.firstPts >= (this.limitSec - 1) * this.ts)
      throw new Error('side file stopped at its read limit');
    this.finished = true;
    return { out: this.held ? this.close(this.held) : [], done: true };
  }

  /** a fragment that starts the next piece */
  private ends(next: FragInfo): boolean {
    if (this.ts === null || this.firstPts === null) throw new Error('no timescale');
    return next.sync && next.pts - this.firstPts >= this.hlsTime * this.ts;
  }

  /** a complete fragment: send it, or hold it if it may be the last */
  private place(f: { moof: Buffer; info: FragInfo; mdat: Buffer[] }, out: Buffer[]): boolean {
    if (this.ts === null || this.firstPts === null) throw new Error('no timescale');
    // a fragment that ends before hls_time cannot be the last one of the piece
    const endPts = f.info.pts + f.info.dur;
    if (endPts - this.firstPts < this.hlsTime * this.ts) {
      out.push(f.moof, ...f.mdat);
      return false;
    }
    this.held = { moof: f.moof, mdat: f.mdat, info: f.info };
    return false;
  }

  private close(h: { moof: Buffer; mdat: Buffer[]; info: FragInfo }): Buffer[] {
    if (!Number.isFinite(this.minDur)) return [h.moof, ...h.mdat];
    return [withLastDuration(h.moof, this.minDur), ...h.mdat];
  }
}

/**
 * Read the side file as ffmpeg writes it and yield the piece, whole fragments at a time. Ends when the piece is complete;
 * throws when the file stops growing for `stallMs` (ffmpeg was stopped), or the layout is not understood.
 *
 * `newest` looks the piece's newest file up again. A jump away and back leaves the first job's file half written, and the new job
 * writes the same bytes into a file of its own: when this one stops growing and a newer one is there, the read goes on in that one
 * from the byte already reached.
 */
export async function* readSidePiece(
  first: SideFile,
  signal: AbortSignal,
  opts: { pollMs?: number; stallMs?: number; chunk?: number; trackId?: number; newest?: () => Promise<SideFile | null>; newestEveryMs?: number } = {},
): AsyncGenerator<Buffer> {
  const pollMs = opts.pollMs ?? 25;
  const stallMs = opts.stallMs ?? 30_000;
  let side = first;
  let fh = await fsp.open(side.path, 'r');
  try {
    let cutter = new PieceCutter(side.hlsTime, opts.trackId, side.limitSec);
    const buf = Buffer.alloc(opts.chunk ?? 1 << 20);
    let pos = 0;
    let sent = 0;
    /** bytes of the piece already sent from an earlier file */
    let skip = 0;
    let lastGrowth = Date.now();
    let lastLook = Date.now();
    for (;;) {
      if (signal.aborted) throw new Error('aborted');
      const { bytesRead } = await fh.read(buf, 0, buf.length, pos);
      if (bytesRead > 0) {
        pos += bytesRead;
        lastGrowth = Date.now();
        const r = cutter.push(Buffer.from(buf.subarray(0, bytesRead)));
        let out = r.out.length === 1 ? r.out[0] : Buffer.concat(r.out);
        const drop = Math.min(skip, out.length);
        skip -= drop;
        out = out.subarray(drop);
        if (out.length) {
          sent += out.length;
          yield out;
        }
        if (r.done) return;
        continue;
      }
      if (Date.now() - lastGrowth > stallMs) throw new Error('side file stopped growing');
      if (opts.newest && Date.now() - Math.max(lastGrowth, lastLook) >= (opts.newestEveryMs ?? 200)) {
        lastLook = Date.now();
        const other = await opts.newest();
        if (other && other.path !== side.path) {
          const next = await fsp.open(other.path, 'r');
          await fh.close().catch(() => {});
          fh = next;
          side = other;
          cutter = new PieceCutter(side.hlsTime, opts.trackId, side.limitSec);
          pos = 0;
          skip = sent;
          lastGrowth = Date.now();
          continue;
        }
      }
      await new Promise((res) => setTimeout(res, pollMs));
    }
  } finally {
    await fh.close().catch(() => {});
  }
}

export interface OpenedSide {
  side: SideFile;
  /** the piece's first fragment(s), ready to send */
  first: Buffer;
  /** the rest of the piece, as it is written */
  rest: AsyncGenerator<Buffer>;
}

/**
 * Wait for this piece's side file and its first fragment. Gives up (null) when Jellyfin's own piece answers first (`until`), the
 * player leaves (`signal`), the file never shows up, or anything in it is not understood before a byte went out: the caller then
 * serves Jellyfin's piece as before. Once this returns a piece, `until` no longer matters.
 */
export async function openSidePiece(o: { dir: string; piece: number; file: string | string[]; sinceMs: number; until: AbortSignal; signal: AbortSignal; trackId?: number; waitMs?: number; why?: (reason: string) => void }): Promise<OpenedSide | null> {
  const stop = AbortSignal.any([o.until, o.signal]);
  const stopWhy = () => (o.signal.aborted ? 'player gone' : 'jellyfin first');
  const side = await waitForSide(o.dir, o.piece, o.file, o.sinceMs, o.waitMs ?? 45_000, stop);
  if (!side || stop.aborted) {
    o.why?.(stop.aborted ? `${stopWhy()} (no side file yet)` : 'no side file');
    return null;
  }
  const giveUp = new AbortController();
  const rest = readSidePiece(side, AbortSignal.any([o.signal, giveUp.signal]), { trackId: o.trackId, newest: () => findSide(o.dir, o.piece, o.file, o.sinceMs) });
  const next = rest.next();
  next.catch(() => {});
  let err = '';
  const first = await Promise.race([
    next.then(
      (r) => (r.done ? null : r.value),
      (e) => {
        err = (e as Error)?.message ?? String(e);
        return null;
      },
    ),
    new Promise<null>((res) => {
      if (stop.aborted) return res(null);
      stop.addEventListener('abort', () => res(null), { once: true });
    }),
  ]);
  if (!first || stop.aborted) {
    o.why?.(err ? `side file not usable: ${err}` : stop.aborted ? `${stopWhy()} (side file had no whole fragment yet)` : 'side file ended empty');
    giveUp.abort();
    void rest.return(undefined).catch(() => {});
    return null;
  }
  return { side, first, rest };
}

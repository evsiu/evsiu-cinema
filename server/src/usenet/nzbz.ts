// AltMount keeps every NZB it imported as `<queue id>-<release>.nzbz` under its `.nzbs/` folder: zstd-compressed protobuf, not XML.
// Read from there, a release's NZB costs no indexer request. The layout (seen in AltMount v0.4.0's files, 7 Dec 2026):
//   top level, field 1 (repeated): a file   { 1: subject, 2: poster, 3: date, 4: group (repeated), 5: segment (repeated) }
//   segment                                 { 1: message-id, 2: number, 3: bytes }
// Unknown fields are skipped, so an added field does not break the reader; anything that does not decode is an error, never a guess.
import { readdir } from 'node:fs/promises';
import { join } from 'node:path';
import zlib from 'node:zlib';
import { validMessageId } from './nntp';
import { fileNameFromSubject, PAR2_RX, type Nzb, type NzbFile, type NzbSegment } from './nzb';

const EXTRA_RX = /\.(nfo|sfv|txt|jpe?g|png|gif|srr|srs|url|diz|md5|sha1|xml|nzb)$/i;

class Pb {
  i = 0;
  constructor(private b: Buffer) {}
  get done(): boolean { return this.i >= this.b.length; }
  varint(): number {
    let r = 0;
    let mul = 1;
    for (let k = 0; k < 10; k++) {
      if (this.i >= this.b.length) throw new Error('truncated varint');
      const c = this.b[this.i++];
      r += (c & 0x7f) * mul;
      if (!(c & 0x80)) return r;
      mul *= 128;
    }
    throw new Error('bad varint');
  }
  bytes(): Buffer {
    const n = this.varint();
    if (this.i + n > this.b.length) throw new Error('truncated field');
    const out = this.b.subarray(this.i, this.i + n);
    this.i += n;
    return out;
  }
  skip(wire: number): void {
    if (wire === 0) this.varint();
    else if (wire === 2) this.bytes();
    else if (wire === 1) this.i += 8;
    else if (wire === 5) this.i += 4;
    else throw new Error(`wire type ${wire}`);
  }
}

function segment(b: Buffer): NzbSegment {
  const p = new Pb(b);
  let id = '';
  let number = 0;
  let bytes = 0;
  while (!p.done) {
    const tag = p.varint();
    const f = Math.floor(tag / 8);
    const w = tag & 7;
    if (f === 1 && w === 2) id = p.bytes().toString('utf8').replace(/^<|>$/g, '');
    else if (f === 2 && w === 0) number = p.varint();
    else if (f === 3 && w === 0) bytes = p.varint();
    else p.skip(w);
  }
  if (!validMessageId(id)) throw new Error('nzbz carries an invalid message-id');
  return { id, number, bytes };
}

function file(b: Buffer): NzbFile | null {
  const p = new Pb(b);
  let subject = '';
  let poster: string | undefined;
  let date: number | undefined;
  const groups: string[] = [];
  const segs: NzbSegment[] = [];
  while (!p.done) {
    const tag = p.varint();
    const f = Math.floor(tag / 8);
    const w = tag & 7;
    if (f === 1 && w === 2) subject = p.bytes().toString('utf8');
    else if (f === 2 && w === 2) poster = p.bytes().toString('utf8');
    else if (f === 3 && w === 0) date = p.varint();
    else if (f === 4 && w === 2) groups.push(p.bytes().toString('utf8'));
    else if (f === 5 && w === 2) segs.push(segment(p.bytes()));
    else p.skip(w);
  }
  if (!segs.length) return null;
  segs.sort((a, b) => a.number - b.number);
  const name = fileNameFromSubject(subject);
  const par2 = PAR2_RX.test(name) || PAR2_RX.test(subject);
  return { subject, name, par2, main: !par2 && !EXTRA_RX.test(name), bytes: segs.reduce((n, s) => n + s.bytes, 0), segments: segs, ...(poster ? { poster } : {}), ...(date ? { date } : {}), ...(groups.length ? { groups } : {}) };
}

/** the decompressed protobuf → an Nzb (throws when it does not decode) */
export function parseNzbzPayload(raw: Buffer): Nzb {
  const p = new Pb(raw);
  const files: NzbFile[] = [];
  while (!p.done) {
    const tag = p.varint();
    const f = Math.floor(tag / 8);
    const w = tag & 7;
    if (f === 1 && w === 2) {
      const x = file(p.bytes());
      if (x) files.push(x);
    } else p.skip(w);
  }
  if (!files.length) throw new Error('nzbz has no files');
  return { files };
}

export function parseNzbz(buf: Buffer): Nzb {
  const zstd = (zlib as unknown as { zstdDecompressSync?: (b: Buffer) => Buffer }).zstdDecompressSync;
  const isZstd = buf.length >= 4 && buf.readUInt32LE(0) === 0xfd2fb528;
  if (isZstd && !zstd) throw new Error('this Node has no zstd');
  return parseNzbzPayload(isZstd ? zstd!(buf) : buf);
}

/** the newest `<id>-<release>.nzbz` for a release folder name under AltMount's `.nzbs` dir (searched one level of category deep) */
export async function findNzbz(root: string, release: string): Promise<string | null> {
  const want = `-${release}.nzbz`;
  let best: { path: string; id: number } | null = null;
  const look = async (dir: string, depth: number): Promise<void> => {
    let ents;
    try {
      ents = await readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of ents) {
      if (e.isDirectory() && depth < 2) await look(join(dir, e.name), depth + 1);
      else if (e.isFile() && e.name.endsWith(want)) {
        const id = Number(e.name.slice(0, e.name.length - want.length));
        if (Number.isFinite(id) && (!best || id > best.id)) best = { path: join(dir, e.name), id };
      }
    }
  };
  await look(root, 0);
  return (best as { path: string } | null)?.path ?? null;
}

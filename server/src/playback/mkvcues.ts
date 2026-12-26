// Where a moment of a Matroska file sits on disk: its Cues (the keyframe index the player itself seeks with). The warmer used to
// place a jump by the average bitrate (time / duration x size): on Project Hail Mary (10 Dec) that put its read-ahead 130-630 MB
// past the spot ffmpeg actually read, so it helped nothing. Only the header and the Cues are read (a few hundred KB).

export type ReadBytes = (offset: number, length: number) => Promise<Buffer>;

export interface CueIndex {
  /** keyframe times (s), ascending */
  t: number[];
  /** their byte offsets in the file (cluster start) */
  b: number[];
}

const ID = { EBML: 0x1a45dfa3, SEGMENT: 0x18538067, SEEKHEAD: 0x114d9b74, SEEK: 0x4dbb, SEEKID: 0x53ab, SEEKPOS: 0x53ac, INFO: 0x1549a966, SCALE: 0x2ad7b1, CUES: 0x1c53bb6b, CUEPOINT: 0xbb, CUETIME: 0xb3, CUEPOS: 0xb7, CLUSTERPOS: 0xf1 };

/** an EBML element id (marker bits kept) at `at`: [id, length in bytes] */
function readId(buf: Buffer, at: number): [number, number] | null {
  if (at >= buf.length) return null;
  const first = buf[at];
  const len = first >= 0x80 ? 1 : first >= 0x40 ? 2 : first >= 0x20 ? 3 : first >= 0x10 ? 4 : 0;
  if (!len || at + len > buf.length) return null;
  let id = 0;
  for (let i = 0; i < len; i++) id = id * 256 + buf[at + i];
  return [id, len];
}

/** an EBML size at `at`: [size (-1 = unknown), length in bytes] */
function readSize(buf: Buffer, at: number): [number, number] | null {
  if (at >= buf.length) return null;
  const first = buf[at];
  let len = 1;
  while (len <= 8 && !(first & (0x80 >> (len - 1)))) len++;
  if (len > 8 || at + len > buf.length) return null;
  let v = first & (0xff >> len);
  let allOnes = v === 0xff >> len;
  for (let i = 1; i < len; i++) {
    v = v * 256 + buf[at + i];
    if (buf[at + i] !== 0xff) allOnes = false;
  }
  return [allOnes ? -1 : v, len];
}

function uint(buf: Buffer, at: number, len: number): number {
  // a number is at most 8 bytes: a damaged file can claim any length, and counting up to it never ended
  if (len > 8 || at + len > buf.length) return -1;
  let v = 0;
  for (let i = 0; i < len; i++) v = v * 256 + buf[at + i];
  return v;
}

/** the children of [start, end): [id, dataStart, dataSize] */
function* children(buf: Buffer, start: number, end: number): Generator<[number, number, number]> {
  let at = start;
  while (at < end) {
    const id = readId(buf, at);
    if (!id) return;
    const sz = readSize(buf, at + id[1]);
    if (!sz) return;
    const data = at + id[1] + sz[1];
    const size = sz[0] < 0 ? end - data : sz[0];
    yield [id[0], data, size];
    at = data + size;
  }
}

/** Cues of an in-memory element body (CuePoints), positions relative to the segment's data start */
export function parseCuePoints(buf: Buffer, segmentStart: number, scaleNs: number): CueIndex {
  const t: number[] = [];
  const b: number[] = [];
  for (const [id, data, size] of children(buf, 0, buf.length)) {
    if (id !== ID.CUEPOINT) continue;
    let time = -1;
    let pos = -1;
    for (const [cid, cdata, csize] of children(buf, data, Math.min(buf.length, data + size))) {
      if (cid === ID.CUETIME) time = uint(buf, cdata, csize);
      else if (cid === ID.CUEPOS && pos < 0) {
        for (const [pid, pdata, psize] of children(buf, cdata, cdata + csize)) if (pid === ID.CLUSTERPOS) pos = uint(buf, pdata, psize);
      }
    }
    if (time < 0 || pos < 0) continue;
    const sec = (time * scaleNs) / 1e9;
    if (t.length && sec < t[t.length - 1]) continue; // out of order: keep the index monotonic
    t.push(sec);
    b.push(segmentStart + pos);
  }
  return { t, b };
}

/** read the Cues of a Matroska file: null when it isn't one, has no SeekHead entry for them, or they don't parse */
export async function readCueIndex(read: ReadBytes, sizeBytes: number, maxCuesBytes = 16 * 1024 * 1024): Promise<CueIndex | null> {
  const head = await read(0, Math.min(sizeBytes, 256 * 1024));
  const ebml = readId(head, 0);
  if (!ebml || ebml[0] !== ID.EBML) return null;
  const esz = readSize(head, ebml[1]);
  if (!esz) return null;
  let at = ebml[1] + esz[1] + esz[0];
  const seg = readId(head, at);
  if (!seg || seg[0] !== ID.SEGMENT) return null;
  const ssz = readSize(head, at + seg[1]);
  if (!ssz) return null;
  const segStart = at + seg[1] + ssz[1];
  let cuesAt = -1;
  let scaleNs = 1_000_000;
  // the top-level elements in the header read: the SeekHead (where the Cues are) and the Info (the time scale)
  for (const [id, data, size] of children(head, segStart, head.length)) {
    if (data + size > head.length) break;
    if (id === ID.SEEKHEAD) {
      for (const [sid, sdata, ssize] of children(head, data, data + size)) {
        if (sid !== ID.SEEK) continue;
        let target = -1;
        let pos = -1;
        for (const [k, kd, ks] of children(head, sdata, sdata + ssize)) {
          if (k === ID.SEEKID) target = uint(head, kd, ks);
          else if (k === ID.SEEKPOS) pos = uint(head, kd, ks);
        }
        if (target === ID.CUES && pos >= 0) cuesAt = segStart + pos;
      }
    } else if (id === ID.INFO) {
      for (const [iid, idata, isize] of children(head, data, data + size)) if (iid === ID.SCALE) scaleNs = Math.max(0, uint(head, idata, isize)) || scaleNs;
    } else if (id === 0x1f43b675) break; // the first Cluster: the header is over
  }
  if (cuesAt < 0 || cuesAt >= sizeBytes) return null;
  const top = await read(cuesAt, Math.min(16, sizeBytes - cuesAt));
  const cid = readId(top, 0);
  if (!cid || cid[0] !== ID.CUES) return null;
  const csz = readSize(top, cid[1]);
  if (!csz || csz[0] <= 0 || csz[0] > maxCuesBytes) return null;
  const body = await read(cuesAt + cid[1] + csz[1], Math.min(csz[0], sizeBytes - cuesAt - cid[1] - csz[1]));
  const idx = parseCuePoints(body, segStart, scaleNs);
  return idx.t.length >= 2 ? idx : null;
}

/** the byte where playback of `sec` starts reading: the keyframe at or before it */
export function byteAtSec(idx: CueIndex, sec: number): number {
  let lo = 0;
  let hi = idx.t.length - 1;
  if (sec <= idx.t[0]) return idx.b[0];
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (idx.t[mid] <= sec) lo = mid;
    else hi = mid - 1;
  }
  return idx.b[lo];
}

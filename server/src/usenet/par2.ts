// PAR2 reader: just enough to verify a file against the checksums its uploader published.
//
// A PAR2 set describes each source file (FileDesc: name, length, whole-file MD5) and, per slice of `sliceSize` bytes, an MD5 and a
// CRC32 of that slice (IFSC; the last slice is zero-padded to the full size). Every .par2 file of a set repeats these packets, so the
// small index file is enough. Packets are found by their magic, so a truncated or partly damaged download still yields what is intact.
import { createHash } from 'node:crypto';

const MAGIC = Buffer.from('PAR2\0PKT', 'latin1');
const T_MAIN = Buffer.from('PAR 2.0\0Main\0\0\0\0', 'latin1');
const T_DESC = Buffer.from('PAR 2.0\0FileDesc', 'latin1');
const T_IFSC = Buffer.from('PAR 2.0\0IFSC\0\0\0\0', 'latin1');

export interface Par2File {
  /** 16-byte file id, hex */
  id: string;
  name: string;
  length: number;
  /** whole-file MD5 */
  md5: Buffer;
  /** per-slice MD5, in order; empty when the IFSC packet was not found */
  slices: Buffer[];
}

export interface Par2Set {
  sliceSize: number;
  files: Par2File[];
}

/** null when there is no Main packet (not a PAR2 set, or too damaged to use) */
export function parsePar2(buf: Buffer): Par2Set | null {
  let sliceSize = 0;
  const desc = new Map<string, { name: string; length: number; md5: Buffer }>();
  const ifsc = new Map<string, Buffer[]>();
  for (let i = buf.indexOf(MAGIC); i >= 0 && i + 64 <= buf.length; i = buf.indexOf(MAGIC, i + 8)) {
    const len = Number(buf.readBigUInt64LE(i + 8));
    if (len < 64 || len % 4 !== 0 || i + len > buf.length) continue;
    // the packet MD5 covers everything after it (recovery set id, type, body): a damaged packet is skipped, never trusted
    const body = buf.subarray(i + 64, i + len);
    if (!createHash('md5').update(buf.subarray(i + 32, i + len)).digest().equals(buf.subarray(i + 16, i + 32))) continue;
    const type = buf.subarray(i + 48, i + 64);
    if (type.equals(T_MAIN) && body.length >= 12) sliceSize = Number(body.readBigUInt64LE(0));
    else if (type.equals(T_DESC) && body.length >= 56) {
      const id = body.subarray(0, 16).toString('hex');
      const name = body.subarray(56).toString('utf8').replace(/\0+$/, '');
      desc.set(id, { name, md5: Buffer.from(body.subarray(16, 32)), length: Number(body.readBigUInt64LE(48)) });
    } else if (type.equals(T_IFSC) && body.length >= 16) {
      const id = body.subarray(0, 16).toString('hex');
      const n = Math.floor((body.length - 16) / 20);
      ifsc.set(id, Array.from({ length: n }, (_, k) => Buffer.from(body.subarray(16 + k * 20, 32 + k * 20))));
    }
    i += len - 8;
  }
  if (!sliceSize) return null;
  return { sliceSize, files: [...desc].map(([id, d]) => ({ id, ...d, slices: ifsc.get(id) ?? [] })) };
}

/** MD5 of one slice as PAR2 defines it (the final short slice zero-padded to sliceSize) */
export function sliceMd5(data: Buffer, sliceSize: number): Buffer {
  const h = createHash('md5').update(data);
  if (data.length < sliceSize) h.update(Buffer.alloc(sliceSize - data.length));
  return h.digest();
}

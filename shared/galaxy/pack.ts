// The galaxy file the web app downloads: one binary blob, column by column (compresses well), about 14 bytes a title
// (~1.8 MB for 128k titles before brotli). Titles' names, posters and links are NOT in it: names come as one text file when
// search opens, details and links per title when it is focused.
//
//   "GLX1" | u32 count | u32 builtAt (s) | u32 regions JSON length | keys i32[n] | pos i16[3n] (÷32767 × 1.25 R) |
//   region u16[n] | hue u8[n] | fame u8[n] | regions JSON (UTF-8)
import { GALAXY_RADIUS, type Galaxy, type GRegion } from './types';

const MAGIC = 0x31584c47; // "GLX1" little-endian
const SPAN = GALAXY_RADIUS * 1.25;

export function packGalaxy(g: Galaxy): Uint8Array {
  const n = g.keys.length;
  const regions = new TextEncoder().encode(JSON.stringify(g.regions));
  const head = 16;
  const size = head + 4 * n + 6 * n + 2 * n + n + n + regions.length;
  const buf = new ArrayBuffer(size + ((4 - (size % 4)) % 4));
  const dv = new DataView(buf);
  dv.setUint32(0, MAGIC, true);
  dv.setUint32(4, n, true);
  dv.setUint32(8, Math.floor(g.builtAt / 1000), true);
  dv.setUint32(12, regions.length, true);
  let o = head;
  for (let i = 0; i < n; i++, o += 4) dv.setInt32(o, g.keys[i]!, true);
  for (let i = 0; i < 3 * n; i++, o += 2) dv.setInt16(o, Math.max(-32767, Math.min(32767, Math.round((g.pos[i]! / SPAN) * 32767))), true);
  for (let i = 0; i < n; i++, o += 2) dv.setUint16(o, g.region[i]!, true);
  const u8 = new Uint8Array(buf);
  u8.set(g.hue, o);
  o += n;
  u8.set(g.fame, o);
  o += n;
  u8.set(regions, o);
  return u8.subarray(0, size);
}

export function unpackGalaxy(bytes: Uint8Array): Galaxy {
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (bytes.byteLength < 16 || dv.getUint32(0, true) !== MAGIC) throw new Error('not a galaxy file');
  const n = dv.getUint32(4, true);
  const builtAt = dv.getUint32(8, true) * 1000;
  const rlen = dv.getUint32(12, true);
  if (bytes.byteLength < 16 + 14 * n + rlen) throw new Error('galaxy file is cut short');
  let o = 16;
  const keys = new Int32Array(n);
  for (let i = 0; i < n; i++, o += 4) keys[i] = dv.getInt32(o, true);
  const pos = new Float32Array(3 * n);
  for (let i = 0; i < 3 * n; i++, o += 2) pos[i] = (dv.getInt16(o, true) / 32767) * SPAN;
  const region = new Uint16Array(n);
  for (let i = 0; i < n; i++, o += 2) region[i] = dv.getUint16(o, true);
  const hue = bytes.slice(o, o + n);
  o += n;
  const fame = bytes.slice(o, o + n);
  o += n;
  const regions = JSON.parse(new TextDecoder().decode(bytes.subarray(o, o + rlen))) as GRegion[];
  return { builtAt, keys, pos, region, hue, fame, regions };
}

/** fame byte: log10(votes) × 50 (10 votes → 50, 1,000 → 150, 30,000 → 224) */
export const fameOf = (votes: number): number => Math.max(0, Math.min(255, Math.round(Math.log10(Math.max(1, votes)) * 50)));

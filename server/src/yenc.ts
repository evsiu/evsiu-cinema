// yEnc sanity check for a BODY we fetched as a probe: header present, decoded length equals the declared size, CRC matches when given.
// Not a general decoder: it only answers "does this look like an intact article".
const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

export function crc32(buf: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

export interface YencInfo {
  ok: boolean;
  reason?: string;
  decodedLen: number;
  declaredSize?: number;
  name?: string;
}

const attr = (line: string, k: string): string | undefined => new RegExp(`(?:^|\\s)${k}=(\\S+)`).exec(line)?.[1];

/** `body` = the dot-unstuffed BODY block (lines joined with \n) */
export function inspectYenc(body: Buffer): YencInfo {
  const { data: _d, begin: _b, ...info } = decodeYenc(body);
  return info;
}

/** decoded bytes plus the same verdict as inspectYenc; `begin` = the part's 0-based offset in its file (from =ypart), when given */
export function decodeYenc(body: Buffer): YencInfo & { data: Buffer; begin?: number } {
  const lines: Buffer[] = [];
  let s = 0;
  for (;;) {
    const i = body.indexOf(0x0a, s);
    if (i < 0) {
      if (s < body.length) lines.push(body.subarray(s));
      break;
    }
    lines.push(body.subarray(s, i));
    s = i + 1;
  }
  let begin: string | undefined;
  let part: string | undefined;
  let end: string | undefined;
  const data = Buffer.allocUnsafe(body.length);
  let n = 0;
  let inData = false;
  for (const raw of lines) {
    const l = raw.length && raw[raw.length - 1] === 0x0d ? raw.subarray(0, raw.length - 1) : raw;
    if (l.length >= 7 && l.subarray(0, 7).toString('latin1') === '=ybegin') {
      begin = l.toString('latin1');
      inData = true;
      continue;
    }
    if (!inData) continue;
    if (l.length >= 6 && l.subarray(0, 6).toString('latin1') === '=ypart') {
      part = l.toString('latin1');
      continue;
    }
    if (l.length >= 5 && l.subarray(0, 5).toString('latin1') === '=yend') {
      end = l.toString('latin1');
      break;
    }
    for (let i = 0; i < l.length; i++) {
      let b = l[i];
      if (b === 0x3d && i + 1 < l.length) {
        i++;
        b = (l[i] - 64) & 0xff;
      }
      data[n++] = (b - 42) & 0xff;
    }
  }
  const name = begin ? /name=(.*)$/.exec(begin)?.[1]?.trim() : undefined;
  const buf = data.subarray(0, n);
  const pb = part ? Number(attr(part, 'begin')) : NaN;
  const off = Number.isFinite(pb) && pb >= 1 ? { begin: pb - 1 } : {};
  if (!begin) return { ok: false, reason: 'no =ybegin header', decodedLen: 0, data: buf };
  if (!end) return { ok: false, reason: 'no =yend trailer (truncated)', decodedLen: n, name, data: buf, ...off };
  const declared = Number(attr(end, 'size'));
  if (Number.isFinite(declared) && declared !== buf.length) return { ok: false, reason: `size mismatch (declared ${declared}, got ${buf.length})`, decodedLen: buf.length, declaredSize: declared, name, data: buf, ...off };
  if (part) {
    const b = Number(attr(part, 'begin'));
    const e = Number(attr(part, 'end'));
    if (Number.isFinite(b) && Number.isFinite(e) && e - b + 1 !== buf.length) return { ok: false, reason: 'part range does not match the data', decodedLen: buf.length, declaredSize: declared, name, data: buf, ...off };
  }
  const want = (attr(end, 'pcrc32') ?? (part ? undefined : attr(end, 'crc32')))?.toLowerCase();
  if (want && /^[0-9a-f]{1,8}$/.test(want) && parseInt(want, 16) !== crc32(buf)) return { ok: false, reason: 'crc32 mismatch', decodedLen: buf.length, declaredSize: declared, name, data: buf, ...off };
  return { ok: true, decodedLen: buf.length, declaredSize: Number.isFinite(declared) ? declared : undefined, name, data: buf, ...off };
}

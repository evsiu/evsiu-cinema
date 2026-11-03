// synthetic SCTE-35 / MPEG-TS builders for tests
/** build a splice_insert section: out/in, optional break duration (90 kHz ticks) */
export function spliceInsert(out: boolean, durSec?: number, at?: { ptsSec: number; adjSec?: number }): Uint8Array {
  const bits: number[] = [];
  const put = (v: number, n: number) => { for (let i = n - 1; i >= 0; i--) bits.push(Math.floor(v / 2 ** i) % 2); };
  const body: number[] = [];
  const save = bits.length;
  void save;
  // command
  const cmd: number[] = [];
  const cput = (v: number, n: number) => { for (let i = n - 1; i >= 0; i--) cmd.push(Math.floor(v / 2 ** i) % 2); };
  cput(0x1234, 32); cput(0, 1); cput(0x7f, 7); // event id, cancel=0
  cput(out ? 1 : 0, 1); cput(1, 1); cput(durSec ? 1 : 0, 1); cput(at ? 0 : 1, 1); cput(0xf, 4); // out, program, duration, immediate
  if (at) { cput(1, 1); cput(0x3f, 6); cput(Math.round(at.ptsSec * 90000), 33); } // splice_time
  if (durSec) { cput(1, 1); cput(0x3f, 6); cput(Math.round(durSec * 90000), 33); }
  cput(1, 16); cput(0, 8); cput(0, 8);
  while (cmd.length % 8) cmd.push(0);
  void body;
  // section
  put(0xfc, 8); put(0, 1); put(0, 1); put(3, 2);
  const lenPos = bits.length; put(0, 12);
  put(0, 8); put(0, 1); put(0, 6); put(Math.round((at?.adjSec ?? 0) * 90000), 33); put(0, 8); put(0xfff, 12);
  put(cmd.length / 8, 12); put(0x05, 8);
  bits.push(...cmd);
  put(0, 16); // descriptor loop length
  put(0, 32); // crc (not checked)
  const bytes = new Uint8Array(bits.length / 8);
  for (let i = 0; i < bits.length; i++) bytes[i >> 3]! |= bits[i]! << (7 - (i & 7));
  const secLen = bytes.length - 3;
  bytes[1] = (bytes[1]! & 0xf0) | ((secLen >> 8) & 0xf);
  bytes[2] = secLen & 0xff;
  void lenPos;
  return bytes;
}

/** wrap section bytes into TS packets on a PID, preceded by a PAT + PMT announcing a 0x86 stream there */
export function tsWith(section: Uint8Array, pid: number): Uint8Array {
  const pkt = (p: number, payload: number[], start: boolean) => {
    const b = new Uint8Array(188).fill(0xff);
    b[0] = 0x47; b[1] = (start ? 0x40 : 0) | (p >> 8); b[2] = p & 0xff; b[3] = 0x10;
    payload.forEach((x, i) => (b[4 + i] = x));
    return b;
  };
  const pat = [0, 0x00, 0xb0, 13, 0, 1, 0xc1, 0, 0, 0, 1, 0xe1, 0x00, 0, 0, 0, 0];
  const pmt = [0, 0x02, 0xb0, 0, 0, 1, 0xc1, 0, 0, 0xe1, 0x01, 0xf0, 0, 0x1b, 0xe1, 0x02, 0xf0, 0, 0x86, 0xe0 | (pid >> 8), pid & 0xff, 0xf0, 0, 0, 0, 0, 0];
  pmt[3] = pmt.length - 4 + 0; // section_length (approx; parser bounds by buffer)
  return Uint8Array.from([...pkt(0, pat, true), ...pkt(0x100, pmt, true), ...pkt(pid, [0, ...section], true)]);
}


/** a TS packet carrying the start of a video PES with the given PTS (the segment's first picture) */
export function videoPes(ptsSec: number): Uint8Array {
  const b = new Uint8Array(188).fill(0xff);
  b[0] = 0x47; b[1] = 0x41; b[2] = 0x00; b[3] = 0x10; // PID 0x100, payload start
  const pts = Math.round(ptsSec * 90000);
  const hdr = [0, 0, 1, 0xe0, 0, 0, 0x80, 0x80, 5,
    0x21 | (Math.floor(pts / 2 ** 30) & 7) << 1, (pts / 2 ** 22) & 0xff, 1 | (((pts / 2 ** 15) & 0x7f) << 1), (pts / 2 ** 7) & 0xff, 1 | ((pts & 0x7f) << 1)];
  hdr.forEach((x, i) => (b[4 + i] = x));
  return b;
}

/** a segment: SCTE-35 section (optional) plus a video PES starting at `ptsSec` */
export function segWith(ptsSec: number, section?: Uint8Array, pid = 0x1f0): Uint8Array {
  const base = tsWith(section ?? new Uint8Array([0]), pid);
  return Uint8Array.from([...base, ...videoPes(ptsSec)]);
}

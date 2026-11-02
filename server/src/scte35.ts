// SCTE-35 ad markers carried inside MPEG-TS live segments (PMT stream type 0x86): what cable-style feeds use to say "an ad break
// starts / ends here" when the playlist itself says nothing. Reads the sections out of one segment and returns the events.

export interface SpliceEvent { kind: 'out' | 'in'; /** announced break length, seconds */ durationSec?: number }

class Bits {
  pos = 0;
  constructor(private b: Uint8Array) {}
  get left(): number { return this.b.length * 8 - this.pos; }
  read(n: number): number {
    if (n > this.left) throw new RangeError('short');
    let v = 0;
    for (let i = 0; i < n; i++) { v = v * 2 + ((this.b[this.pos >> 3]! >> (7 - (this.pos & 7))) & 1); this.pos++; }
    return v;
  }
  skip(n: number): void { if (n > this.left) throw new RangeError('short'); this.pos += n; }
}

/** concatenated payload of every TS packet of one PID (payload_unit_start packets keep their pointer_field) */
function pidSections(ts: Uint8Array, pid: number): Uint8Array[] {
  const out: Uint8Array[] = [];
  let cur: number[] | null = null;
  for (let i = 0; i + 188 <= ts.length; i += 188) {
    if (ts[i] !== 0x47) continue;
    const p = ((ts[i + 1]! & 0x1f) << 8) | ts[i + 2]!;
    if (p !== pid) continue;
    const afc = (ts[i + 3]! >> 4) & 3;
    if (afc === 2) continue;
    let o = i + 4;
    if (afc === 3) o += 1 + ts[i + 4]!;
    let payload = ts.subarray(o, i + 188);
    if (ts[i + 1]! & 0x40) {
      if (cur) out.push(Uint8Array.from(cur));
      const ptr = payload[0] ?? 0;
      payload = payload.subarray(1 + ptr);
      cur = [];
    }
    if (cur) for (const x of payload) cur.push(x);
  }
  if (cur) out.push(Uint8Array.from(cur));
  return out;
}

/** the PIDs carrying SCTE-35 (stream_type 0x86) according to the PAT/PMT, empty when none or the tables are not in this segment */
export function scte35Pids(ts: Uint8Array): number[] {
  const pat = pidSections(ts, 0)[0];
  if (!pat || pat.length < 12) return [];
  const pmts: number[] = [];
  const sl = ((pat[1]! & 0xf) << 8) | pat[2]!;
  for (let i = 8; i + 4 <= Math.min(pat.length, 3 + sl - 4); i += 4) {
    const n = (pat[i]! << 8) | pat[i + 1]!;
    if (n) pmts.push(((pat[i + 2]! & 0x1f) << 8) | pat[i + 3]!);
  }
  const pids: number[] = [];
  for (const pid of pmts) {
    const s = pidSections(ts, pid)[0];
    if (!s || s.length < 13) continue;
    const len = ((s[1]! & 0xf) << 8) | s[2]!;
    const pil = ((s[10]! & 0xf) << 8) | s[11]!;
    let i = 12 + pil;
    while (i + 5 <= Math.min(s.length, 3 + len - 4)) {
      const st = s[i]!;
      const es = ((s[i + 1]! & 0x1f) << 8) | s[i + 2]!;
      const dl = ((s[i + 3]! & 0xf) << 8) | s[i + 4]!;
      if (st === 0x86) pids.push(es);
      i += 5 + dl;
    }
  }
  return pids;
}

const OUT_TYPES = new Set([0x22, 0x30, 0x32, 0x34, 0x36]);
const IN_TYPES = new Set([0x23, 0x31, 0x33, 0x35, 0x37]);

/** one splice_info_section (table_id 0xFC) → its events; unknown or damaged sections give none */
export function parseSpliceInfo(sec: Uint8Array): SpliceEvent[] {
  const ev: SpliceEvent[] = [];
  try {
    const b = new Bits(sec);
    if (b.read(8) !== 0xfc) return ev;
    b.skip(4); // section_syntax, private, sap_type
    const secLen = b.read(12);
    if (secLen + 3 > sec.length) return ev;
    b.skip(8); // protocol_version
    const encrypted = b.read(1);
    if (encrypted) return ev;
    b.skip(6 + 33 + 8 + 12);
    const cmdLen = b.read(12);
    const cmdType = b.read(8);
    const cmdStart = b.pos;
    const spliceTime = () => { if (b.read(1)) b.skip(6 + 33); else b.skip(7); };
    if (cmdType === 0x05) {
      b.skip(32); // splice_event_id
      const cancel = b.read(1);
      b.skip(7);
      if (!cancel) {
        const out = b.read(1);
        const program = b.read(1);
        const dur = b.read(1);
        const immediate = b.read(1);
        b.skip(4);
        if (program && !immediate) spliceTime();
        else if (!program) { const n = b.read(8); for (let i = 0; i < n; i++) { b.skip(8); if (!immediate) spliceTime(); } }
        let d: number | undefined;
        if (dur) { b.skip(7); d = b.read(33) / 90000; }
        ev.push({ kind: out ? 'out' : 'in', ...(d ? { durationSec: d } : {}) });
      }
    } else if (cmdType === 0x06) {
      spliceTime();
    }
    // descriptor loop after the command (time_signal carries its meaning here; splice_insert may too)
    b.pos = cmdStart + cmdLen * 8;
    const dlen = b.read(16);
    const end = b.pos + dlen * 8;
    while (b.pos + 16 <= end) {
      const tag = b.read(8);
      const len = b.read(8);
      const next = b.pos + len * 8;
      if (tag === 0x02 && len >= 10) {
        b.skip(32); // 'CUEI'
        b.skip(32); // segmentation_event_id
        const cancel = b.read(1);
        b.skip(7);
        if (!cancel) {
          const programSeg = b.read(1);
          const durFlag = b.read(1);
          const notRestricted = b.read(1);
          b.skip(5); // delivery flags (web / regional blackout / archive / device restrictions) or 5 reserved bits: five bits either way
          void notRestricted;
          if (!programSeg) { const n = b.read(8); for (let i = 0; i < n; i++) b.skip(8 + 7 + 33); } // component_tag, reserved(7), pts_offset(33)
          let d: number | undefined;
          if (durFlag) d = b.read(40) / 90000;
          b.skip(8); // upid_type
          b.skip(b.read(8) * 8);
          const type = b.read(8);
          if (OUT_TYPES.has(type)) ev.push({ kind: 'out', ...(d ? { durationSec: d } : {}) });
          else if (IN_TYPES.has(type)) ev.push({ kind: 'in' });
        }
      }
      b.pos = next;
    }
  } catch { /* damaged or cut off: no events */ }
  return ev;
}

/** every ad-break event in a TS segment, in order */
export function scte35Events(ts: Uint8Array): SpliceEvent[] {
  const out: SpliceEvent[] = [];
  for (const pid of scte35Pids(ts)) for (const s of pidSections(ts, pid)) out.push(...parseSpliceInfo(s));
  return out;
}

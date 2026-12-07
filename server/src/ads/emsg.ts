// SCTE-35 ad markers carried as ISO-BMFF `emsg` boxes (scheme urn:scte:scte35:2013:bin) in fragmented-MP4 / CMAF live segments: the
// fMP4 counterpart of scte35.ts (which reads them out of MPEG-TS). Pure byte parsing, no I/O. The splice_info_section inside the box
// is read by parseSpliceInfo; WHEN it happens comes from the emsg's own timing (the media timeline), not from the section's pts_time:
//   v0: presentation_time_delta (ticks of `timescale`) after the earliest presentation time of the segment the box sits in
//   v1: presentation_time, absolute on the media timeline (ticks of `timescale`)
import { parseSpliceInfo, type SpliceEvent } from './scte35';

export const SCTE35_EMSG_SCHEME = 'urn:scte:scte35:2013:bin';

export interface Emsg {
  version: 0 | 1;
  scheme: string;
  value: string;
  /** ticks per second of the time fields below */ timescale: number;
  /** v0: seconds after the start of the segment holding the box */ deltaSec?: number;
  /** v1: absolute presentation time on the media timeline, seconds */ presentationSec?: number;
  /** event_duration in seconds (0xFFFFFFFF = unknown -> absent) */ durationSec?: number;
  id: number;
  data: Uint8Array;
}

interface Box { type: string; start: number; bodyStart: number; end: number }

/** the boxes laid end to end in buf[from, to): size (32-bit, or 64-bit largesize when 1, or to the end when 0) + 4-char type; stops at damage */
function* boxes(b: Uint8Array, from = 0, to = b.length): Generator<Box> {
  const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
  let p = from;
  while (p + 8 <= to) {
    let size = dv.getUint32(p);
    const type = String.fromCharCode(b[p + 4]!, b[p + 5]!, b[p + 6]!, b[p + 7]!);
    let hdr = 8;
    if (size === 1) {
      if (p + 16 > to) return;
      size = dv.getUint32(p + 8) * 2 ** 32 + dv.getUint32(p + 12);
      hdr = 16;
    } else if (size === 0) size = to - p;
    if (size < hdr || p + size > to) return;
    yield { type, start: p, bodyStart: p + hdr, end: p + size };
    p += size;
  }
}

const u64 = (dv: DataView, o: number): number => dv.getUint32(o) * 2 ** 32 + dv.getUint32(o + 4);

/** NUL-terminated UTF-8 string at p within [p, end): its text and the offset after the terminator; null when unterminated */
function cstr(b: Uint8Array, p: number, end: number): { s: string; next: number } | null {
  let q = p;
  while (q < end && b[q] !== 0) q++;
  if (q >= end) return null;
  return { s: new TextDecoder().decode(b.subarray(p, q)), next: q + 1 };
}

/** every emsg box at the top level of a segment, any scheme, in order; damaged or unknown versions are skipped */
export function parseEmsgBoxes(seg: Uint8Array): Emsg[] {
  const out: Emsg[] = [];
  const dv = new DataView(seg.buffer, seg.byteOffset, seg.byteLength);
  for (const bx of boxes(seg)) {
    if (bx.type !== 'emsg') continue;
    const version = seg[bx.bodyStart]!;
    if (version !== 0 && version !== 1) continue;
    let p = bx.bodyStart + 4; // version + flags
    try {
      let scheme: string; let value: string; let timescale: number; let dur: number; let id: number;
      let deltaSec: number | undefined; let presentationSec: number | undefined;
      if (version === 0) {
        const a = cstr(seg, p, bx.end); if (!a) continue;
        const v = cstr(seg, a.next, bx.end); if (!v) continue;
        p = v.next;
        if (p + 16 > bx.end) continue;
        scheme = a.s; value = v.s;
        timescale = dv.getUint32(p);
        if (!timescale) continue;
        deltaSec = dv.getUint32(p + 4) / timescale;
        dur = dv.getUint32(p + 8);
        id = dv.getUint32(p + 12);
        p += 16;
      } else {
        if (p + 20 > bx.end) continue;
        timescale = dv.getUint32(p);
        if (!timescale) continue;
        presentationSec = u64(dv, p + 4) / timescale;
        dur = dv.getUint32(p + 12);
        id = dv.getUint32(p + 16);
        p += 20;
        const a = cstr(seg, p, bx.end); if (!a) continue;
        const v = cstr(seg, a.next, bx.end); if (!v) continue;
        scheme = a.s; value = v.s; p = v.next;
      }
      out.push({
        version, scheme, value, timescale, id, data: seg.subarray(p, bx.end),
        ...(deltaSec !== undefined ? { deltaSec } : {}),
        ...(presentationSec !== undefined ? { presentationSec } : {}),
        ...(dur !== 0xffffffff && dur > 0 ? { durationSec: dur / timescale } : {}),
      });
    } catch { /* cut off */ }
  }
  return out;
}

/** timescales of the tracks of an init segment (moov/trak/mdia/mdhd), and which track is the video one (hdlr 'vide') */
export interface InitInfo { timescales: Map<number, number>; videoTrack?: number }
export function parseInit(init: Uint8Array): InitInfo {
  const info: InitInfo = { timescales: new Map() };
  const dv = new DataView(init.buffer, init.byteOffset, init.byteLength);
  const moov = [...boxes(init)].find((x) => x.type === 'moov');
  if (!moov) return info;
  for (const trak of boxes(init, moov.bodyStart, moov.end)) {
    if (trak.type !== 'trak') continue;
    let id: number | undefined; let ts: number | undefined; let handler = '';
    for (const c of boxes(init, trak.bodyStart, trak.end)) {
      if (c.type === 'tkhd') {
        const v = init[c.bodyStart]!;
        id = dv.getUint32(c.bodyStart + (v === 1 ? 20 : 12));
      } else if (c.type === 'mdia') {
        for (const m of boxes(init, c.bodyStart, c.end)) {
          if (m.type === 'mdhd') { const v = init[m.bodyStart]!; ts = dv.getUint32(m.bodyStart + (v === 1 ? 20 : 12)); }
          else if (m.type === 'hdlr') handler = String.fromCharCode(init[m.bodyStart + 8]!, init[m.bodyStart + 9]!, init[m.bodyStart + 10]!, init[m.bodyStart + 11]!);
        }
      }
    }
    if (id === undefined || !ts) continue;
    info.timescales.set(id, ts);
    if (handler === 'vide' && info.videoTrack === undefined) info.videoTrack = id;
  }
  return info;
}

/** baseMediaDecodeTime of each traf in the segment's moof(s): [track_ID, ticks] */
function trafTimes(seg: Uint8Array): [number, number][] {
  const out: [number, number][] = [];
  const dv = new DataView(seg.buffer, seg.byteOffset, seg.byteLength);
  for (const moof of boxes(seg)) {
    if (moof.type !== 'moof') continue;
    for (const traf of boxes(seg, moof.bodyStart, moof.end)) {
      if (traf.type !== 'traf') continue;
      let id: number | undefined; let t: number | undefined;
      for (const c of boxes(seg, traf.bodyStart, traf.end)) {
        if (c.type === 'tfhd') id = dv.getUint32(c.bodyStart + 4);
        else if (c.type === 'tfdt') t = seg[c.bodyStart] === 1 ? u64(dv, c.bodyStart + 4) : dv.getUint32(c.bodyStart + 4);
      }
      if (id !== undefined && t !== undefined) out.push([id, t]);
    }
  }
  return out;
}

/**
 * Presentation time (seconds) of the start of a fragment: the video track's tfdt over its mdhd timescale (the first traf when no init
 * is known / no video track). undefined without a moof+tfdt or without a timescale to read it in (`fallbackTimescale`: an emsg's, which
 * CMAF requires to equal the track timescale).
 */
export function fragmentStartSec(seg: Uint8Array, init?: InitInfo, fallbackTimescale?: number): number | undefined {
  const t = trafTimes(seg);
  if (!t.length) return undefined;
  const pick = (init?.videoTrack !== undefined ? t.find(([id]) => id === init.videoTrack) : undefined) ?? t[0]!;
  const ts = init?.timescales.get(pick[0]) ?? fallbackTimescale;
  return ts ? pick[1] / ts : undefined;
}

/** the SCTE-35 emsg boxes of a segment as ad-break events, `ptsSec` on the media timeline (the same one fragmentStartSec reads) */
export function emsgSpliceEvents(seg: Uint8Array, init?: InitInfo): SpliceEvent[] {
  const out: SpliceEvent[] = [];
  for (const m of parseEmsgBoxes(seg)) {
    if (m.scheme !== SCTE35_EMSG_SCHEME) continue;
    let at = m.presentationSec;
    if (at === undefined && m.deltaSec !== undefined) {
      const start = fragmentStartSec(seg, init, m.timescale);
      if (start !== undefined) at = start + m.deltaSec;
    }
    for (const e of parseSpliceInfo(m.data)) {
      const { ptsSec: _drop, ...rest } = e; // the section's own pts_time is on the encoder clock; the box says where in this timeline
      void _drop;
      const dur = rest.durationSec ?? (e.kind === 'out' ? m.durationSec : undefined);
      out.push({ ...rest, ...(dur ? { durationSec: dur } : {}), ...(at !== undefined ? { ptsSec: at } : {}) });
    }
  }
  return out;
}

/** what the ad tracker needs of one fMP4 segment: its SCTE-35 events and the presentation time of its start */
export function fmp4SegmentInfo(seg: Uint8Array, init?: InitInfo): { events: SpliceEvent[]; pts?: number } {
  const pts = fragmentStartSec(seg, init);
  return { events: emsgSpliceEvents(seg, init), ...(pts !== undefined ? { pts } : {}) };
}

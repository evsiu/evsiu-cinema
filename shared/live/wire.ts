// The guide's compact wire form (GET /api/live?wire=2). The guide is the app's heaviest answer (13 Dec 2026, live: 1,936 channels,
// 20,662 programmes, 4.4 MB of JSON for 24 h), and on a Fire TV stick parsing it costs about as much as downloading it. Programmes
// were four fifths of it, mostly the same key names, ISO times and repeated titles 20,000 times over. Here each programme is a
// short array, times are seconds from the previous programme's end, and titles / genres / episode names come from one table.
// Lossless: unpackGuide(packGuide(x)) gives back exactly the JSON of x (tests/unit/live-wire.test.ts); a time that is not a
// whole-second UTC instant, or a field this file doesn't know, travels as is. Channels are sent unchanged, minus `programs`.
import type { LiveChannel, LiveProgram } from '../types';

export const GUIDE_WIRE = 2;

/** [id, title#, start, end, genre#+1 | 0, episode#+1 | 0, flags, extra?]: start = seconds after the previous end (number) or the
 *  original string; end = seconds after start (number) or the original string; trailing zeros / no extra are cut off */
export type PackedProgram = [string, number, number | string, number | string, number?, number?, number?, Record<string, unknown>?];
export type PackedChannel = Omit<LiveChannel, 'programs'> & { P: PackedProgram[] };
export interface PackedGuide { v: typeof GUIDE_WIRE; t0: number; s: string[]; ch: PackedChannel[] }

const FLAGS = ['isSports', 'isNews', 'isKids', 'isMovie', 'isNew'] as const;
const ISO_S = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/;

/** seconds since 1970 when `t` is exactly what secToIso writes back, else undefined */
function isoSec(t: string): number | undefined {
  if (!ISO_S.test(t)) return undefined;
  const ms = Date.parse(t);
  return Number.isFinite(ms) && secToIso(ms / 1000) === t ? ms / 1000 : undefined;
}
const secToIso = (s: number): string => new Date(s * 1000).toISOString().replace('.000Z', 'Z');

export function isPackedGuide(x: unknown): x is PackedGuide {
  return !!x && typeof x === 'object' && !Array.isArray(x) && (x as { v?: unknown }).v === GUIDE_WIRE && Array.isArray((x as { ch?: unknown }).ch);
}

export function packGuide(channels: LiveChannel[]): PackedGuide {
  const s: string[] = [];
  const idx = new Map<string, number>();
  const str = (v: string) => {
    let i = idx.get(v);
    if (i === undefined) { i = s.length; s.push(v); idx.set(v, i); }
    return i;
  };
  let t0 = Infinity;
  for (const c of channels) for (const p of c.programs) { const a = isoSec(p.start); if (a !== undefined && a < t0) t0 = a; }
  if (!Number.isFinite(t0)) t0 = 0;
  const ch = channels.map((c) => {
    const { programs, ...rest } = c;
    let prev = t0;
    const P = programs.map((p): PackedProgram => {
      const a = isoSec(p.start);
      const b = isoSec(p.end);
      let start: number | string = p.start;
      let end: number | string = p.end;
      if (a !== undefined) { start = a - prev; prev = a; }
      if (b !== undefined && a !== undefined) { end = b - a; prev = b; }
      else if (b !== undefined) { end = p.end; }
      let flags = 0;
      FLAGS.forEach((f, i) => { if (p[f] === true) flags |= 1 << i; });
      let extra: Record<string, unknown> | undefined;
      for (const k of Object.keys(p) as Array<keyof LiveProgram>) {
        const v = p[k];
        if (v === undefined || k === 'id' || k === 'title' || k === 'start' || k === 'end') continue;
        if ((FLAGS as readonly string[]).includes(k) ? v === true : (k === 'genre' || k === 'episode') && typeof v === 'string') continue;
        (extra ??= {})[k] = v;
      }
      const g = typeof p.genre === 'string' ? str(p.genre) + 1 : 0;
      const e = typeof p.episode === 'string' ? str(p.episode) + 1 : 0;
      const t: PackedProgram = [p.id, str(p.title), start, end, g, e, flags];
      if (extra) t.push(extra);
      else while (t.length > 4 && t[t.length - 1] === 0) t.pop();
      return t;
    });
    return { ...rest, P } as PackedChannel;
  });
  return { v: GUIDE_WIRE, t0, s, ch };
}

export function unpackGuide(g: PackedGuide): LiveChannel[] {
  const { s, t0 } = g;
  return g.ch.map((c) => {
    const { P, ...rest } = c;
    let prev = t0;
    const programs = P.map((t): LiveProgram => {
      const [id, ti, st, en, gi, ei, flags, extra] = t;
      let start: string;
      let a: number | undefined;
      if (typeof st === 'number') { a = prev + st; prev = a; start = secToIso(a); } else start = st;
      let end: string;
      if (typeof en === 'number' && a !== undefined) { const b = a + en; prev = b; end = secToIso(b); } else end = String(en);
      const p: LiveProgram = { id, title: s[ti] ?? '', start, end };
      if (gi) p.genre = s[gi - 1];
      if (ei) p.episode = s[ei - 1];
      if (flags) FLAGS.forEach((f, i) => { if (flags & (1 << i)) p[f] = true; });
      if (extra) Object.assign(p, extra);
      return p;
    });
    return { ...rest, programs } as LiveChannel;
  });
}

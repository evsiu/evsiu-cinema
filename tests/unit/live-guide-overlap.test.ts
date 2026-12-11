// Overlapping guide feeds (live NAS, 11 Dec 2026: Comedy Central and Z Nation) drew cells on top of each other.
import { describe, expect, it } from 'vitest';
import { programIndexAt, tidyPrograms } from '../../shared/live/guide';
import type { LiveProgram } from '../../shared/types';

const P = (id: string, start: string, end: string): LiveProgram => ({ id, title: id, start: `2026-12-11T${start}:00Z`, end: `2026-12-11T${end}:00Z` });
const span = (l: LiveProgram[]) => l.map((p) => `${p.id} ${p.start.slice(11, 16)}-${p.end.slice(11, 16)}`);
const noOverlap = (l: LiveProgram[]) => l.every((p, i) => i === 0 || Date.parse(l[i - 1]!.end) <= Date.parse(p.start));

describe('tidyPrograms', () => {
  it('returns the same array when the timeline is already clean', () => {
    const l = [P('a', '04:00', '05:00'), P('b', '05:00', '06:00')];
    expect(tidyPrograms(l)).toBe(l);
  });

  it('clips a partial overlap: the later start wins', () => {
    const out = tidyPrograms([P('bean', '04:15', '05:00'), P('office', '04:45', '05:20')]);
    expect(span(out)).toEqual(['bean 04:15-04:45', 'office 04:45-05:20']);
  });

  it('a programme inside another cuts it short (Comedy Central teleshopping)', () => {
    const out = tidyPrograms([P('tele', '05:00', '06:00'), P('office', '05:20', '05:55'), P('next', '06:00', '07:00')]);
    expect(span(out)).toEqual(['tele 05:00-05:20', 'office 05:20-05:55', 'next 06:00-07:00']);
    expect(noOverlap(out)).toBe(true);
  });

  it('a near-duplicate a minute apart keeps one cell (Z Nation)', () => {
    const out = tidyPrograms([P('z1', '04:07', '05:00'), P('z2', '04:08', '05:00'), P('z3', '05:00', '05:53'), P('z4', '05:50', '06:44')]);
    expect(span(out)).toEqual(['z2 04:08-05:00', 'z3 05:00-05:50', 'z4 05:50-06:44']);
  });

  it('drops zero-length entries, repeated ids, and sorts', () => {
    const out = tidyPrograms([P('b', '05:00', '06:00'), P('x', '04:30', '04:30'), P('a', '04:00', '05:00'), P('b', '05:00', '06:00')]);
    expect(span(out)).toEqual(['a 04:00-05:00', 'b 05:00-06:00']);
  });

  it('same start: the shorter, more specific one wins', () => {
    const out = tidyPrograms([P('long', '04:00', '06:00'), P('short', '04:00', '04:30')]);
    expect(span(out)).toEqual(['short 04:00-04:30']);
  });

  it('lookups work on the tidied timeline', () => {
    const out = tidyPrograms([P('tele', '05:00', '06:00'), P('office', '05:20', '05:55')]);
    expect(out[programIndexAt(out, Date.parse('2026-12-11T05:30:00Z'))]!.id).toBe('office');
    expect(out[programIndexAt(out, Date.parse('2026-12-11T05:10:00Z'))]!.id).toBe('tele');
  });
});

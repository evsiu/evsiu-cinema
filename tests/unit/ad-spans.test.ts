import { describe, expect, it } from 'vitest';
import { adSpans, spanAt, type CueSeg } from '../../shared/ad-spans';
import { cueFromTags } from '../../shared/ad-cues';

/** a playlist as the player sees it: [duration, ...tags] per segment, tags as hls.js hands them over ([name, value]) */
const tag = (line: string): string[] => { const i = line.indexOf(':'); return i < 0 ? [line.replace(/^#/, '')] : [line.slice(1, i), line.slice(i + 1)]; };
function segs(spec: [number, ...string[]][], t0 = 0): CueSeg[] {
  let t = t0;
  return spec.map(([dur, ...lines]) => { const s = { start: t, dur, tags: lines.map(tag) }; t += dur; return s; });
}

describe('CUE-OUT-CONT carries how much of the break is left', () => {
  it('reads ElapsedTime / Duration (Cheddar, LiveNOW from FOX) and the 10/30 form', () => {
    const c = cueFromTags([tag('#EXT-X-CUE-OUT-CONT:CAID=0x504153746172745F4F524C31,ElapsedTime=108.675,Duration=119.987,SCTE35=/DAAA==')]);
    expect(c).toMatchObject({ cont: true, elapsed: 108.675, total: 119.987 });
    expect(cueFromTags([['EXT-X-CUE-OUT-CONT', '10/30']])).toMatchObject({ cont: true, elapsed: 10, total: 30 });
    expect(cueFromTags([['EXT-X-CUE-OUT-CONT']])).toEqual({ cont: true });
  });
});

describe('adSpans: breaks as the channels really mark them', () => {
  it('Cheddar style: CUE-OUT:DURATION=120 on the first ad segment, CONT after it, the first plain segment is the show', () => {
    const l = segs([
      [6, '#EXT-X-PROGRAM-DATE-TIME:2026-11-03T15:49:30.000Z'], [6], [4.004, '#EXT-X-CUE-OUT:DURATION=120'],
      ...Array.from({ length: 19 }, (_v, i): [number, ...string[]] => [6.006, `#EXT-X-CUE-OUT-CONT:ElapsedTime=${(4.004 + i * 6.006).toFixed(3)},Duration=120`]),
      [6, '#EXT-X-CUE-IN'],
    ]);
    const sp = adSpans(l);
    expect(sp).toHaveLength(1);
    expect(sp[0]!.start).toBe(12);
    expect(sp[0]!.frag).toBe(true);
    expect(sp[0]!.end).toBeCloseTo(12 + 4.004 + 19 * 6.006, 3); // exactly the segment edge where CUE-IN sits
    expect(spanAt(sp, 11.99)).toBeUndefined();
    expect(spanAt(sp, 12)).toBeDefined();
    expect(spanAt(sp, sp[0]!.end - 0.01)).toBeDefined();
    expect(spanAt(sp, sp[0]!.end)).toBeUndefined();
  });

  it('LiveNOW style: the break ends where the 0.7 s CUE-IN segment starts (the triple CUE-IN tag is read once)', () => {
    const l = segs([
      [6], [6, '#EXT-X-CUE-OUT:119.987'],
      [6, '#EXT-X-CUE-OUT-CONT:CAID=0x1,ElapsedTime=6,Duration=119.987'],
      [5.3, '#EXT-X-CUE-OUT-CONT:CAID=0x1,ElapsedTime=114.675,Duration=119.987'],
      [0.7, '#EXT-X-CUE-IN', '#EXT-X-CUE-IN', '#EXT-X-CUE-IN'], [6],
    ]);
    const sp = adSpans(l);
    expect(sp.map((s) => [s.start, s.end])).toEqual([[6, 6 + 6 + 6 + 5.3]]);
    expect(sp[0]!.announcedEnd).toBeCloseTo(6 + 119.987, 3);
  });

  it('a bare CUE-OUT ... CUE-IN break (no tags in between) ends at the CUE-IN, however long it is', () => {
    const l = segs([[5], [5.005, '#EXT-X-CUE-OUT:140.007'], [5], [5], [5], [5, '#EXT-X-CUE-IN'], [5]]);
    const sp = adSpans(l);
    expect(sp).toHaveLength(1);
    expect(sp[0]).toMatchObject({ start: 5, end: 25.005, frag: false });
  });

  it('relay-tagged stitched ads: from the first tagged segment to the first plain one; OFFSET / END cut inside a segment', () => {
    const l = segs([[5], [5, '#EXT-X-EVSIU-AD:OFFSET=2.400'], [5, '#EXT-X-EVSIU-AD'], [5, '#EXT-X-EVSIU-AD:END=1.250'], [5]]);
    const sp = adSpans(l);
    expect(sp).toHaveLength(1);
    expect(sp[0]!.start).toBeCloseTo(5 + 2.4, 6);
    expect(sp[0]!.end).toBeCloseTo(15 + 1.25, 6);
    const plain = adSpans(segs([[5], [5, '#EXT-X-EVSIU-AD'], [5, '#EXT-X-EVSIU-AD'], [5]]));
    expect(plain.map((s) => [s.start, s.end])).toEqual([[5, 15]]);
  });

  it('SCTE-35 date range: the cover starts at START-DATE inside the segment that carries it', () => {
    const l = segs([[6, '#EXT-X-PROGRAM-DATE-TIME:2026-11-03T15:00:00.000Z'], [6, '#EXT-X-PROGRAM-DATE-TIME:2026-11-03T15:00:06.000Z', '#EXT-X-DATERANGE:ID="a",START-DATE="2026-11-03T15:00:08.500Z",DURATION=20,SCTE35-OUT=0xFC30'], [6], [6, '#EXT-X-DATERANGE:ID="a",SCTE35-IN=0xFC30'], [6]]);
    const sp = adSpans(l);
    expect(sp).toHaveLength(1);
    expect(sp[0]!.start).toBeCloseTo(8.5, 6);
    expect(sp[0]!.announcedEnd).toBeCloseTo(28.5, 6);
    expect(sp[0]!.end).toBeCloseTo(18, 6); // the CUE-IN segment edge comes first
  });

  it('joining mid-break: the span starts at the first segment seen and ends when the announced time is up', () => {
    // CUE-OUT slid out of the window; 40 s of a 120 s break had elapsed at the first segment
    const l = segs([[6, '#EXT-X-CUE-OUT-CONT:ElapsedTime=40,Duration=120'], [6, '#EXT-X-CUE-OUT-CONT:ElapsedTime=46,Duration=120'], [6, '#EXT-X-CUE-OUT-CONT:ElapsedTime=52,Duration=120']], 100);
    const sp = adSpans(l);
    expect(sp).toHaveLength(1);
    expect(sp[0]!.start).toBe(100);
    expect(sp[0]!.announcedEnd).toBeCloseTo(180, 6); // 40 s of 120 elapsed at t=100 (and 52 at t=112): the break should end at 180
    expect(sp[0]!.hardEnd).toBeCloseTo(180 + 4, 6);
    expect(sp[0]!.end).toBe(sp[0]!.hardEnd); // nothing in the window says it ended yet: it runs to the safety bound
  });

  it('a break that never ends in the tags is bounded: announced length + 4 s, 300 + 4 s when nothing is announced', () => {
    const a = adSpans(segs([[6, '#EXT-X-CUE-OUT:30'], [6], [6], [6], [6], [6], [6], [6]]));
    expect(a[0]).toMatchObject({ start: 0, end: 34, hardEnd: 34, frag: false });
    const b = adSpans(segs([[6, '#EXT-X-CUE-OUT'], [6]]));
    expect(b[0]!.end).toBe(304);
  });

  it('carry: a bare break whose CUE-OUT slid out of the window still runs to its bound', () => {
    const sp = adSpans(segs([[6], [6]], 50), { hardEnd: 90 });
    expect(sp).toHaveLength(1);
    expect(sp[0]).toMatchObject({ start: 50, end: 90, frag: false });
  });

  it('carry is not used while the CUE-OUT is still in the window: the break keeps its start and its announced length', () => {
    // the cover is up for the CUE-OUT at 6 s (16 s long); the next look at the same window must still see 6..22 with its length
    const l = segs([[6], [6, '#EXT-X-CUE-OUT:DURATION=16'], [6], [6], [6, '#EXT-X-CUE-IN'], [6]]);
    const first = adSpans(l)[0]!;
    expect(first).toMatchObject({ start: 6, announcedEnd: 22 });
    const again = adSpans(l, { hardEnd: first.hardEnd, start: first.start, announcedEnd: first.announcedEnd })[0]!;
    expect(again).toMatchObject({ start: 6, end: 24, announcedEnd: 22 });
    // once the CUE-OUT has slid out, the carry keeps the announced end too
    const slid = adSpans(segs([[6], [6], [6, '#EXT-X-CUE-IN']], 30), { hardEnd: 26, start: 6, announcedEnd: 22 })[0]!;
    expect(slid).toMatchObject({ start: 30, announcedEnd: 22 });
  });

  it('no markers, no breaks: a channel without signalling (CNN) never yields a span', () => {
    expect(adSpans(segs(Array.from({ length: 10 }, () => [6, '#EXT-X-PROGRAM-DATE-TIME:2026-11-03T15:33:56.196Z'] as [number, string])))).toEqual([]);
    expect(adSpans([])).toEqual([]);
  });

  it('two breaks in one playlist come out as two spans', () => {
    const l = segs([[5, '#EXT-X-CUE-OUT:10'], [5, '#EXT-X-CUE-OUT-CONT:ElapsedTime=5,Duration=10'], [5, '#EXT-X-CUE-IN'], [5], [5, '#EXT-X-CUE-OUT:10'], [5], [5, '#EXT-X-CUE-IN']]);
    expect(adSpans(l).map((s) => [s.start, s.end])).toEqual([[0, 10], [20, 30]]);
  });
});

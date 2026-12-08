import { describe, expect, it } from 'vitest';
import { AdTracker } from '../../server/src/ads/adtrack';
import { segWith, spliceInsert, tsWith } from './helpers-scte';

const plain = new Uint8Array(188 * 4).fill(0xff);
const pl = (n: number, from = 0) => ['#EXTM3U', '#EXT-X-TARGETDURATION:6', `#EXT-X-MEDIA-SEQUENCE:${from}`, ...Array.from({ length: n }, (_, i) => `#EXTINF:6,\ns${from + i}.ts`), ''].join('\n');
const BASE = 'https://c.test/live/index.m3u8';
const adLines = (t: string) => t.split('\n').flatMap((l, i, a) => (l === '#EXT-X-EVSIU-AD' ? [a[i + 2]] : []));

describe('AdTracker', () => {
  it('follows an SCTE-35 break (announced length) across the window and tags exactly its segments', async () => {
    const fetched: string[] = [];
    const t = new AdTracker(async (u) => { fetched.push(u); return u.endsWith('s2.ts') ? tsWith(spliceInsert(true, 12), 0x1f0) : tsWith(new Uint8Array([0]), 0x1f0); });
    const out = await t.mark('k', pl(6), BASE);
    expect(adLines(out)).toEqual(['s2.ts', 's3.ts']);
    // later poll: the window slid; only the one new segment (s6) is read
    const n = fetched.length;
    const later = await t.mark('k', pl(6, 1), BASE);
    expect(adLines(later)).toEqual(['s2.ts', 's3.ts']);
    expect(fetched.slice(n)).toEqual([expect.stringContaining('s6.ts')]);
  });
  it('an explicit in event ends it; a break still running when the window slides is remembered', async () => {
    const t = new AdTracker(async (u) => (u.endsWith('s1.ts') ? tsWith(spliceInsert(true), 0x1f0) : u.endsWith('s4.ts') ? tsWith(spliceInsert(false), 0x1f0) : tsWith(new Uint8Array([0]), 0x1f0)));
    expect(adLines(await t.mark('k', pl(4), BASE))).toEqual(['s1.ts', 's2.ts', 's3.ts']);
    expect(adLines(await t.mark('k', pl(4, 2), BASE))).toEqual(['s2.ts', 's3.ts']); // s5 not yet; s4 brings the in
    const done = await t.mark('k', pl(6, 2), BASE);
    expect(adLines(done)).toEqual(['s2.ts', 's3.ts']);
  });
  it('a channel without an SCTE-35 stream is probed once and left alone', async () => {
    let calls = 0;
    const t = new AdTracker(async () => { calls++; return plain; });
    expect(await t.mark('k', pl(5), BASE)).toBe(pl(5));
    expect(await t.mark('k', pl(5, 1), BASE)).toBe(pl(5, 1));
    expect(calls).toBe(1);
  });
  it('leaves playlists that already carry markers, and fragmented MP4, alone', async () => {
    const t = new AdTracker(async () => { throw new Error('no fetch'); });
    const cue = pl(4).replace('#EXT-X-MEDIA-SEQUENCE:0', '#EXT-X-MEDIA-SEQUENCE:0\n#EXT-X-CUE-OUT:30');
    expect(await t.mark('k', cue, BASE)).toBe(cue);
    const map = pl(4).replace('#EXT-X-MEDIA-SEQUENCE:0', '#EXT-X-MEDIA-SEQUENCE:0\n#EXT-X-MAP:URI="init.mp4"');
    expect(await t.mark('k', map, BASE)).toBe(map);
  });
});

describe('AdTracker: PTS-placed splices', () => {
  // six 6 s segments starting at PTS 1000 s: s0=1000, s1=1006, ... ; the message rides in s1 but the splice is at 1014.5 (inside s2: 2.5 s in)
  const seg = (k: number, sec?: Uint8Array) => segWith(1000 + k * 6, sec);
  const get = (cue: Uint8Array, at = 1) => async (u: string) => {
    const k = Number(/s(\d+)\.ts/.exec(u)![1]);
    return seg(k, k === at ? cue : undefined);
  };
  const adTags = (t: string) => t.split('\n').flatMap((l, i, a) => (l.startsWith('#EXT-X-EVSIU-AD') ? [`${a[i + 2]}|${l}`] : []));

  it('puts the break on the segment the PTS falls in, with the offset, not on the segment that carries the message', async () => {
    const t = new AdTracker(get(spliceInsert(true, 12, { ptsSec: 1012.5 }))); // 1012.5 = 0.5 s into s2? s2 starts 1012 -> offset 0.5
    const out = await t.mark('k', pl(6), BASE);
    expect(adTags(out)).toEqual(['s2.ts|#EXT-X-EVSIU-AD:OFFSET=0.500', 's3.ts|#EXT-X-EVSIU-AD']);
  });
  it('applies pts_adjustment and the announced length counts from the splice, not the segment start', async () => {
    // pts_time 14.5 + adjustment 1000 = 1014.5 -> s2 offset 2.5; 12 s from there = 2.5+12 = 14.5 -> ends inside s4 (left: 14.5 - 6 - 6 = 2.5 > 0.5)
    const t = new AdTracker(get(spliceInsert(true, 12, { ptsSec: 14.5, adjSec: 1000 })));
    const out = await t.mark('k', pl(6), BASE);
    expect(adTags(out)).toEqual(['s2.ts|#EXT-X-EVSIU-AD:OFFSET=2.500', 's3.ts|#EXT-X-EVSIU-AD', 's4.ts|#EXT-X-EVSIU-AD']);
  });
  it('a splice that lies beyond the last segment of the window covers nothing yet', async () => {
    const t = new AdTracker(get(spliceInsert(true, 12, { ptsSec: 1040 })));
    const out = await t.mark('k', pl(6), BASE);
    expect(out).toBe(pl(6));
  });
  it('an in placed inside a segment ends the ad there (END offset)', async () => {
    const t = new AdTracker(async (u) => {
      const k = Number(/s(\d+)\.ts/.exec(u)![1]);
      return seg(k, k === 0 ? spliceInsert(true, undefined, { ptsSec: 1006 }) : k === 2 ? spliceInsert(false, undefined, { ptsSec: 1015 }) : undefined);
    });
    const out = await t.mark('k', pl(5), BASE);
    expect(adTags(out)).toEqual(['s1.ts|#EXT-X-EVSIU-AD', 's2.ts|#EXT-X-EVSIU-AD:END=3.000']);
  });
  it('a splice that crosses the 33-bit PTS wrap is still placed', async () => {
    const wrap = 2 ** 33 / 90000; // 95443.7 s
    const base0 = wrap - 7;
    const t = new AdTracker(async (u) => {
      const k = Number(/s(\d+)\.ts/.exec(u)![1]);
      return segWith((base0 + k * 6) % wrap, k === 0 ? spliceInsert(true, 30, { ptsSec: (base0 + 13) % wrap }) : undefined);
    });
    const out = await t.mark('k', pl(5), BASE);
    expect(adTags(out)[0]).toMatch(/^s2\.ts\|#EXT-X-EVSIU-AD:OFFSET=1\.000/);
  });
  it('without timestamps falls back to the segment carrying the message', async () => {
    const t = new AdTracker(async (u) => (u.endsWith('s2.ts') ? tsWith(spliceInsert(true, 12, { ptsSec: 5 }), 0x1f0) : tsWith(new Uint8Array([0]), 0x1f0)));
    expect(adTags(await t.mark('k', pl(6), BASE)).map((x) => x.split('|')[0])).toEqual(['s2.ts', 's3.ts']);
  });
});

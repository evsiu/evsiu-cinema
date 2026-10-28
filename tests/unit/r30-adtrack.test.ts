import { describe, expect, it } from 'vitest';
import { AdTracker } from '../../server/src/adtrack';
import { spliceInsert, tsWith } from './helpers-scte';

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

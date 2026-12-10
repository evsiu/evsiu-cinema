import { describe, expect, it } from 'vitest';
import { adClock, cueFromTags, pickAds, pickFit, FIT_SLACK_SEC } from '../../web/src/player/ads';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { adPath, listAds, parseRange } from '../../server/src/ads/ads';

describe('ad-break markers', () => {
  it('reads CUE-OUT with its length, CUE-IN and SCTE-35 date ranges', () => {
    expect(cueFromTags([['EXT-X-CUE-OUT', '30']])).toEqual({ out: 30 });
    expect(cueFromTags([['EXT-X-CUE-OUT', 'DURATION=15.5']])).toEqual({ out: 15.5 });
    expect(cueFromTags([['EXT-X-CUE-OUT']])).toEqual({ out: true });
    expect(cueFromTags([['EXT-X-CUE-IN']])).toEqual({ inn: true });
    expect(cueFromTags([['EXT-X-CUE-OUT-CONT', '10/30']])).toEqual({ cont: true, elapsed: 10, total: 30 });
    expect(cueFromTags([['EXT-X-DATERANGE', 'ID="a",START-DATE="x",DURATION=30,SCTE35-OUT=0xFC30']])).toEqual({ out: 30 });
    expect(cueFromTags([['EXT-X-DATERANGE', 'ID="a",SCTE35-IN=0xFC30']])).toEqual({ inn: true });
    expect(cueFromTags([['INF', '6']])).toEqual({});
    expect(cueFromTags(undefined)).toEqual({});
  });
});
describe('picking ads', () => {
  const l = [{ id: 'a' }, { id: 'b' }, { id: 'c' }];
  it('never repeats back to back, also from the last one shown', () => {
    for (let k = 0; k < 50; k++) {
      const p = pickAds(l, 6, 'a');
      expect(p[0]!.id).not.toBe('a');
      for (let i = 1; i < p.length; i++) expect(p[i]!.id).not.toBe(p[i - 1]!.id);
    }
  });
  it('one ad can repeat, none gives none, and the clock formats', () => {
    expect(pickAds([{ id: 'x' }], 3).map((a) => a.id)).toEqual(['x', 'x', 'x']);
    expect(pickAds([], 3)).toEqual([]);
    expect(adClock(75.9)).toBe('1:15');
    expect(adClock(-3)).toBe('0:00');
  });
});
describe('ads folder', () => {
  it('lists videos by hashed id, serves only those, and parses ranges', () => {
    const d = mkdtempSync(join(tmpdir(), 'ads-'));
    writeFileSync(join(d, 'Spot One.mp4'), Buffer.alloc(100));
    writeFileSync(join(d, 'notes.txt'), 'x');
    writeFileSync(join(d, 'empty.mp4'), '');
    mkdirSync(join(d, 'sub.mp4'));
    const l = listAds(d);
    expect(l.map((a) => a.name)).toEqual(['Spot One']);
    expect(adPath(d, l[0]!.id)?.bytes).toBe(100);
    expect(adPath(d, '../../etc/pass')).toBeNull();
    expect(adPath(d, 'aaaaaaaaaaaa')).toBeNull();
    expect(listAds(join(d, 'missing'))).toEqual([]);
    expect(parseRange('bytes=0-9', 100)).toEqual({ start: 0, end: 9 });
    expect(parseRange('bytes=90-', 100)).toEqual({ start: 90, end: 99 });
    expect(parseRange('bytes=-10', 100)).toEqual({ start: 90, end: 99 });
    expect(parseRange('bytes=200-', 100)).toBeNull();
    expect(parseRange(undefined, 100)).toBeUndefined();
  });
});

describe('cueFromTags splice timing', () => {
  it('reads the relay offsets and a DATERANGE start inside its segment', async () => {
    const { cueFromTags } = await import('../../web/src/player/ads');
    expect(cueFromTags([['EXT-X-EVSIU-AD', 'OFFSET=2.500,END=4']])).toMatchObject({ ad: true, startOffset: 2.5, endOffset: 4 });
    expect(cueFromTags([['EXT-X-EVSIU-AD', '']])).toEqual({ ad: true });
    const c = cueFromTags([['EXT-X-PROGRAM-DATE-TIME', '2026-01-01T10:00:00.000Z'], ['EXT-X-DATERANGE', 'ID="x",START-DATE="2026-01-01T10:00:03.500Z",DURATION=30,SCTE35-OUT=0xFC30']]);
    expect(c.out).toBe(30);
    expect(c.startOffset).toBeCloseTo(3.5, 3);
    expect(cueFromTags([['EXT-X-DATERANGE', 'ID="x",START-DATE="2026-01-01T10:00:03Z",DURATION=30,SCTE35-OUT=0xFC30']]).startOffset).toBeUndefined();
  });
});

describe('fitting set-length ads into a live break of any length', () => {
  const lib = [{ id: 'a', durSec: 12 }, { id: 'b', durSec: 15 }, { id: 'c', durSec: 30 }, { id: 'd', durSec: 60 }];
  /** play one whole break the way AdBreak does: pick, play to the end, pick again with what is left; a cut = an ad that would overrun */
  function run(breakSec: number, list = lib, seed = 1) {
    let x = seed;
    const rnd = () => ((x = (x * 9301 + 49297) % 233280) / 233280);
    let left = breakSec;
    let last: string | undefined;
    const played: number[] = [];
    for (;;) {
      const a = pickFit(list, left, last, rnd);
      if (!a) break;
      played.push(a.durSec!);
      left -= a.durSec!;
      last = a.id;
      if (left <= 0) break;
    }
    return { played, gap: Math.max(0, left), overrun: Math.max(0, -left) };
  }
  it('never starts an ad that would be cut, for any break from 5 s to 6 min', () => {
    for (let b = 5; b <= 360; b += 0.5) for (const seed of [1, 7, 42]) expect(run(b, lib, seed).overrun).toBeLessThanOrEqual(FIT_SLACK_SEC + 1e-9);
  });
  it('leaves a small gap: under the shortest ad always, under a second for the usual 30 / 60 / 90 / 120 / 180 s breaks', () => {
    for (let b = 12; b <= 360; b += 0.5) expect(run(b).gap).toBeLessThan(12);
    for (const b of [30, 60, 90, 120, 150, 180]) for (const seed of [1, 7, 42, 99]) expect(run(b, lib, seed).gap).toBeLessThan(1);
  });
  it('a break shorter than every ad gets none; time left unknown or no lengths known: any ad, as before', () => {
    expect(pickFit(lib, 8)).toBeUndefined();
    expect(pickFit(lib, 11.8)?.id).toBe('a'); // within the slack
    expect(pickFit(lib, undefined)).toBeDefined();
    expect(pickFit([{ id: 'x' }, { id: 'y' }], 3)).toBeDefined();
  });
  it('never the same ad twice in a row when another fits', () => {
    const two = [{ id: 'a', durSec: 10 }, { id: 'b', durSec: 10 }];
    let last = 'a';
    for (let k = 0; k < 20; k++) { const p = pickFit(two, 100, last)!; expect(p.id).not.toBe(last); last = p.id; }
  });
});

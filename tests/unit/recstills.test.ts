import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ImageCache } from '../../server/src/images/images';
import { recordingFrom } from '../../server/src/live/livetv';
import { ffmpegStillArgs, isRecId, parseRecSource, RecStills, recSource, stillKey, stillOffset, type StillRunner } from '../../server/src/live/recstills';

const ID = 'a1b2c3d4e5f60718293a4b5c6d7e8f90';
const JPG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(400, 7)]);
let dir: string;
beforeEach(async () => void (dir = await mkdtemp(join(tmpdir(), 'recstill-'))));
afterEach(async () => rm(dir, { recursive: true, force: true }));

describe('recording still helpers', () => {
  it('picks ~10 % in, at least 20 s, inside the duration', () => {
    expect(stillOffset(3600)).toBe(360);
    expect(stillOffset(600)).toBe(60);
    expect(stillOffset(120)).toBe(20);
    expect(stillOffset(30)).toBe(20);
    expect(stillOffset(22)).toBe(17);
    expect(stillOffset(0)).toBe(0);
  });
  it('validates ids and sources', () => {
    expect(isRecId(ID)).toBe(true);
    expect(isRecId('../etc/passwd')).toBe(false);
    expect(isRecId(ID.toUpperCase())).toBe(false);
    expect(recSource(ID, 1800)).toBe(`rec:${ID}:1800`);
    expect(recSource(ID, 10)).toBeUndefined();
    expect(recSource('nothex', 1800)).toBeUndefined();
    expect(parseRecSource(`rec:${ID}:1800`)).toEqual({ id: ID, durationSec: 1800 });
    expect(parseRecSource(`rec:${ID}:5`)).toBeNull();
    expect(parseRecSource(`rec:${ID}:1800/../x`)).toBeNull();
    expect(parseRecSource(`rec:../../x:1800`)).toBeNull();
  });
  it('cache key depends on id and offset only', () => {
    expect(stillKey(ID, 1800)).toBe(stillKey(ID, 1805));
    expect(stillKey(ID, 1800)).not.toBe(stillKey(ID, 3600));
    expect(stillKey(ID, 1800)).toMatch(/^[0-9a-f]{40}$/);
  });
  it('ffmpeg args carry the token as a header, not in the URL', () => {
    const a = ffmpegStillArgs(`http://jf/Videos/${ID}/stream?static=true`, 'MediaBrowser Token="sekret"', 60);
    expect(a.join(' ')).toContain('-ss 60');
    expect(a.find((x) => x.startsWith('http'))).not.toContain('sekret');
  });
  it('recordingFrom: still only for completed recordings with a length', () => {
    const base = { Id: ID, Name: 'News', RunTimeTicks: 1800 * 1e7 } as never;
    expect(recordingFrom(base).still).toBeDefined();
    expect(recordingFrom({ ...(base as object), Status: 'InProgress' } as never).still).toBeUndefined();
    expect(recordingFrom({ Id: ID, Name: 'x', RunTimeTicks: 5e7 } as never).still).toBeUndefined();
  });
});

describe('RecStills + image proxy source', () => {
  const mk = (run: StillRunner, extra = {}) => new RecStills({ dir, jellyfinUrl: 'http://jf:8096', auth: () => 'MediaBrowser Token="t"', run, ...extra });

  it('makes one frame, serves it through ImageCache, caches on disk', async () => {
    const calls: string[][] = [];
    const stills = mk(async (args) => (calls.push(args), JPG));
    const ic = new ImageCache({ cacheDir: dir, jellyfinUrl: 'http://jf:8096', tmdbImageBase: 'x' } as never, fetch, undefined, undefined, stills);
    const r = await ic.get(`rec:${ID}:1800`);
    if ('failed' in r) throw new Error(r.failed);
    expect(r.contentType).toBe('image/jpeg');
    expect(r.body.equals(JPG)).toBe(true);
    expect(calls[0]).toContain('180');
    expect(calls[0].some((a) => a.includes(`/Videos/${ID}/stream`))).toBe(true);
    await ic.get(`rec:${ID}:1800`);
    expect(calls.length).toBe(1);
    // a new instance finds the file on disk
    const again = mk(async () => { throw new Error('should not run'); });
    expect((await again.get(ID, 1800))?.length).toBe(JPG.length);
  });

  it('negative-caches failures and reports them to the proxy', async () => {
    let n = 0;
    let t = 1000;
    const stills = mk(async () => { n++; throw new Error('boom'); }, { now: () => t });
    const ic = new ImageCache({ cacheDir: dir, jellyfinUrl: 'x', tmdbImageBase: 'x' } as never, fetch, undefined, undefined, stills);
    expect('failed' in (await ic.get(`rec:${ID}:1800`))).toBe(true);
    await stills.get(ID, 1800);
    expect(n).toBe(1);
    t += 6 * 60_000;
    await stills.get(ID, 1800);
    expect(n).toBe(2);
  });

  it('refuses a non-JPEG answer and bad ids; no stills service = unsupported', async () => {
    const stills = mk(async () => Buffer.alloc(500, 1));
    expect(await stills.get(ID, 1800)).toBeNull();
    expect(await stills.get('../x', 1800)).toBeNull();
    const ic = new ImageCache({ cacheDir: dir, jellyfinUrl: 'x', tmdbImageBase: 'x' } as never, fetch);
    expect(await ic.get(`rec:${ID}:1800`)).toEqual({ failed: 'unsupported' });
  });

  it('bounds the file count (oldest evicted) and runs at most 2 at once', async () => {
    let active = 0;
    let peak = 0;
    const stills = mk(async () => { active++; peak = Math.max(peak, active); await new Promise((r) => setTimeout(r, 10)); active--; return JPG; }, { maxFiles: 2 });
    const ids = ['1', '2', '3', '4'].map((c) => c.repeat(32));
    await Promise.all(ids.map((i) => stills.get(i, 1800)));
    expect(peak).toBeLessThanOrEqual(2);
    expect(stills.usage.files).toBeLessThanOrEqual(2);
    expect((await readdir(dir)).filter((f) => f.endsWith('.jpg')).length).toBeLessThanOrEqual(2);
  });
});

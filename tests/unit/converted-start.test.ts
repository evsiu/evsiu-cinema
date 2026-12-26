// A film the server converts (4K HEVC on a phone) is judged by what is SENT, not by the file (24 Dec 2026: an 8 Mbps conversion of a
// 15 Mbps film was refused on a 12 Mbps link, asked "lower quality?" and started twice, 11-17 s on an iPhone).
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { convertedMbps, linkPlan, planStart, type PlanInput } from '../../shared/quality/smartstart';
import { Warmer } from '../../server/src/playback/warm';
import { linkSampler } from '../../web/src/data/link';

const film: PlanInput = { bins: [], binSec: 2, avgMbps: 15.4, durationSec: 6000 };
const url = (v: number, a = 192_000, codec = 'h264') => `/videos/x/master.m3u8?VideoCodec=${codec}&AudioCodec=aac&VideoBitrate=${v}&AudioBitrate=${a}`;

describe('what a converted play sends', () => {
  it('is the asked video + sound bitrate', () => {
    expect(convertedMbps(url(7_808_000), { mbps: 15.4, codec: 'hevc' })).toBe(8);
  });
  it('is never more than Jellyfin makes of the file when the limit is generous', () => {
    expect(convertedMbps(url(139_000_000), { mbps: 60, codec: 'hevc' })).toBe(60);
    expect(convertedMbps(url(139_000_000), { mbps: 12, codec: 'hevc' })).toBe(20); // H.264 needs more for the same picture
    expect(convertedMbps(url(139_000_000), { mbps: 12, codec: 'mpeg2video' })).toBe(12);
  });
  it('is unknown without a bitrate in the address', () => {
    expect(convertedMbps('/videos/x/master.m3u8?VideoCodec=h264', { mbps: 12 })).toBeUndefined();
    expect(convertedMbps(undefined, {})).toBeUndefined();
  });
});

describe('the start plan of a converted play', () => {
  it('regression: 8 Mbps out of a 15 Mbps film starts at once on a 12 Mbps link', () => {
    expect(planStart({ ...film, rClient: 12, rIngest: 200 }).mode).toBe('choice'); // the file itself would not fit
    expect(planStart({ ...film, rClient: 12, rIngest: 200, sentMbps: 8 }).mode).toBe('now');
  });
  it('a link slower than what is sent is still caught, with a rate that fits', () => {
    const p = planStart({ ...film, rClient: 5, rIngest: 200, sentMbps: 8 });
    expect(p).toMatchObject({ mode: 'choice', bottleneck: 'client', R: 5 });
    expect(p.fallbackMbps).toBeLessThan(5);
  });
  it('the server still has to read the whole file: a slow ingest is judged against the film, not the small stream', () => {
    const p = planStart({ ...film, avgMbps: 60, rClient: 50, rIngest: 22, sentMbps: 8 });
    expect(p.bottleneck).toBe('ingest');
    expect(p.mode).not.toBe('now');
  });
  it('a file sent as it is plans exactly as before', () => {
    expect(linkPlan(film)).toBeNull();
    expect(planStart({ ...film, rClient: 12, rIngest: 200, sentMbps: undefined })).toEqual(planStart({ ...film, rClient: 12, rIngest: 200 }));
  });
});

describe('the server says so before the Usenet read is measured', () => {
  const job = async (rClient: number, sent?: number) => {
    const root = mkdtempSync(join(tmpdir(), 'conv-'));
    writeFileSync(join(root, 'f.mkv'), 'x');
    const w = new Warmer(
      { roots: [root], pathMap: [], maxJobs: 1, chunkBytes: 1e6, cacheMaxBytes: 50e9, ffprobe: null, binSec: 2, priorMbps: 60 },
      { read: (_p, _o, _l, signal) => new Promise((r) => signal.addEventListener('abort', () => r(0))) }, // never measured
    );
    await w.start('p', { path: join(root, 'f.mkv'), sizeBytes: 40e9, durationSec: 6000, startSec: 0, avgMbps: 53, rClient });
    w.sends('p', sent);
    const st = w.status('p');
    w.stop('p');
    return st?.plan ?? null;
  };
  it('too slow a link: at once; a link that fits: nothing to say yet', async () => {
    expect(await job(5, 8)).toMatchObject({ bottleneck: 'client', mode: 'choice' });
    expect(await job(12, 8)).toBeNull();
  });
});

describe('the link probe', () => {
  afterEach(() => vi.unstubAllGlobals());
  const serve = (chunk: number, everyMs: number, chunks: number) =>
    vi.stubGlobal('fetch', async (_u: string, o: { signal: AbortSignal }) => {
      let n = 0;
      let t: ReturnType<typeof setTimeout>;
      return new Response(new ReadableStream({
        start: (c) => o.signal.addEventListener('abort', () => (clearTimeout(t), c.error(new Error('aborted')))),
        pull: (c) => new Promise<void>((r) => { t = setTimeout(() => (n++ < chunks ? c.enqueue(new Uint8Array(chunk)) : c.close(), r()), everyMs); }),
      }));
    });
  it('stops after a second on a slow link and still measures it (it used to wait 5 s for the whole 4 MB)', async () => {
    serve(32 * 1024, 50, 128); // ~5 Mbps
    const t0 = performance.now();
    const v = await linkSampler.probe('/api/probe', {});
    expect(performance.now() - t0).toBeLessThan(1600);
    expect(v).toBeGreaterThan(2.5);
    expect(v).toBeLessThan(6);
    expect(linkSampler.mbps).toBe(v);
  });
  it('a dead link measures nothing', async () => {
    vi.stubGlobal('fetch', async () => { throw new Error('offline'); });
    expect(await linkSampler.probe('/api/probe', {})).toBeNull();
  });
  it('a refused probe measures nothing', async () => {
    vi.stubGlobal('fetch', async () => new Response(new Uint8Array(100_000), { status: 401 }));
    expect(await linkSampler.probe('/api/probe', {})).toBeNull();
  });
});

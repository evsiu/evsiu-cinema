// Play start and resume (10 Dec, Spider-Man: Brand New Day resumed on the Fire TV took ~22 s from Play to picture while Jellyfin had the
// picture ready in 1 s): the start plan no longer waits for two timed Usenet reads when the line was measured recently, and the audio
// sidecar learns the picture's init segment at Play instead of waiting (4 s per sound piece) for the player to ask for the picture first.
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { Warmer } from '../../server/src/playback/warm';
import { TranscodePrestarter } from '../../server/src/playback/play-latency';

const MB = 1024 * 1024;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe('start plan: the line measured by a resume window is the prior', () => {
  const root = mkdtempSync(join(tmpdir(), 'start-'));
  writeFileSync(join(root, 'a.mkv'), 'x');
  // a heavy 4K remux resumed mid-file: no local head, so it used to wait for the warmer's own two timed reads
  const input = { path: '/media/a.mkv', sizeBytes: 60_000 * MB, durationSec: 8000, startSec: 4000, avgMbps: 60, rClient: 900 };
  const mk = (clock: { t: number }) => {
    let hang = false;
    const w = new Warmer(
      { roots: [root], pathMap: [['/media', root]], maxJobs: 1, chunkBytes: 8 * MB, cacheMaxBytes: 50e9, ffprobe: null, binSec: 2 },
      // window reads: 8 MiB in 200 ms (~335 Mbps); the play's own reads never answer (a cold Usenet first byte)
      { now: () => clock.t, read: async (_p, _o, len) => { if (hang) await new Promise(() => undefined); clock.t += 200; return len; } },
    );
    return { w, play: () => (hang = true) };
  };

  it('a Play right after the title was focused plans at once from the window\'s measured rate', async () => {
    const clock = { t: 1_000_000 };
    const { w, play } = mk(clock);
    expect(await w.prefetchWindow('/media/a.mkv', { sizeBytes: input.sizeBytes, durationSec: input.durationSec, resumeSec: input.startSec, avgMbps: input.avgMbps })).toBeGreaterThan(0);
    play();
    void w.start('p', input);
    await sleep(20);
    const st = w.status('p')!;
    expect(st.ingestMbps).toBeGreaterThan(300);
    expect(st.plan?.mode).toBe('now');
    w.stop('p');
  });

  it('an older measurement counts at half its rate for up to 6 hours, then not at all', async () => {
    const clock = { t: 1_000_000 };
    const { w, play } = mk(clock);
    await w.prefetchWindow('/media/a.mkv', { sizeBytes: input.sizeBytes, durationSec: input.durationSec, resumeSec: input.startSec, avgMbps: input.avgMbps });
    play();
    void w.start('p', input);
    await sleep(20);
    const fresh = w.status('p')!.ingestMbps!;
    clock.t += 2 * 3600_000;
    expect(w.status('p')!.ingestMbps).toBeCloseTo(fresh / 2, 1);
    clock.t += 5 * 3600_000;
    expect(w.status('p')!.ingestMbps).toBeNull();
    w.stop('p');
  });
});

describe('prestart hands the init segment over once asking for it is safe', () => {
  const segs = Array.from({ length: 100 }, (_, i) => `#EXTINF:3,\nhls1/main/${i}.mp4?runtimeTicks=${i * 30_000_000}`).join('\n');
  const MAIN = `#EXTM3U\n#EXT-X-MAP:URI="hls1/main/-1.mp4?x=1"\n${segs}\n`;
  const fake = (order: string[]) =>
    (async (url: string) => {
      const u = new URL(url);
      order.push(u.pathname);
      if (u.pathname.endsWith('master.m3u8')) return new Response('#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1\nmain.m3u8?PlaySessionId=P\n');
      if (u.pathname.endsWith('main.m3u8')) return new Response(MAIN);
      return new Response('bytes');
    }) as unknown as typeof fetch;

  it('a resume: after the resume segment was asked for, never before (an early init request starts ffmpeg at 0:00)', async () => {
    const order: string[] = [];
    const got: string[] = [];
    const p = new TranscodePrestarter({ fetchImpl: fake(order), baseUrl: 'http://jf:8096/', authHeader: (t) => `MB ${t}` });
    const r = p.start('P', '/videos/abc/master.m3u8?PlaySessionId=P', 'tok', 120, (u) => (got.push(u), order.push('onInit')));
    expect(await r.done).toBe('started');
    await sleep(400);
    expect(got).toEqual(['http://jf:8096/videos/abc/hls1/main/-1.mp4?x=1']);
    expect(order.indexOf('onInit')).toBeGreaterThan(order.indexOf('/videos/abc/hls1/main/40.mp4'));
  });
  it('a start from 0:00 hands it over too', async () => {
    const got: string[] = [];
    const p = new TranscodePrestarter({ fetchImpl: fake([]), baseUrl: 'http://jf:8096/', authHeader: (t) => `MB ${t}` });
    await p.start('Q', '/videos/abc/master.m3u8?PlaySessionId=Q', 'tok', 0, (u) => got.push(u)).done;
    await sleep(400);
    expect(got).toHaveLength(1);
  });
});

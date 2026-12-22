// Round 11 · server-direct previews: the yt-dlp resolver (a fake yt-dlp in tests/fixtures prints local media URLs or
// fails like the real one: bot-check, unavailable, crash), strict key validation, URL expiry, the token bucket, the
// concurrency cap, in-flight dedupe, the mweb fallback, the negative cache, the ffmpeg arguments, the RAM clip LRU and
// the verified yt-dlp self-update.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { fileURLToPath } from 'node:url';
import {
  burnedSubtitles, ClipCache, clipKey, clipLook, darkFrame, darkTailSec, CLIENTS, classifyFailure, expireOf, parseWant, pickPreviewVariant, ffmpegArgs, probeKeyframe, isYouTubeKey, newerVersion, parseResolution, parseYtdlpVersion, PreviewResolver, previewStart, shaFromSums,
  TokenBucket, updateYtdlp, YtdlpBinary, ytdlpArgs,
} from '../../server/src/playback/previews';

const FAKE = fileURLToPath(new URL('../fixtures/fake-yt-dlp.mjs', import.meta.url));
let log = '';
const calls = () => (existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n').filter(Boolean) : []);
beforeEach(() => {
  log = join(mkdtempSync(join(tmpdir(), 'evsiu-ytdlp-')), 'calls.log');
  process.env.FAKE_YTDLP_LOG = log;
  process.env.FAKE_YTDLP_MEDIA = 'http://127.0.0.1:9/reel.mp4';
  delete process.env.FAKE_YTDLP_DELAY_MS;
  delete process.env.FAKE_YTDLP_EXPIRE_S;
});
afterEach(() => {
  delete process.env.FAKE_YTDLP_LOG;
  delete process.env.FAKE_YTDLP_MEDIA;
  delete process.env.FAKE_YTDLP_DELAY_MS;
  delete process.env.FAKE_YTDLP_EXPIRE_S;
});

function hasFfmpeg(): boolean {
  try {
    execFileSync('ffprobe', ['-version']);
    execFileSync('ffmpeg', ['-version']);
    return true;
  } catch {
    return false;
  }
}

describe('key validation and yt-dlp arguments', () => {
  it('only 11-character YouTube ids pass', () => {
    for (const ok of ['Official001', 'dQw4w9WgXcQ', 'a-b_c-d_e-f']) expect(isYouTubeKey(ok)).toBe(true);
    for (const bad of ['', 'short', 'Official0011', 'Official00;', '../../etc/p', 'abc def ghi', 'Official00\n', '$(reboot)xx', undefined, 42])
      expect(isYouTubeKey(bad)).toBe(false);
  });
  it('arg arrays (never a shell): tv_embedded (the whole ladder) with the avc + AAC format first, the URL last after --', () => {
    const a = ytdlpArgs('Official001', CLIENTS[0]);
    expect(a.slice(-2)).toEqual(['--', 'https://www.youtube.com/watch?v=Official001']);
    expect(a).toContain('youtube:player_client=tv_embedded');
    expect(a[a.indexOf('-f') + 1]).toBe('bv*[height<=1080][vcodec^=avc1]+ba[acodec^=mp4a]/b[height<=1080]');
    expect(a[a.indexOf('--js-runtimes') + 1]).toBe('node');
    expect(CLIENTS.map((c) => c.name)).toEqual(['tv_embedded', 'web_embedded', 'mweb']);
    expect(() => ytdlpArgs('x; rm -rf /', CLIENTS[0])).toThrow();
  });
  it('the start offset skips the studio logos: min(10 s, 10 % of the trailer)', () => {
    expect(previewStart(150)).toBe(10);
    expect(previewStart(60)).toBe(6);
    expect(previewStart(0)).toBe(10);
  });
  it('ffmpeg: copy-mux of both inputs (DASH) or one (progressive) into fragmented MP4 on stdout', () => {
    const dash = ffmpegArgs({ height: 1080, videoUrl: 'https://v', audioUrl: 'https://a', aac: true }, { 'User-Agent': 'UA', Accept: '*/*' }, 8, 60);
    expect(dash.filter((x) => x === '-i')).toHaveLength(2);
    expect(dash.join(' ')).toContain('-map 0:v:0 -map 1:a:0 -c copy -bsf:a aac_adtstoasc -bsf:v filter_units=remove_types=6 -t 60 -movflags frag_keyframe+empty_moov+default_base_moof+delay_moov -use_editlist 0 -f mp4 pipe:1');
    expect(dash[dash.indexOf('-ss') + 1]).toBe('8');
    expect(dash[dash.indexOf('-user_agent') + 1]).toBe('UA');
    expect(dash[dash.indexOf('-headers') + 1]).toBe('Accept: */*\r\n');
    const prog = ffmpegArgs({ height: 360, videoUrl: 'https://p', aac: true }, {}, 6, 60);
    expect(prog.filter((x) => x === '-i')).toHaveLength(1);
    expect(prog.join(' ')).toContain('-map 0:v:0 -map 0:a:0?');
    // an HLS trailer (ADTS AAC) must be repacked for MP4, or ffmpeg stops after the first fragment
    expect(prog[prog.indexOf('-bsf:a') + 1]).toBe('aac_adtstoasc');
    // any other audio (the Opus test reel) is copied as it is: the filter would refuse it
    expect(ffmpegArgs({ height: 360, videoUrl: 'https://p', aac: false }, {}, 6, 60)).not.toContain('-bsf:a');
    expect(ffmpegArgs({ height: 360, videoUrl: 'https://p' }, {}, 6, 60)).toContain('-bsf:a'); // cached before the field: YouTube is AAC
    // no closed captions ride along in an H.264 clip (SEI dropped); VP9 has none to drop
    expect(ffmpegArgs({ height: 2160, videoUrl: 'https://v', audioUrl: 'https://a', codec: 'vp09' }, {}, 6, 60)).not.toContain('filter_units=remove_types=6');
  });
  it('two inputs with a probed keyframe: the audio starts just before it, shifted back onto the video clock', () => {
    const a = ffmpegArgs({ height: 2160, videoUrl: 'https://v', audioUrl: 'https://a', aac: true }, {}, 17, 12, false, 16.049367);
    const ss = a.flatMap((x, i) => (x === '-ss' ? [a[i + 1]] : []));
    expect(ss).toEqual(['17', '15.9494']);
    expect(a[a.indexOf('-itsoffset') + 1]).toBe('-1.0506');
    expect(a.indexOf('-itsoffset')).toBeGreaterThan(a.indexOf('-i'));
    expect(a).toContain('copy');
    // one input: the keyframe is irrelevant
    expect(ffmpegArgs({ height: 360, videoUrl: 'https://p' }, {}, 6, 60, false, 4.2)[ffmpegArgs({ height: 360, videoUrl: 'https://p' }, {}, 6, 60, false, 4.2).indexOf('-ss') + 1]).toBe('6');
  });
  it.skipIf(!hasFfmpeg())('real ffmpeg: separate video + audio cut mid-GOP start on the same instant (10 Dec: sound ~1 s early)', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'avsync-'));
    const v = join(dir, 'v.mp4'), au = join(dir, 'a.m4a'), out = join(dir, 'o.mp4');
    execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=size=160x90:rate=24', '-t', '30', '-c:v', 'libx264', '-bf', '0', '-g', '77', '-keyint_min', '77', '-sc_threshold', '0', v]);
    execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'sine=f=440:sample_rate=44100', '-t', '30', '-c:a', 'aac', au]);
    const kf = await probeKeyframe('ffprobe', v, {}, 17, false);
    expect(kf).toBeCloseTo(16.041667, 3);
    const args = ffmpegArgs({ height: 90, videoUrl: v, audioUrl: au, aac: true }, {}, 17, 6, false, kf!).filter((x) => x !== '-rw_timeout' && x !== '10000000');
    args[args.length - 1] = out;
    execFileSync('ffmpeg', ['-y', ...args]);
    const pk = execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'packet=stream_index,pts_time', '-of', 'csv=p=0', out]).toString().trim().split('\n').map((l) => l.split(',').map(Number));
    const first = (i: number) => pk.filter((p) => p[0] === i).slice(0, 2).map((p) => p[1]);
    // the audio starts first and runs without a gap (a gap stretches its first sample: Chrome then plays the sound early)
    expect(first(1)[0]).toBeCloseTo(0, 3);
    expect(first(1)[1]).toBeLessThan(0.05);
    // the picture keeps its place on that clock: the keyframe is due ~0.1 s in (the muxer pulls that one sample to 0), so
    // the 2nd frame lands one frame later (24 fps)
    expect(first(0)[1]).toBeGreaterThan(0.1 + 1 / 24);
    expect(first(0)[1]).toBeLessThan(0.13 + 1 / 24 + 0.01);
  });
});

describe('parsing yt-dlp -j', () => {
  const exp = Math.floor(Date.now() / 1000) + 3600;
  const fmt = (itag: string, h: number | null, v: string, a: string) => ({ format_id: itag, url: `https://rr1.googlevideo.com/videoplayback?itag=${itag}&expire=${exp}&ip=1.2.3.4`, height: h, vcodec: v, acodec: a, protocol: 'https' });
  it('1080p avc + AAC, plus a 720p avc alternative (never VP9) for remote clients; expiry from expire=', () => {
    const j = { duration: 143, requested_formats: [fmt('137', 1080, 'avc1.640028', 'none'), fmt('140', null, 'none', 'mp4a.40.2')], formats: [fmt('247', 720, 'vp9', 'none'), fmt('136', 720, 'avc1.4d401f', 'none'), fmt('135', 480, 'avc1.4d401e', 'none')], http_headers: { 'User-Agent': 'UA', Bad: 'x\r\ny' } };
    const r = parseResolution('Official001', 'web_embedded', `[debug] noise\n${JSON.stringify(j)}\n`)!;
    expect(r.variants.map((v) => v.height)).toEqual([1080, 720]);
    expect(r.variants[1].videoUrl).toContain('itag=136');
    expect(r.variants[1].audioUrl).toContain('itag=140');
    expect(r.variants.map((v) => v.aac)).toEqual([true, true]);
    expect(r.durationSec).toBe(143);
    expect(r.expiresAt).toBe(exp * 1000);
    expect(r.headers).toEqual({ 'User-Agent': 'UA' });
  });
  it('mweb: one progressive format (itag 18)', () => {
    const r = parseResolution('Official001', 'mweb', JSON.stringify({ duration: 90, ...fmt('18', 360, 'avc1.42001E', 'mp4a.40.2') }))!;
    expect(r.variants).toEqual([{ height: 360, videoUrl: expect.stringContaining('itag=18'), aac: true }]);
  });
  it('rejects garbage, non-http URLs and > 1080p', () => {
    expect(parseResolution('k', 'c', 'not json')).toBeNull();
    expect(parseResolution('k', 'c', JSON.stringify({ url: 'file:///etc/passwd', height: 360 }))).toBeNull();
    expect(parseResolution('k', 'c', JSON.stringify({ url: 'https://x/y', height: 2160 }))).toBeNull();
  });
  it('expire= in the query or the path', () => {
    expect(expireOf('https://x/videoplayback?a=1&expire=1760000000&b=2')).toBe(1760000000_000);
    expect(expireOf('https://x/videoplayback/expire/1760000000/ip/1.2.3.4')).toBe(1760000000_000);
    expect(expireOf('https://x/?notexpire=1')).toBeUndefined();
  });
  it('classifies failures', () => {
    expect(classifyFailure('ERROR: [youtube] x: Sign in to confirm you’re not a bot.')).toBe('bot');
    expect(classifyFailure('ERROR: [youtube] x: Video unavailable')).toBe('unavailable');
    expect(classifyFailure('ERROR: [youtube] x: Sign in to confirm your age')).toBe('unavailable');
    expect(classifyFailure('ERROR: something odd')).toBe('error');
  });
});

describe('PreviewResolver (fake yt-dlp)', () => {
  it('resolves 1080p + 720p URLs; concurrent asks for one key share one run', async () => {
    const r = new PreviewResolver({ bin: () => FAKE });
    const [a, b] = await Promise.all([r.resolve('Official001'), r.resolve('Official001')]);
    expect(a).toBe(b);
    expect(a!.client).toBe('tv_embedded');
    expect(a!.variants.map((v) => v.height)).toEqual([1080, 720]);
    expect(calls()).toEqual(['tv_embedded Official001']);
    expect(r.state('Official001')).toBe('ready');
    await r.resolve('Official001'); // cached: no new run
    expect(calls()).toHaveLength(1);
  });
  it('tv_embedded and web_embedded bot-checked → mweb 360p', async () => {
    const r = new PreviewResolver({ bin: () => FAKE });
    const x = await r.resolve('MwebOnly001');
    expect(x!.client).toBe('mweb');
    expect(x!.variants).toHaveLength(1);
    expect(x!.variants[0].height).toBe(360);
    expect(calls()).toEqual(['tv_embedded MwebOnly001', 'web_embedded MwebOnly001', 'mweb MwebOnly001']);
  });
  it('bot-check / unavailable everywhere → null, negative-cached for 1 h (no new yt-dlp runs)', async () => {
    let now = Date.now();
    const r = new PreviewResolver({ bin: () => FAKE, now: () => now });
    expect(await r.resolve('BotCheck001')).toBeNull();
    expect(await r.resolve('GoneGone001')).toBeNull();
    expect(r.failed('BotCheck001')).toBe('bot');
    expect(r.failed('GoneGone001')).toBe('unavailable');
    const n = calls().length;
    expect(n).toBe(6); // three clients each
    expect(await r.resolve('BotCheck001')).toBeNull();
    expect(calls()).toHaveLength(n);
    now += 61 * 60_000;
    expect(r.state('BotCheck001')).toBe('idle');
    await r.resolve('BotCheck001');
    expect(calls()).toHaveLength(n + 3);
    expect(r.health().failures.bot).toBe(2);
    expect(r.health().lastError).toMatch(/^bot: ERROR/);
  });
  it('refused by tv_embedded → web_embedded answers with 1080p', async () => {
    const r = new PreviewResolver({ bin: () => FAKE });
    const x = await r.resolve('WebonlyKey1');
    expect(x!.client).toBe('web_embedded');
    expect(x!.variants[0].height).toBe(1080);
    expect(calls()).toEqual(['tv_embedded WebonlyKey1', 'web_embedded WebonlyKey1']);
  });
  it('a DRM video (tv_embedded lists encrypted rungs, its URLs refused ffmpeg on the NAS) → web_embedded answers first', async () => {
    const r = new PreviewResolver({ bin: () => FAKE });
    const x = await r.resolve('DrmTrailer1');
    expect(x!.client).toBe('web_embedded');
    expect(x!.variants.map((v) => v.height)).toEqual([1080]);
    expect(calls()).toEqual(['tv_embedded DrmTrailer1', 'web_embedded DrmTrailer1']);
  });
  it('a trailer that exists only in 360p is kept as the last resort (after every client was tried)', async () => {
    const r = new PreviewResolver({ bin: () => FAKE });
    const x = await r.resolve('LowResKey01');
    expect(x).not.toBeNull();
    expect(x!.variants[0].height).toBe(360);
    expect(r.state('LowResKey01')).toBe('ready');
    expect(calls().map((c) => c.split(' ')[0])).toEqual(['tv_embedded', 'web_embedded', 'mweb']);
  });
  it('a high ask without a token waits for a refill that is near instead of being dropped', async () => {
    const r = new PreviewResolver({ bin: () => FAKE, perHour: 3600 }); // burst 1080, refill 2520 / h ≈ 1.4 s a token
    const bucket = (r as unknown as { bucket: TokenBucket }).bucket;
    while (bucket.take()) { /* drain */ }
    const t0 = Date.now();
    const x = await r.resolve('WaitForTok1', 'high');
    expect(x).not.toBeNull();
    expect(Date.now() - t0).toBeGreaterThan(300);
    expect(r.health().failures.limited ?? 0).toBe(0);
  });
  it('a crash is retried after 5 min, not 1 h', async () => {
    let now = Date.now();
    const r = new PreviewResolver({ bin: () => FAKE, now: () => now });
    expect(await r.resolve('CrashCrash1')).toBeNull();
    expect(r.failed('CrashCrash1')).toBe('error');
    now += 5 * 60_000 + 1;
    expect(r.failed('CrashCrash1')).toBeUndefined();
  });
  it('cached until expire − 10 min, then resolved again', async () => {
    process.env.FAKE_YTDLP_EXPIRE_S = String(30 * 60); // URLs valid 30 min
    let now = Date.now();
    const r = new PreviewResolver({ bin: () => FAKE, now: () => now });
    const x = (await r.resolve('Official001'))!;
    expect(Math.abs(x.expiresAt - (Date.now() + 30 * 60_000))).toBeLessThan(5000);
    now += 19 * 60_000;
    expect(r.get('Official001')).toBe(x);
    now += 2 * 60_000; // 21 min: inside the 10-min margin
    expect(r.get('Official001')).toBeUndefined();
    expect(r.state('Official001')).toBe('idle');
    await r.resolve('Official001');
    expect(calls()).toHaveLength(2);
  });
  it('never more than 3 yt-dlp runs at once', async () => {
    process.env.FAKE_YTDLP_DELAY_MS = '300';
    const r = new PreviewResolver({ bin: () => FAKE });
    const keys = ['Concurrent1', 'Concurrent2', 'Concurrent3', 'Concurrent4', 'Concurrent5'];
    const t0 = Date.now();
    const out = await Promise.all(keys.map((k) => r.resolve(k)));
    expect(out.every((x) => x && x.variants.length === 2)).toBe(true);
    expect(r.health().maxRunning).toBe(3);
    // 5 runs of ≥ 300 ms, 3 at a time: at least 2 rounds
    expect(Date.now() - t0).toBeGreaterThanOrEqual(600);
  });
  it('token bucket: ≤ 120 / hour (36 at once, 84 / h refill); interactive asks beyond it get null at once', async () => {
    let now = 0;
    const b = new TokenBucket(120, () => now);
    let n = 0;
    while (b.take()) n++;
    expect(n).toBe(36);
    now += 15 * 60_000; // a quarter hour refills 21
    n = 0;
    while (b.take()) n++;
    expect(n).toBe(21);
    // over a full hour from empty: 84 more, so any hour sees ≤ 120
    now += 60 * 60_000;
    n = 0;
    while (b.take()) n++;
    expect(n).toBe(36); // capped at the burst
    const r = new PreviewResolver({ bin: () => FAKE, perHour: 3 }); // burst 1
    expect(await r.resolve('RateLimit01')).not.toBeNull();
    expect(await r.resolve('RateLimit02')).toBeNull();
    expect(r.health().failures.limited).toBe(1);
    expect(calls()).toHaveLength(1);
  });
  it('background (low) jobs keep a reserve for people hovering and queue behind them', async () => {
    const r = new PreviewResolver({ bin: () => FAKE, perHour: 20, maxConcurrent: 5 }); // burst 6, reserve 2 for low
    const low = ['LowPrio0001', 'LowPrio0002', 'LowPrio0003', 'LowPrio0004', 'LowPrio0005'].map((k) => r.resolve(k, 'low'));
    await new Promise((res) => setTimeout(res, 50));
    // 4 low jobs may run (6 tokens − 2 reserve); the 5th waits for a refill — a high ask still gets the reserve
    const high = await r.resolve('HighPrio001', 'high');
    expect(high).not.toBeNull();
    await Promise.all(low.slice(0, 4));
    expect(r.state('LowPrio0005')).toBe('pending');
    expect(calls().filter((c) => c.includes('LowPrio'))).toHaveLength(4);
  });
  it('a high ask for a queued background key moves it up', async () => {
    process.env.FAKE_YTDLP_DELAY_MS = '200';
    const r = new PreviewResolver({ bin: () => FAKE, maxConcurrent: 1 });
    const a = r.resolve('Background1', 'low');
    const b = r.resolve('Background2', 'low');
    const c = r.resolve('Background3', 'low');
    const urgent = r.resolve('Background3', 'high');
    expect(urgent).toBe(c);
    await Promise.all([a, b, c]);
    expect(calls().map((x) => x.split(' ')[1])).toEqual(['Background1', 'Background3', 'Background2']);
  });
  it('rejects a bad key without running anything', async () => {
    const r = new PreviewResolver({ bin: () => FAKE });
    await expect(r.resolve('../etc/pass')).rejects.toThrow('bad YouTube key');
    expect(calls()).toHaveLength(0);
  });
});

describe('the quality ladder (10 Dec: 1080p H.264 at ~1.6 Mbit/s everywhere was soft and blocky)', () => {
  const exp = Math.floor(Date.now() / 1000) + 3600;
  const f = (id: string, h: number | null, v: string, a: string, proto: string, tbr: number, fps = 24) => ({ format_id: id, url: `https://rr1.googlevideo.com/videoplayback?itag=${id}&expire=${exp}`, height: h, vcodec: v, acodec: a, protocol: proto, tbr, fps });
  // tv_embedded's list for a 4K trailer as the NAS saw it (Clayface, 10 Dec 2026), trimmed
  const formats = [
    f('140', null, 'none', 'mp4a.40.2', 'https', 129), f('251', null, 'none', 'opus', 'https', 122),
    f('401', 2160, 'av01.0.12M.08', 'none', 'https', 3595), f('625', 2160, 'vp09.00.51.08', 'none', 'm3u8_native', 17801), f('313', 2160, 'vp9', 'none', 'https', 9599),
    f('620', 1440, 'vp09.00.50.08', 'none', 'm3u8_native', 5356), f('271', 1440, 'vp9', 'none', 'https', 2196),
    f('270', 1080, 'avc1.640028', 'none', 'm3u8_native', 2676), f('137', 1080, 'avc1.640028', 'none', 'https', 1437), f('614', 1080, 'vp09.00.40.08', 'none', 'm3u8_native', 1809),
    f('232', 720, 'avc1.4D401F', 'none', 'm3u8_native', 1175), f('136', 720, 'avc1.4D401F', 'none', 'https', 396), f('609', 720, 'vp09.00.31.08', 'none', 'm3u8_native', 1070),
    f('231', 480, 'avc1.4D401E', 'none', 'm3u8_native', 592),
  ];
  const j = { duration: 120, requested_formats: [formats[8], formats[0]], formats, http_headers: {} };
  const r = parseResolution('Clayface001', 'tv_embedded', JSON.stringify(j))!;
  const id = (v: { videoUrl: string }) => /itag=(\d+)/.exec(v.videoUrl)![1];
  it('H.264 to 1080p and VP9 to 2160p, the HLS copy first (DASH muxes at real time), never AV1 or WebM VP9; all with the AAC audio', () => {
    expect(r.variants.map((v) => `${v.codec}${v.height}:${id(v)}`)).toEqual(['vp092160:625', 'vp091440:620', 'avc11080:270', 'vp091080:614', 'avc1720:232', 'vp09720:609']);
    expect(r.variants.every((v) => v.audioUrl?.includes('itag=140') && v.aac === true)).toBe(true);
  });
  it('a 1080p desktop (the app asks 1350: 1.25x for the letterbox zoom) with VP9 in hardware gets 1440p VP9; without VP9 the 1080p H.264 HLS; a TV (asks 1080 flat) 1080p', () => {
    expect(id(pickPreviewVariant(r.variants, 2160, { need: 1350, vp9: 2160 }))).toBe('620');
    expect(id(pickPreviewVariant(r.variants, 2160, { need: 1350, vp9: 0 }))).toBe('270');
    expect(pickPreviewVariant(r.variants, 2160, { need: 1080, vp9: 2160 }).height).toBe(1080);
  });
  it('a 4K screen gets 2160p VP9; a device that decodes VP9 only to 1440 gets 1440', () => {
    expect(id(pickPreviewVariant(r.variants, 2160, { need: 2160, vp9: 2160 }))).toBe('625');
    expect(id(pickPreviewVariant(r.variants, 2160, { need: 2160, vp9: 1440 }))).toBe('620');
  });
  it('a small tile panel gets 720p; a remote link stays within its cap', () => {
    expect(pickPreviewVariant(r.variants, 2160, { need: 540, vp9: 2160 }).height).toBe(720);
    expect(pickPreviewVariant(r.variants, 720, { need: 2160, vp9: 2160 }).height).toBe(720);
  });
  it('at one height VP9 only when it carries more picture (Premium 1080p VP9 yes, a thin VP9 rung no)', () => {
    const vs = [
      { height: 1080, videoUrl: 'https://x/?itag=270', codec: 'avc1' as const, tbr: 4495 },
      { height: 1080, videoUrl: 'https://x/?itag=616', codec: 'vp09' as const, tbr: 3856 },
    ];
    expect(id(pickPreviewVariant(vs, 1080, { need: 1080, vp9: 1080 }))).toBe('616');
    expect(id(pickPreviewVariant([vs[0]!, { ...vs[1]!, tbr: 1809 }], 1080, { need: 1080, vp9: 1080 }))).toBe('270');
  });
  it('an older app (no h / v) keeps 1080p H.264; the asks are bounded', () => {
    expect(parseWant({})).toEqual({ need: 1080, vp9: 0 });
    expect(parseWant({ h: '1220', v: '2160' })).toEqual({ need: 1220, vp9: 2160 });
    // a Fire TV page loaded before the app's own rule still asks 4320 + VP9 2160: the server answers 1080 H.264 anyway
    const ft = 'Mozilla/5.0 (Linux; Android 11; AFTKRT Build/RS8186.3977N; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/152.0';
    expect(parseWant({ h: '4320', v: '2160' }, ft)).toEqual({ need: 1080, vp9: 0, frameless: true });
    expect(parseWant({ h: '2160', v: '2160', n: '1' }, ft)).toEqual({ need: 2160, vp9: 2160, native: true, frameless: true }); // the app's native preview player
    expect(parseWant({ h: '1220', v: '2160' }, 'Mozilla/5.0 (Windows NT 10.0) Chrome/158.0 Safari/537.36')).toEqual({ need: 1220, vp9: 2160 });
    expect(parseWant({ h: '99999', v: '-5' })).toEqual({ need: 4320, vp9: 0 });
    expect(parseWant({ h: 'x', v: 'y' })).toEqual({ need: 1080, vp9: 0 });
    expect(id(pickPreviewVariant(r.variants, 1080, parseWant({})))).toBe('270');
  });
  it('RAM keys: H.264 keeps key:height, VP9 is its own clip', () => {
    expect(clipKey('Clayface001', r.variants[2]!)).toBe('Clayface001:1080');
    expect(clipKey('Clayface001', r.variants[0]!)).toBe('Clayface001:vp09-2160');
  });
  it('encrypted HLS rungs (has_drm true / "maybe": FairPlay skd:// keys ffmpeg cannot open) are never used: the DASH copy instead', () => {
    const drm = (x: ReturnType<typeof f>) => ({ ...x, has_drm: 'maybe' });
    const fs2 = [f('140', null, 'none', 'mp4a.40.2', 'https', 129), drm(f('292', 1080, 'avc1.640028', 'none', 'm3u8_native', 8589)), drm(f('270', 1080, 'avc1.640028', 'none', 'm3u8_native', 4734)), { ...f('137', 1080, 'avc1.640028', 'none', 'https', 3983), has_drm: false }, drm(f('289', 720, 'avc1.4D401F', 'none', 'm3u8_native', 6219)), f('136', 720, 'avc1.4D401F', 'none', 'https', 2098)];
    const x = parseResolution('RawTrailer1', 'tv_embedded', JSON.stringify({ duration: 45, requested_formats: [fs2[3], fs2[0]], formats: fs2 }))!;
    expect(x.variants.map((v) => `${v.height}:${id(v)}`)).toEqual(['1080:137', '720:136']);
  });
  it('web_embedded (muxed HLS 1080p, audio inside) stays one progressive variant', () => {
    const w = parseResolution('Web00000001', 'web_embedded', JSON.stringify({ duration: 90, format_id: '96', url: 'https://manifest.googlevideo.com/x.m3u8', height: 1080, vcodec: 'avc1.640028', acodec: 'mp4a.40.2', protocol: 'm3u8_native', formats: [] }))!;
    expect(w.variants).toHaveLength(1);
    expect(pickPreviewVariant(w.variants, 1080, { need: 2160, vp9: 2160 }).height).toBe(1080);
  });
});

describe('RAM clip cache', () => {
  it('LRU by bytes; never stores a clip larger than the cache', () => {
    const c = new ClipCache(100);
    const clip = (n: number) => ({ body: Buffer.alloc(n), height: 1080, startSec: 10, at: 0 });
    c.set('a', clip(40));
    c.set('b', clip(40));
    c.get('a'); // a is now the most recent
    c.set('c', clip(40)); // evicts b
    expect(c.get('b')).toBeUndefined();
    expect(c.get('a')).toBeDefined();
    expect(c.usedBytes).toBe(80);
    c.set('huge', clip(101));
    expect(c.get('huge')).toBeUndefined();
    c.delete('a');
    expect(c.size).toBe(1);
  });
});

describe('yt-dlp binary and the verified self-update', () => {
  it('versions compare as dates (with the .N hotfix suffix)', () => {
    expect(parseYtdlpVersion('2026.08.19')).toEqual([2026, 8, 19, 0]);
    expect(parseYtdlpVersion('nightly')).toBeNull();
    expect(newerVersion('2026.09.01', '2026.08.19')).toBe(true);
    expect(newerVersion('2026.08.19.1', '2026.08.19')).toBe(true);
    expect(newerVersion('2026.08.19', '2026.08.19')).toBe(false);
    expect(newerVersion('2026.08.19', 'garbage')).toBe(true);
    expect(newerVersion('garbage', '2026.08.19')).toBe(false);
  });
  it('reads a SHA2-256SUMS file', () => {
    const sums = 'f3dec9cfeaf304cec98290fe41c6ad465d4b747d302473559643e7af24929722  yt-dlp_musllinux\nabc  yt-dlp\n17b164c4d258be92bb1ad146cb7c336b783aedb380814aabbcb7d52937f77e57  yt-dlp_musllinux_aarch64\n';
    expect(shaFromSums(sums, 'yt-dlp_musllinux')).toBe('f3dec9cfeaf304cec98290fe41c6ad465d4b747d302473559643e7af24929722');
    expect(shaFromSums(sums, 'yt-dlp_linux')).toBeNull();
  });

  const script = (v: string) => Buffer.from(`#!/usr/bin/env node\nprocess.stdout.write('${v}\\n')\n`);
  const fakeGithub = (o: { tag: string; body: Buffer; sha?: string; apiDown?: boolean }) => {
    const seen: string[] = [];
    const f = (async (url: string | URL) => {
      const u = String(url);
      seen.push(u);
      if (u.startsWith('https://api.github.com/')) {
        if (o.apiDown) return new Response('rate limited', { status: 403 });
        return Response.json({ tag_name: o.tag, assets: [{ name: 'yt-dlp_musllinux', browser_download_url: `https://github.com/yt-dlp/yt-dlp/releases/download/${o.tag}/yt-dlp_musllinux` }, { name: 'SHA2-256SUMS', browser_download_url: `https://github.com/yt-dlp/yt-dlp/releases/download/${o.tag}/SHA2-256SUMS` }] });
      }
      if (u === 'https://github.com/yt-dlp/yt-dlp/releases/latest/download/SHA2-256SUMS') {
        const r = new Response('x');
        Object.defineProperty(r, 'url', { value: `https://github.com/yt-dlp/yt-dlp/releases/download/${o.tag}/SHA2-256SUMS` });
        return r;
      }
      if (u.endsWith('/SHA2-256SUMS')) return new Response(`${o.sha ?? createHash('sha256').update(o.body).digest('hex')}  yt-dlp_musllinux\n0000  yt-dlp\n`);
      if (u.endsWith('/yt-dlp_musllinux')) return new Response(new Uint8Array(o.body));
      return new Response('nope', { status: 404 });
    }) as typeof fetch;
    return { f, seen };
  };

  it('downloads, verifies the SHA-256 and installs a newer release (755); the newer binary is then used', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'evsiu-bin-'));
    const dest = join(dir, 'bin', 'yt-dlp');
    const { f } = fakeGithub({ tag: '2026.09.30', body: script('2026.09.30') });
    const r = await updateYtdlp({ dest, currentVersion: '2026.08.19', fetchImpl: f, asset: 'yt-dlp_musllinux' });
    expect(r).toEqual({ ok: true, version: '2026.09.30' });
    expect(statSync(dest).mode & 0o777).toBe(0o755);
    const base = join(dir, 'base');
    writeFileSync(base, script('2026.08.19'), { mode: 0o755 });
    const b = new YtdlpBinary(base, dest);
    expect(await b.refresh()).toBe(dest);
    expect(b.version).toBe('2026.09.30');
    // an older cached one never wins over the image's
    const old = join(dir, 'old');
    writeFileSync(old, script('2026.01.01'), { mode: 0o755 });
    const c = new YtdlpBinary(base, old);
    expect(await c.refresh()).toBe(base);
  });
  it('a checksum mismatch installs nothing', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'evsiu-bin-'));
    const dest = join(dir, 'bin', 'yt-dlp');
    const { f } = fakeGithub({ tag: '2026.09.30', body: script('2026.09.30'), sha: '0'.repeat(64) });
    const r = await updateYtdlp({ dest, currentVersion: '2026.08.19', fetchImpl: f, asset: 'yt-dlp_musllinux' });
    expect(r.ok).toBe(false);
    expect(r.error).toMatch(/checksum mismatch/);
    expect(existsSync(dest)).toBe(false);
    expect(existsSync(`${dest}.new`)).toBe(false);
  });
  it('up to date → nothing downloaded; API rate-limited → the release redirect gives the tag', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'evsiu-bin-'));
    const a = fakeGithub({ tag: '2026.08.19', body: script('2026.08.19') });
    expect(await updateYtdlp({ dest: join(dir, 'y'), currentVersion: '2026.08.19', fetchImpl: a.f, asset: 'yt-dlp_musllinux' })).toMatchObject({ ok: true, skipped: expect.stringContaining('up to date') });
    expect(a.seen.some((u) => u.endsWith('/yt-dlp_musllinux'))).toBe(false);
    const b = fakeGithub({ tag: '2026.10.02', body: script('2026.10.02'), apiDown: true });
    expect(await updateYtdlp({ dest: join(dir, 'z'), currentVersion: '2026.08.19', fetchImpl: b.f, asset: 'yt-dlp_musllinux' })).toEqual({ ok: true, version: '2026.10.02' });
  });
  it('a binary that does not run here is not installed', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'evsiu-bin-'));
    const dest = join(dir, 'bin', 'yt-dlp');
    const { f } = fakeGithub({ tag: '2026.09.30', body: Buffer.from('\x7fELF not really') });
    const r = await updateYtdlp({ dest, currentVersion: '2026.08.19', fetchImpl: f, asset: 'yt-dlp_musllinux' });
    expect(r.ok).toBe(false);
    expect(existsSync(dest)).toBe(false);
  });
});

describe('a mux that dies part-way', () => {
  it('is answered from memory for 10 min (the client takes the YouTube fallback) instead of a new ffmpeg per ask; a dead-URL failure resolves again', async () => {
    const { PreviewService } = await import('../../server/src/playback/previews');
    const svc = new PreviewService({ bin: 'yt-dlp', cachedBin: '/tmp/none/bin/yt-dlp', ffmpeg: 'ffmpeg', ramBytes: 1 << 20, maxMuxes: 1, maxResolves: 1, perHour: 1, autoUpdate: false, clipSec: 60, enabled: true }, { trailer: async () => undefined } as never);
    const fail = (svc.muxer as unknown as { onFail: (ck: string, e: Error, bytes: number) => void }).onFail;
    const t0 = Date.now();
    fail('oMeVvhr7GZw:1080', new Error('Malformed AAC bitstream'), 55_007);
    expect(svc.failedRecently('oMeVvhr7GZw:1080', t0 + 60_000)).toBe(true);
    expect(svc.failedRecently('oMeVvhr7GZw:720', t0 + 60_000)).toBe(false);
    expect(svc.failedRecently('oMeVvhr7GZw:1080', t0 + 10 * 60_000 + 1)).toBe(false);
    fail('Dr060OLTodE:1080', new Error('403'), 0); // nothing came out: expired URLs, the next ask resolves again
    expect(svc.failedRecently('Dr060OLTodE:1080')).toBe(false);
  });
});

describe('where the picture ends (the trailer\'s closing black / title card)', () => {
  const frame = (luma: number, lit = 0) => {
    const px = new Uint8Array(32 * 18).fill(luma);
    for (let i = 0; i < lit; i++) px[i * 7] = 220; // a logo / date on black: a few bright pixels
    return px;
  };
  it('black and a title card on black are dark; a night scene is not', () => {
    expect(darkFrame(frame(0))).toBe(true);
    expect(darkFrame(frame(4, 30))).toBe(true);
    expect(darkFrame(frame(30))).toBe(false);
    expect(darkFrame(frame(12, 120))).toBe(false);
  });
  it('a dim frame is a closing slate only while it holds still; dark-graded footage that moves never is', () => {
    // dim, like The Body's last 15 s (mean ~18, most pixels under 32) or a Prime title slate (mean 17.6)
    const dim = (seed: number) => {
      const px = new Uint8Array(32 * 18);
      let x = seed;
      for (let i = 0; i < px.length; i++) {
        x = (x * 1103515245 + 12345) >>> 0;
        px[i] = i % 9 === 0 ? 60 + (x % 40) : 8 + (x % 16);
      }
      return px;
    };
    const a = dim(1);
    expect(darkFrame(a)).toBe(false); // no frame before it: not known to be still
    expect(darkFrame(a, a.slice())).toBe(true); // a frozen slate
    expect(darkFrame(dim(2), a)).toBe(false); // a moving dark scene
    expect(darkFrame(frame(0), dim(3))).toBe(true); // black is black, moving or not
  });
  it('the dark tail starts at its first dark frame; a short cut to black mid-clip never counts', () => {
    const D = true, P = false;
    // 3 s of picture, a 0.3 s cut to black, 3 s of picture, then 1.5 s of black with a 0.2 s flash inside
    const seq = [...Array(30).fill(P), ...Array(3).fill(D), ...Array(30).fill(P), ...Array(7).fill(D), P, P, ...Array(6).fill(D)];
    expect(darkTailSec(seq)).toBeCloseTo(1.5, 5);
    expect(darkTailSec([...Array(30).fill(P), D, D, D, P, P, P, P, P, P, P])).toBeUndefined(); // ends on picture
    expect(darkTailSec([...Array(30).fill(P), D, D, D])).toBeUndefined(); // under half a second
  });
  it.skipIf(!hasFfmpeg())('real ffmpeg: a 20 s clip ending in 2 s of black ends its picture at 20 s; burned-in text is found', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'evsiu-tail-'));
    const f = join(dir, 'c.mp4');
    execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc2=size=320x180:rate=24:duration=20', '-f', 'lavfi', '-i', 'color=black:size=320x180:rate=24:duration=2',
      '-filter_complex', '[0:v][1:v]concat=n=2:v=1:a=0[v]', '-map', '[v]', '-c:v', 'libx264', '-g', '48', '-preset', 'ultrafast', '-movflags', 'frag_keyframe+empty_moov+default_base_moof', '-f', 'mp4', f]);
    const e = await clipLook('ffmpeg', readFileSync(f));
    expect(e?.lengthSec).toBeGreaterThan(21.8);
    expect(e?.endSec).toBeGreaterThan(19.8);
    expect(e?.endSec).toBeLessThan(20.2);
    expect(e?.subtitles).toBe(false);
    const plain = join(dir, 'p.mp4');
    execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc2=size=320x180:rate=24:duration=8', '-c:v', 'libx264', '-preset', 'ultrafast', '-movflags', 'frag_keyframe+empty_moov+default_base_moof', '-f', 'mp4', plain]);
    const q = await clipLook('ffmpeg', readFileSync(plain));
    expect(q?.endSec).toBe(q?.lengthSec);
  });
});

describe('preview sound on every engine', () => {
  // the Zidoo's app and Firefox (Gecko) drop a sound track whose header lacks its decoder settings; Chromium guesses them (22 Dec 2026)
  it.skipIf(!hasFfmpeg())('an HLS trailer (ADTS sound) comes out with the sound settings in its header, on the same clock', () => {
    const dir = mkdtempSync(join(tmpdir(), 'evsiu-adts-'));
    const ts = join(dir, 'in.ts');
    execFileSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc2=size=320x180:rate=24:duration=12', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=12', '-c:v', 'libx264', '-preset', 'ultrafast', '-g', '24', '-bf', '0', '-c:a', 'aac', ts]);
    const args = ffmpegArgs({ height: 720, videoUrl: ts, aac: true }, {}, 4, 5, false);
    args.splice(args.indexOf('-rw_timeout'), 2); // a file has no such option
    const clip = join(dir, 'clip.mp4');
    writeFileSync(clip, execFileSync('ffmpeg', args, { maxBuffer: 64 * 1024 * 1024 }));
    const streams = (JSON.parse(execFileSync('ffprobe', ['-v', 'error', '-show_streams', '-of', 'json', clip], { encoding: 'utf8' })) as { streams: { codec_type: string; extradata_size?: number; start_time: string }[] }).streams;
    const audio = streams.find((x) => x.codec_type === 'audio')!;
    const video = streams.find((x) => x.codec_type === 'video')!;
    expect(audio.extradata_size ?? 0).toBeGreaterThan(0);
    expect(Math.abs(Number(audio.start_time) - Number(video.start_time))).toBeLessThan(0.3);
  });
});

describe('burned-in subtitles', () => {
  const W = 320, H = 180;
  /** a letterboxed frame (bars 23 px), mid-grey picture with a little texture; `sub`: a white line with a black outline, centred near the bottom */
  const frame = (sub: boolean, lights = false) => {
    const f = new Uint8Array(W * H);
    for (let y = 23; y < H - 23; y++) for (let x = 0; x < W; x++) f[y * W + x] = 90 + ((x * 7 + y * 3) % 20);
    if (sub) for (let y = 128; y < 133; y++) for (let x = 120; x < 200; x++) f[y * W + x] = x % 4 === 0 ? 240 : x % 4 === 2 ? 20 : 120;
    // fairy lights scattered across the whole band (not a centred block)
    if (lights) for (const [x, y] of [[40, 120], [60, 140], [260, 125], [280, 145], [150, 150], [100, 118], [220, 150]] as const) for (let d = 0; d < 3; d++) (f[y * W + x + d] = 250), (f[y * W + x + d + 2] = 30);
    return f;
  };
  it('a centred outlined line in many frames is subtitles; scattered lights or a rare caption are not', () => {
    expect(burnedSubtitles(Array.from({ length: 60 }, (_, i) => frame(i % 3 === 0)))).toBe(true);
    expect(burnedSubtitles(Array.from({ length: 60 }, () => frame(false, true)))).toBe(false);
    expect(burnedSubtitles(Array.from({ length: 60 }, (_, i) => frame(i === 10 || i === 30)))).toBe(false);
  });
});

describe('a trailer with burned-in subtitles', () => {
  it('the title\'s next video without them plays; when every one has them, none does (the artwork stays)', async () => {
    const { PreviewService } = await import('../../server/src/playback/previews');
    const main = 'PEVkJHLq4rQ', teaser = 'Lyztl-xEeFM', clip = 'IptNi9dbf14';
    const svc = new PreviewService({ bin: 'yt-dlp', cachedBin: join(mkdtempSync(join(tmpdir(), 'evsiu-looks-')), 'bin', 'yt-dlp'), ffmpeg: 'ffmpeg', ramBytes: 1 << 20, maxMuxes: 1, maxResolves: 1, perHour: 1, autoUpdate: false, clipSec: 60, enabled: true },
      { trailer: async () => ({ trailer: { kind: 'youtube', key: main, alts: [teaser, clip] } }) } as never);
    const s = { profile: { isKids: false } } as never;
    expect(await svc.trailerOf(s, 'movie', 'tmdb-movie-1')).toEqual({ kind: 'youtube', key: main });
    svc.looks.set(main, { lengthSec: 60, endSec: 60, subtitles: true });
    expect(await svc.trailerOf(s, 'movie', 'tmdb-movie-1')).toEqual({ kind: 'youtube', key: teaser });
    svc.looks.set(teaser, { lengthSec: 45, endSec: 33, subtitles: true });
    expect(await svc.trailerOf(s, 'movie', 'tmdb-movie-1')).toEqual({ kind: 'youtube', key: clip });
    svc.looks.set(clip, { lengthSec: 60, endSec: 60, subtitles: true });
    expect(await svc.trailerOf(s, 'movie', 'tmdb-movie-1')).toEqual({ kind: 'none' });
  });
});

describe('the sharpest Trailer of a title', () => {
  it('a 4K peer Trailer replaces a 1080p one once resolved; unresolved peers are resolved in the background', async () => {
    const { PreviewService } = await import('../../server/src/playback/previews');
    const main = '8TZMtslA3UY', fin = 'P3uI5sLosKU', neu = '62bIsvRcPv0';
    const svc = new PreviewService({ bin: 'yt-dlp', cachedBin: join(mkdtempSync(join(tmpdir(), 'evsiu-peers-')), 'bin', 'yt-dlp'), ffmpeg: 'ffmpeg', ramBytes: 1 << 20, maxMuxes: 1, maxResolves: 1, perHour: 1, autoUpdate: false, clipSec: 60, enabled: true },
      { trailer: async () => ({ trailer: { kind: 'youtube', key: main, alts: [fin, neu], peers: [fin, neu] } }) } as never);
    const asked: string[] = [];
    const cache = (svc.resolver as unknown as { cache: Map<string, unknown> }).cache;
    (svc.resolver as unknown as { resolve: (k: string) => Promise<null> }).resolve = async (k: string) => (asked.push(k), null);
    const put = (key: string, h: number) => cache.set(key, { key, client: 'tv_embedded', durationSec: 150, expiresAt: Date.now() + 3600_000, variants: [{ height: h, videoUrl: 'http://x/v' }] });
    const s = { profile: { isKids: false } } as never;
    put(main, 1080);
    expect(await svc.trailerOf(s, 'movie', 'tmdb-movie-1')).toEqual({ kind: 'youtube', key: main });
    expect(asked).toEqual([fin, neu]);
    put(neu, 2160);
    expect(await svc.trailerOf(s, 'movie', 'tmdb-movie-1')).toEqual({ kind: 'youtube', key: neu });
    // its resolution expires (YouTube links do): the pick stays, and it is resolved again in the background
    cache.delete(neu);
    cache.delete(main);
    asked.length = 0;
    expect(await svc.trailerOf(s, 'movie', 'tmdb-movie-1')).toEqual({ kind: 'youtube', key: neu });
    expect(asked).toContain(neu);
    put(main, 1080);
    put(neu, 2160);
    svc.looks.set(neu, { lengthSec: 60, endSec: 60, subtitles: true }); // a subtitled 4K one is skipped
    expect(await svc.trailerOf(s, 'movie', 'tmdb-movie-1')).toEqual({ kind: 'youtube', key: main });
  });
});

describe('pickTrailer: the main trailer, stable, and only its own uploads as peers', () => {
  const v = (key: string, type: string, name = '', extra: Record<string, unknown> = {}) => ({ key, type, name, site: 'YouTube', size: 1080, ...extra });
  it('lists only other uploads of the chosen trailer as peers (a different trailer is never swapped in for being sharper)', async () => {
    const { pickTrailer } = await import('../../server/src/catalog/map');
    const r = pickTrailer([v('Clip0000001', 'Clip'), v('Trailer0001', 'Trailer', 'Official Trailer'), v('Teaser00001', 'Teaser'), v('Trailer0002', 'Trailer', 'Final Trailer', { size: 2160 }), v('Trailer0003', 'Trailer', 'Official 4K Trailer', { size: 2160 })]);
    expect(r?.key).toBe('Trailer0001');
    expect(r?.peers).toEqual(['Trailer0003']);
    expect(r?.alts?.[0]).toBe('Trailer0003');
    expect(pickTrailer([v('Teaser00001', 'Teaser')])?.peers).toBeUndefined();
  });
  it('the plain official trailer before later cuts, spots, dubs, format versions and unofficial uploads (title words ignored)', async () => {
    const { pickTrailer } = await import('../../server/src/catalog/map');
    const T = 'Spider-Man: Brand New Day';
    const list = [
      v('TvSpot00001', 'Trailer', 'Big Game TV Spot', { official: true }),
      v('Hindi000001', 'Trailer', 'Official Hindi Trailer', { official: true }),
      v('Imax0000001', 'Trailer', 'Official IMAX Trailer', { official: true, size: 2160 }),
      v('Final000001', 'Trailer', 'Final Trailer', { official: true, size: 2160, published_at: '2026-11-20T00:00:00Z' }),
      v('Fan00000001', 'Trailer', 'Official Trailer', { official: false, size: 2160 }),
      v('Spanish0001', 'Trailer', 'Tráiler Oficial', { official: true, iso_639_1: 'es' }),
      v('Main0000001', 'Trailer', 'SPIDER-MAN: BRAND NEW DAY - Official Trailer', { official: true, published_at: '2026-09-01T00:00:00Z' }),
      v('Teaser00001', 'Teaser', 'Official Teaser', { official: true }),
    ];
    expect(pickTrailer(list, T)?.key).toBe('Main0000001');
    // the same pick in any order (TMDB reorders as uploads come in), and after a newer cut is added
    expect(pickTrailer([...list].reverse(), T)?.key).toBe('Main0000001');
    expect(pickTrailer([v('Newer000001', 'Trailer', 'Official Trailer 2', { official: true, size: 2160 }), ...list], T)?.key).toBe('Main0000001');
    // no plain one: the final / numbered cut, still before a spot or a dub
    expect(pickTrailer(list.filter((x) => x.key !== 'Main0000001' && x.key !== 'Fan00000001'), T)?.key).toBe('Final000001');
    // a re-upload of the main trailer: the original (oldest) one
    expect(pickTrailer([v('ReUpload001', 'Trailer', 'Official Trailer', { official: true, published_at: '2026-10-01T00:00:00Z' }), v('Original001', 'Trailer', 'Official Trailer', { official: true, published_at: '2026-09-01T00:00:00Z' })], T)?.key).toBe('Original001');
  });
});

describe('PreviewTokens (preview links survive a restart)', () => {
  it('a link from before a restart still opens with the same install secret; another secret, a late or a tampered link does not', async () => {
    const { PreviewTokens } = await import('../../server/src/playback/previews');
    const secret = Buffer.alloc(32, 7);
    let now = 1_000_000;
    const a = new PreviewTokens(secret, 3600_000, () => now);
    // a session id long enough that the random sealed token can't contain it by chance (a 2-letter 's1' turned up in ~1 run in 50)
    const sid = 'session-sealed-7f3c9a';
    const t = a.issue({ sid, kind: 'movie', id: 'tmdb-movie-1' });
    expect(t).toMatch(/^[A-Za-z0-9_.-]+$/); // URL-safe as it is
    expect(t).not.toContain(sid); // the session id is sealed, not readable
    const b = new PreviewTokens(secret, 3600_000, () => now); // "after the restart"
    expect(b.get(t)).toEqual({ sid, kind: 'movie', id: 'tmdb-movie-1' });
    expect(new PreviewTokens(Buffer.alloc(32, 8), 3600_000, () => now).get(t)).toBeUndefined();
    expect(b.get(t.slice(0, -2) + (t.endsWith('AA') ? 'BB' : 'AA'))).toBeUndefined();
    expect(b.get('garbage')).toBeUndefined();
    now += 3600_001;
    expect(b.get(t)).toBeUndefined();
  });
});

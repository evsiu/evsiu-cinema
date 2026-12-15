// Settings → Streaming quality: the whole ladder (Auto, Original, 4K ... 360p), what each step asks the server for, and the live relay's
// rendition trim that makes a step hold on every player (hls.js, Safari's native HLS, the Fire TV app's Media3).
import { describe, expect, it } from 'vitest';
import { applyStreamingQuality, capsFromProbe, qualityDataPerHour, qualityLabel, QUALITY_STEPS, STREAMING_QUALITIES, STREAMING_QUALITY, stepsForScreen } from '../../shared/quality/caps';
import { capMaster, parseMaster } from '../../server/src/live/streamrank';
import { liveCapOf } from '../../server/src/catalog/catalog';

const caps4k = capsFromProbe('chromium', { h264: true, hevc: true, hevcMain10: true, uhd: true, aac: true });

describe('the ladder', () => {
  it('Auto first, Original, then every step from 4K down to 360p, each smaller and cheaper than the one before', () => {
    expect(STREAMING_QUALITIES).toEqual(['auto', 'original', '2160p', '1440p', '1080p', '720p', '480p', '360p']);
    expect(STREAMING_QUALITIES.map(qualityLabel)).toEqual(['Auto', 'Original', '4K', '1440p', '1080p', '720p', '480p', '360p']);
    for (let i = 1; i < QUALITY_STEPS.length; i++) {
      const a = STREAMING_QUALITY[QUALITY_STEPS[i - 1]!];
      const b = STREAMING_QUALITY[QUALITY_STEPS[i]!];
      expect(b.maxWidth).toBeLessThan(a.maxWidth);
      expect(b.maxHeight).toBeLessThan(a.maxHeight);
      expect(b.maxMbps).toBeLessThan(a.maxMbps);
    }
  });
  it('every step caps the picture size and the bitrate; Auto and Original leave the device alone', () => {
    for (const q of QUALITY_STEPS) {
      const r = applyStreamingQuality(caps4k, q);
      expect(r.caps.video.maxWidth).toBe(STREAMING_QUALITY[q].maxWidth);
      expect(r.maxBitrateMbps).toBe(STREAMING_QUALITY[q].maxMbps);
      expect(r.cap).toEqual({ maxHeight: STREAMING_QUALITY[q].maxHeight, maxMbps: STREAMING_QUALITY[q].maxMbps });
      expect(r.original).toBeUndefined();
    }
    expect(applyStreamingQuality(caps4k, 'auto')).toEqual({ caps: caps4k, maxBitrateMbps: undefined });
    expect(applyStreamingQuality(caps4k, undefined)).toEqual({ caps: caps4k, maxBitrateMbps: undefined });
    expect(applyStreamingQuality(caps4k, 'original').original).toBe(true);
    // a 1080p device asked for 4K stays at its own 1080p
    const hd = capsFromProbe('chromium', { h264: true, aac: true });
    expect(applyStreamingQuality(hd, '2160p').caps.video.maxWidth).toBe(Math.min(hd.video.maxWidth, 3840));
  });
  it('the player only offers steps the screen can show', () => {
    expect(stepsForScreen(3840)).toEqual(QUALITY_STEPS);
    expect(stepsForScreen(2560)).toEqual(['1440p', '1080p', '720p', '480p', '360p']);
    expect(stepsForScreen(1920)).toEqual(['1080p', '720p', '480p', '360p']);
    expect(stepsForScreen(1280)).toEqual(['720p', '480p', '360p']);
    expect(stepsForScreen(800)).toEqual(['720p', '480p', '360p']);
  });
  it('the Settings line says about how much data an hour a step uses', () => {
    expect(qualityDataPerHour('2160p')).toBe('18 GB');
    expect(qualityDataPerHour('1080p')).toBe('9 GB');
    expect(qualityDataPerHour('720p')).toBe('3.6 GB');
    expect(qualityDataPerHour('480p')).toBe('1.4 GB');
    expect(qualityDataPerHour('360p')).toBe('680 MB');
    expect(qualityDataPerHour('auto')).toBeNull();
    expect(qualityDataPerHour('original')).toBeNull();
  });
});

describe('live channels follow the step (server relay trims the master)', () => {
  const base = 'https://cdn.example/live/master.m3u8';
  const master = [
    '#EXTM3U',
    '#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="aud",NAME="English",URI="a.m3u8"',
    '#EXT-X-STREAM-INF:BANDWIDTH=7800000,RESOLUTION=1920x1080,CODECS="avc1.640028,mp4a.40.2",AUDIO="aud"',
    '1080.m3u8',
    '#EXT-X-STREAM-INF:BANDWIDTH=4200000,RESOLUTION=1280x720,CODECS="avc1.4d401f,mp4a.40.2",AUDIO="aud"',
    '720.m3u8',
    '#EXT-X-STREAM-INF:BANDWIDTH=1800000,RESOLUTION=854x480,CODECS="avc1.4d401e,mp4a.40.2",AUDIO="aud"',
    '480.m3u8',
    '#EXT-X-STREAM-INF:BANDWIDTH=900000,RESOLUTION=640x360,CODECS="avc1.42c01e,mp4a.40.2",AUDIO="aud"',
    '360.m3u8',
  ].join('\n');
  const heights = (t: string) => parseMaster(t, base).map((v) => v.height);
  it('keeps only the renditions within the step; rendition groups stay', () => {
    expect(heights(capMaster(master, base, 720, 8e6))).toEqual([720, 480, 360]);
    expect(heights(capMaster(master, base, 480, 3e6))).toEqual([480, 360]);
    expect(capMaster(master, base, 480, 3e6)).toContain('#EXT-X-MEDIA:TYPE=AUDIO');
    expect(capMaster(master, base, 2160, 40e6)).toBe(master); // everything fits: untouched
  });
  it('the bitrate counts too, and a channel with nothing small enough still plays on its smallest rung', () => {
    expect(heights(capMaster(master, base, 1080, 3e6))).toEqual([480, 360]);
    expect(heights(capMaster(master, base, 240, 0.5e6))).toEqual([360]);
  });
  it('a rung with no RESOLUTION may not claim more than the biggest labelled rung that fits', () => {
    const mixed = [
      '#EXTM3U',
      '#EXT-X-STREAM-INF:BANDWIDTH=2290000,CODECS="avc1.4d401f"',
      'unlabelled.m3u8',
      '#EXT-X-STREAM-INF:BANDWIDTH=1800000,RESOLUTION=854x480',
      '480.m3u8',
      '#EXT-X-STREAM-INF:BANDWIDTH=900000,RESOLUTION=640x360',
      '360.m3u8',
    ].join('\n');
    const kept = parseMaster(capMaster(mixed, base, 480, 3e6), base).map((v) => v.url.split('/').pop());
    expect(kept).toEqual(['480.m3u8', '360.m3u8']);
    // with no labelled rung at all, bandwidth alone decides
    const bare = ['#EXTM3U', '#EXT-X-STREAM-INF:BANDWIDTH=6000000', 'hi.m3u8', '#EXT-X-STREAM-INF:BANDWIDTH=2000000', 'lo.m3u8'].join('\n');
    expect(parseMaster(capMaster(bare, base, 720, 8e6), base).map((v) => v.url.split('/').pop())).toEqual(['lo.m3u8']);
  });
  it('a master with NO labelled rung keeps a step under a typical live bitrate for its height (Pluto ABC News Live, 15 Dec)', () => {
    const rungs = [3.32, 2.29, 1.58, 1.04, 0.64];
    const pluto = ['#EXTM3U', ...rungs.flatMap((m) => [`#EXT-X-STREAM-INF:BANDWIDTH=${Math.round(m * 1e6)},CODECS="avc1.4d401f,mp4a.40.2"`, `${m}.m3u8`])].join('\n');
    const kept = (h: number, mbps: number) => parseMaster(capMaster(pluto, base, h, mbps * 1e6), base).map((v) => v.bw / 1e6);
    expect(kept(480, 3)).toEqual([1.58, 1.04, 0.64]); // 2.29 was 576p
    expect(kept(360, 1.5)).toEqual([1.04, 0.64]);
    expect(kept(720, 8)).toEqual(rungs.slice(0, 5).filter((m) => m <= 4.6));
    expect(kept(1080, 20)).toEqual(rungs);
  });
  it('a single-rendition channel or a media playlist is left alone (nothing smaller to pick)', () => {
    const one = ['#EXTM3U', '#EXT-X-STREAM-INF:BANDWIDTH=7800000,RESOLUTION=1920x1080', '1080.m3u8'].join('\n');
    expect(capMaster(one, base, 360, 1.5e6)).toBe(one);
    const media = '#EXTM3U\n#EXT-X-TARGETDURATION:6\n#EXTINF:6,\nseg1.ts';
    expect(capMaster(media, base, 360, 1.5e6)).toBe(media);
  });
  it('a play request\'s step becomes the relay cap; anything malformed is no cap', () => {
    expect(liveCapOf({ maxHeight: 720, maxMbps: 8 })).toEqual({ liveCap: { maxHeight: 720, maxBw: 8_000_000 } });
    expect(liveCapOf(undefined)).toEqual({});
    expect(liveCapOf({ maxHeight: Number.NaN, maxMbps: 8 })).toEqual({});
    expect(liveCapOf({ maxHeight: 720, maxMbps: 0 })).toEqual({});
  });
});

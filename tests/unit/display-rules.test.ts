// Round 9: 4K follows the decoder, not the screen; HDR direct play does not depend on the screen's dynamic range.
import { describe, expect, it } from 'vitest';
import { hdrDirect, uhdCapable } from '../../web/src/quality/display';
import { capsFromProbe, type ProbeResults } from '../../shared/quality/caps';
import { buildDeviceProfile } from '../../shared/quality/profile';
import { planPlayback, type SourceInfo } from '../../shared/quality/path';

// Edison's PC as measured: Chrome 156 / Windows, 3440×1440 SDR at DPR 1; HEVC Main10 4K, HEVC 4K PQ, AV1 4K and
// H.264 4K supported + smooth + power-efficient; no AC-3 / E-AC-3.
const edisonProbe = (screenPx: number, hdrScreen: boolean): ProbeResults => {
  const hdr = hdrDirect({ pq: true, hlg: true, hdrScreen });
  return {
    h264: true, hevcMain8: true, hevc: true, hevcMain10: true, av1: true, vp9: true, hdr10: hdr.hdr10, hlg: hdr.hlg, dv: false,
    aac: true, opus: true, flac: true, ac3: false, eac3: false, eac3Atmos: false, hevcL183: true, h264L51: true, h264L52: true,
    uhd: uhdCapable({ screenPx, mediaCapabilities: true, smooth4k: true, supported4k: true }),
  };
};
const hdr10Web: SourceInfo = { container: 'mp4', video: { codec: 'hevc', width: 3840, height: 2160, range: 'HDR10', bitDepth: 10 }, audio: { codec: 'aac', channels: 6 }, bitrateMbps: 20 };
const av1Hdr: SourceInfo = { container: 'mp4', video: { codec: 'av1', width: 3840, height: 2160, range: 'HDR10', bitDepth: 10 }, audio: { codec: 'opus', channels: 6 }, bitrateMbps: 15 };
const sdr4k: SourceInfo = { container: 'mp4', video: { codec: 'h264', width: 3840, height: 2160, range: 'SDR' }, audio: { codec: 'aac', channels: 2 }, bitrateMbps: 30 };

describe('uhdCapable: a smooth 4K decode makes the client 4K, whatever the screen size', () => {
  for (const [label, px] of [['1080p', 1920], ['1440p 16:9', 2560], ['3440×1440 ultrawide', 3440], ['4K', 3840]] as const) {
    it(`${label} screen with a smooth 4K decoder → 4K`, () => expect(uhdCapable({ screenPx: px, mediaCapabilities: true, smooth4k: true, supported4k: true })).toBe(true));
  }
  it('a 4K screen whose decoder reports 4K as not smooth → no 4K direct play', () => {
    expect(uhdCapable({ screenPx: 3840, mediaCapabilities: true, smooth4k: false, supported4k: true })).toBe(false);
  });
  it('no MediaCapabilities: falls back to the old screen rule (supported + ≥ 3000 px)', () => {
    expect(uhdCapable({ screenPx: 3840, mediaCapabilities: false, smooth4k: false, supported4k: true })).toBe(true);
    expect(uhdCapable({ screenPx: 1920, mediaCapabilities: false, smooth4k: false, supported4k: true })).toBe(false);
  });
  it('Samsung TVs are always 4K', () => expect(uhdCapable({ screenPx: 1920, tizen: true, mediaCapabilities: false, smooth4k: false, supported4k: false })).toBe(true));

  it('on a 1080p monitor the 4K source direct-plays (no NAS transcode down to 1080p)', () => {
    const c = capsFromProbe('chromium', edisonProbe(1920, false));
    expect(c.video.maxWidth).toBe(3840);
    const plan = planPlayback(sdr4k, c);
    expect(plan.reasons).not.toContain('VideoResolutionNotSupported');
    expect(plan.decision).toBe('direct');
    const profile = buildDeviceProfile(c);
    const h264 = profile.CodecProfiles.find((p) => p.Codec === 'h264')!;
    expect(h264.Conditions.find((x) => x.Property === 'Width')!.Value).toBe('3840');
  });
  it('the 8K rule is unchanged: 4K screen → no 8K even with a smooth decoder', () => {
    const c = capsFromProbe('chromium', { ...edisonProbe(3840, false), uhd8k: false });
    expect(c.video.maxWidth).toBe(3840);
  });
});

describe('HDR on an SDR screen: direct play, the browser tone-maps', () => {
  it('hdrDirect ignores the screen: SDR and HDR screens get the same HDR10 / HLG answer', () => {
    expect(hdrDirect({ pq: true, hlg: true, hdrScreen: false })).toEqual({ hdr10: true, hlg: true });
    expect(hdrDirect({ pq: true, hlg: true, hdrScreen: true })).toEqual({ hdr10: true, hlg: true });
    expect(hdrDirect({ pq: false, hlg: false, hdrScreen: true })).toEqual({ hdr10: false, hlg: false });
  });
  it('HEVC HDR10 4K on Edison’s SDR ultrawide: direct play, no VideoRangeTypeNotSupported (no NAS tone-map)', () => {
    const c = capsFromProbe('chromium', edisonProbe(3440, false));
    const plan = planPlayback(hdr10Web, c);
    expect(plan.reasons).not.toContain('VideoRangeTypeNotSupported');
    expect(plan.decision).toBe('direct');
    expect(plan.videoOut.range).toBe('HDR10');
  });
  it('AV1 HDR10 on a 1440p SDR screen: direct play', () => {
    const c = capsFromProbe('chromium', edisonProbe(2560, false));
    expect(planPlayback(av1Hdr, c).decision).toBe('direct');
  });
  it('Dolby Vision with an HDR10 base on Chrome (no DV decoder): the DV layer is stripped by a copy, never re-encoded', () => {
    const c = capsFromProbe('chromium', edisonProbe(3440, false));
    const plan = planPlayback({ ...hdr10Web, video: { ...hdr10Web.video, range: 'DOVIWithHDR10' } }, c);
    expect(plan.decision).toBe('remux');
    expect(plan.videoOut.range).toBe('HDR10');
    expect(plan.videoOut.codec).toBe('hevc');
  });
  it('the device profile advertises HDR10 / HLG ranges for that SDR screen', () => {
    const p = buildDeviceProfile(capsFromProbe('chromium', edisonProbe(3440, false)));
    const ranges = p.CodecProfiles.find((x) => x.Codec === 'hevc')!.Conditions.find((x) => x.Property === 'VideoRangeType')!.Value.split('|');
    expect(ranges).toEqual(expect.arrayContaining(['SDR', 'HDR10', 'HDR10Plus', 'HLG']));
  });
});

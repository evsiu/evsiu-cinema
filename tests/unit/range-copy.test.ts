import { describe, expect, it } from 'vitest';
import { shieldCaps } from '../../shared/quality/caps';
import { allowBaseLayerCopy } from '../../shared/quality/path';

// Fire TV Stick 4K on a Samsung OLED (HDR10, no Dolby Vision), soundbar without TrueHD: what the stick sent on 9 Dec 2026
const stick = (() => {
  const c = shieldCaps();
  return { ...c, hdr: { hdr10: true, hdr10plus: true, hlg: true, dv: false, dvRequiresFallback: false }, audio: { ...c.audio, truehd: false, dts: false, dtsHd: false } };
})();
const sdrOnly = { ...stick, hdr: { hdr10: false, hdr10plus: false, hlg: false, dv: false, dvRequiresFallback: false } };
const url = (reasons: string) => `/videos/x/master.m3u8?VideoCodec=hevc&AudioCodec=eac3&AllowVideoStreamCopy=false&AllowAudioStreamCopy=true&hevc-rangetype=SDR,HDR10,HDR10Plus,HLG&TranscodeReasons=${reasons}`;

describe('Dolby Vision 8.1 on an HDR10 TV is copied, never tone-mapped', () => {
  it('turns video copy back on when the range is the only video reason', () => {
    expect(allowBaseLayerCopy(url('AudioCodecNotSupported,VideoRangeTypeNotSupported'), 'DOVIWithHDR10', stick)).toContain('AllowVideoStreamCopy=true');
    expect(allowBaseLayerCopy(url('VideoRangeTypeNotSupported'), 'DOVIWithHDR10Plus', stick)).toContain('AllowVideoStreamCopy=true');
  });
  it('leaves Jellyfin’s choice alone otherwise', () => {
    // a real video problem (bitrate cap, codec) still needs the transcode
    expect(allowBaseLayerCopy(url('VideoRangeTypeNotSupported,ContainerBitrateExceedsLimit'), 'DOVIWithHDR10', stick)).toContain('AllowVideoStreamCopy=false');
    expect(allowBaseLayerCopy(url('VideoCodecNotSupported,VideoRangeTypeNotSupported'), 'DOVIWithHDR10', stick)).toContain('AllowVideoStreamCopy=false');
    // an SDR TV needs the tone-map; DV profile 5 has no base layer
    expect(allowBaseLayerCopy(url('VideoRangeTypeNotSupported'), 'DOVIWithHDR10', sdrOnly)).toContain('AllowVideoStreamCopy=false');
    expect(allowBaseLayerCopy(url('VideoRangeTypeNotSupported'), 'DOVI', stick)).toContain('AllowVideoStreamCopy=false');
    // no range reason at all
    expect(allowBaseLayerCopy(url('AudioCodecNotSupported'), 'DOVIWithHDR10', stick)).toContain('AllowVideoStreamCopy=false');
  });
});

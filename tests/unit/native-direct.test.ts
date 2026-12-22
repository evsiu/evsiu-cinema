// shared/quality/profile.ts nativeDirectOk: when the TV app may play a file Jellyfin's stream builder refused.
import { describe, expect, it } from 'vitest';
import { shieldCaps } from '../../shared/quality/caps';
import { nativeDirectOk, type DirectSource } from '../../shared/quality/profile';

const caps = (over: object = {}) => ({ ...shieldCaps(), hdr: { ...shieldCaps().hdr, dv: false, dvRequiresFallback: true, baseLayer: true }, ...over });
const film = (over: Partial<DirectSource> = {}): DirectSource => ({
  container: 'mkv',
  video: { codec: 'hevc', width: 3840, bitDepth: 10, range: 'DOVIWithHDR10' },
  audio: { index: 1, codec: 'truehd', profile: 'Dolby TrueHD + Dolby Atmos', channels: 8 },
  ...over,
});

describe('nativeDirectOk', () => {
  it('a UHD film with TrueHD Atmos or DTS-HD MA plays as it is', () => {
    expect(nativeDirectOk(caps(), film())).toBe(true);
    expect(nativeDirectOk(caps(), film({ container: 'matroska', audio: { index: 1, codec: 'dts', profile: 'DTS-HD MA', channels: 8 } }))).toBe(true);
  });
  it('never for a client that is not the native player', () => expect(nativeDirectOk(shieldCaps(), film())).toBe(false));
  it('not when the sound chain or the decoder cannot take it', () => {
    expect(nativeDirectOk(caps({ audio: { ...shieldCaps().audio, truehd: false } , losslessBitstream: false }), film())).toBe(false);
    expect(nativeDirectOk(caps(), film({ video: { codec: 'vc1', width: 1920, bitDepth: 8 } }))).toBe(false);
    expect(nativeDirectOk(caps(), film({ video: { codec: 'hevc', width: 7680, bitDepth: 10, range: 'HDR10' } }))).toBe(false);
    expect(nativeDirectOk(caps(), film({ container: 'avi' }))).toBe(false);
  });
  it('not Dolby Vision without a base layer (profile 5) on a TV without Dolby Vision', () => {
    expect(nativeDirectOk(caps(), film({ video: { codec: 'hevc', width: 3840, bitDepth: 10, range: 'DOVI' } }))).toBe(false);
  });
  it('not a picture no TV box decodes (4:2:2, 4:4:4, 12-bit): Media3 would play the sound over a black screen', () => {
    for (const profile of ['Rext', 'Main 4:2:2 10', 'Main 4:4:4']) expect(nativeDirectOk(caps(), film({ video: { codec: 'hevc', profile, width: 1920, bitDepth: 10, range: 'SDR' } })), profile).toBe(false);
    expect(nativeDirectOk(caps(), film({ video: { codec: 'hevc', profile: 'Main 10', width: 1920, bitDepth: 12, range: 'SDR' } }))).toBe(false);
    expect(nativeDirectOk(caps(), film({ video: { codec: 'hevc', profile: 'Main 10', width: 4096, bitDepth: 10, range: 'HDR10' } }))).toBe(true); // cinema width
  });
  it('not sound no box decodes (DTS Express, MP2, Apple Lossless): it would be silent', () => {
    for (const [codec, profile] of [['dts', 'DTS Express'], ['mp2', undefined], ['alac', undefined], ['pcm_bluray', undefined]] as const)
      expect(nativeDirectOk(caps(), film({ audio: { index: 1, codec, profile, channels: 2 } })), codec).toBe(false);
  });
});

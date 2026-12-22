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
});

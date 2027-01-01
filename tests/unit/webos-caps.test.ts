// LG webOS capability rules (shared/quality/caps.ts webOsCaps): what the TV's own media pipeline does that the web-engine probes miss.
import { describe, expect, it } from 'vitest';
import { capsFromProbe, isWebOsUa, webOsCaps, withTvSound, WIDTH_4K } from '../../shared/quality/caps';
import { allowBaseLayerCopy } from '../../shared/quality/path';
import { buildDeviceProfile } from '../../shared/quality/profile';

const LG_UA = 'Mozilla/5.0 (Web0S; Linux/SmartTV) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/87.0.4280.88 Safari/537.36 WebAppManager';

describe('webOsCaps', () => {
  it('knows the LG user agent', () => {
    expect(isWebOsUa(LG_UA)).toBe(true);
    expect(isWebOsUa('Mozilla/5.0 (Windows NT 10.0) Chrome/120')).toBe(false);
  });
  // what a 4K LG panel's web engine typically answers: HEVC Main 10 supported but not "smooth" at 4K (it reports a 1920-px screen),
  // Dolby by MSE only (not proven by MediaCapabilities, so the desktop Chrome rule drops it)
  const probe = { h264: true, hevc: true, hevcMain10: true, aac: true, ac3: true, eac3: true, dolbyMc: false, uhd: false, hdr10: false, hlg: false };
  const base = capsFromProbe('chromium', probe);
  it('4K UHD set: 4K HEVC, HDR10 / HLG, Dolby passed to the soundbar, no DV (base layer only)', () => {
    expect(base.video.maxWidth).toBe(1920);
    expect(base.audio.eac3).toBe(false);
    const c = webOsCaps(base, { supported4k: true, hevcMain10: true, ac3: true, eac3: true });
    expect(c.cls).toBe('chromium');
    expect(c.video.maxWidth).toBe(WIDTH_4K);
    expect(c.hdr).toMatchObject({ hdr10: true, hlg: true, dv: false, dvRequiresFallback: true });
    expect(c.audio).toMatchObject({ ac3: true, eac3: true, eac3Atmos: true, truehd: false, dts: false });
    expect(c.passthrough).toBe(true);
    const prof = JSON.stringify(buildDeviceProfile(c));
    expect(prof).toMatch(/eac3/);
  });
  it('an OLED C6 that says yes to 4K HEVC Main and no to Main 10 (29 Dec 2026) is a 4K HDR set: a Dolby Vision 8.1 film is copied, not converted', () => {
    const c = webOsCaps(capsFromProbe('chromium', { ...probe, hevc: true, hevcMain8: true, hevcMain10: false }), { supported4k: false, hevcMain10: false, hevc4k: true, ac3: true, eac3: true });
    expect(c.video).toMatchObject({ hevcMain10: true, maxWidth: WIDTH_4K, hevcLevel: 153 });
    expect(c.hdr).toMatchObject({ hdr10: true, dv: false });
    const url = '/videos/x/main.m3u8?AllowVideoStreamCopy=false&TranscodeReasons=VideoRangeTypeNotSupported';
    expect(allowBaseLayerCopy(url, 'DOVIWithHDR10', c)).toContain('AllowVideoStreamCopy=true');
  });
  it('Full HD set (no 4K decode): stays 1080p SDR; a TV that refuses Dolby keeps AAC', () => {
    const c = webOsCaps(base, { supported4k: false, hevcMain10: true, ac3: false, eac3: false });
    expect(c.video.maxWidth).toBe(1920);
    expect(c.hdr.hdr10).toBe(false);
    expect(c.audio.eac3).toBe(false);
    expect(c.passthrough).toBe(false);
  });
});

describe('withTvSound (Settings > This TV > Soundbar audio on LG / Samsung)', () => {
  const lg = webOsCaps(capsFromProbe('chromium', { h264: true, hevc: true, hevcMain10: true, aac: true, ac3: true, eac3: true }), { supported4k: true, hevcMain10: true, ac3: true, eac3: true });
  const tizen = capsFromProbe('tizen', { h264: true, aac: true });
  it('Best changes nothing', () => {
    expect(withTvSound(lg, 'best')).toBe(lg);
  });
  it('Dolby Digital 5.1: AC-3 only (the NAS converts DD+ / Atmos / TrueHD / DTS), still passed through', () => {
    for (const c of [lg, tizen]) {
      const d = withTvSound(c, 'dd');
      expect(d.audio).toMatchObject({ ac3: true, eac3: false, eac3Atmos: false, truehd: false, dts: false });
      expect(d.passthrough).toBe(true);
      expect(JSON.stringify(buildDeviceProfile(d))).not.toMatch(/eac3/);
    }
  });
  it('PCM: no Dolby bitstream at all', () => {
    const p = withTvSound(tizen, 'pcm');
    expect(p.audio).toMatchObject({ ac3: false, eac3: false, eac3Atmos: false });
    expect(p.passthrough).toBe(false);
  });
});

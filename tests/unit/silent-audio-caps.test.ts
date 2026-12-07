import { describe, expect, it } from 'vitest';

describe('silent-audio fallback', () => {
  it('after a device played silence, caps stop offering Dolby/DTS so the NAS sends AAC', async () => {
    (globalThis as unknown as { window: unknown }).window = globalThis;
    const { currentCaps, disablePlatformAudio } = await import('../../web/src/quality/detect');
    disablePlatformAudio();
    const a = currentCaps().audio;
    expect(a.eac3).toBe(false);
    expect(a.ac3).toBe(false);
    expect(a.dts).toBe(false);
    expect(a.truehd).toBe(false);
    expect(a.aac).toBe(true);
  });
});

describe('silent-audio fallback inside the TV app', () => {
  it('never strips the native player caps (its passthrough is its own), only the web view engine', async () => {
    (globalThis as unknown as { window: unknown }).window = globalThis;
    const nativeCapsJson = JSON.stringify({
      cls: 'androidtv',
      video: { h264: true, hevc: true },
      audio: { aac: true, ac3: true, eac3: true, eac3Atmos: true, maxChannels: 8 },
      hdr: {},
      containers: ['mp4', 'mkv'],
      passthrough: true,
    });
    (globalThis as unknown as { evsiuNative: unknown }).evsiuNative = { play: () => true, capabilities: () => nativeCapsJson };
    const { currentCaps, disablePlatformAudio } = await import('../../web/src/quality/detect');
    disablePlatformAudio();
    const a = currentCaps().audio;
    expect(a.eac3).toBe(true);
    expect(a.eac3Atmos).toBe(true);
    expect(a.ac3).toBe(true);
    delete (globalThis as unknown as { evsiuNative?: unknown }).evsiuNative;
  });
});

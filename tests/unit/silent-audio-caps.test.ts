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

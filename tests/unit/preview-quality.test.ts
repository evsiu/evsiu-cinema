// previewQuality.deviceVp9Max: Android web views (Fire TV app) never get VP9 — 10 Dec the stick played a 4K VP9 hero clip's
// sound with no picture although MediaCapabilities said smooth + power-efficient.
import { afterEach, describe, expect, it, vi } from 'vitest';

const stub = (ua: string, store: Record<string, string> = {}) => {
  vi.stubGlobal('navigator', { userAgent: ua, mediaCapabilities: { decodingInfo: async () => ({ supported: true, smooth: true, powerEfficient: true }) } });
  vi.stubGlobal('localStorage', { getItem: (k: string) => store[k] ?? null, setItem: (k: string, v: string) => void (store[k] = v), removeItem: (k: string) => void delete store[k] });
  vi.stubGlobal('document', { createElement: () => ({ canPlayType: () => 'probably' }), documentElement: { classList: { contains: () => false } } });
};

describe('deviceVp9Max', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.resetModules();
  });
  it('Fire TV web view: 0 (H.264 only) even when MediaCapabilities says yes', async () => {
    stub('Mozilla/5.0 (Linux; Android 11; AFTKRT Build/RS8186.3977N; wv) AppleWebKit/537.36 Chrome/152.0 Mobile Safari/537.36 evsiuCinemaTV');
    const { deviceVp9Max } = await import('../../web/src/components/previewQuality');
    expect(await deviceVp9Max()).toBe(0);
  });
  it('a desktop browser that decodes VP9 4K in hardware: 2160', async () => {
    stub('Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/152.0 Safari/537.36 Edg/152.0');
    const { deviceVp9Max } = await import('../../web/src/components/previewQuality');
    expect(await deviceVp9Max()).toBe(2160);
  });
  const desk = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/152.0 Safari/537.36 Edg/152.0';
  it('the old stored flags (for good before 10 Dec, a day since PR 184) are dropped: VP9 again', async () => {
    const store: Record<string, string> = { 'evsiu.preview.vp9off': '1', 'evsiu.preview.vp9off2': String(Date.now()) };
    stub(desk, store);
    const q = await import('../../web/src/components/previewQuality');
    expect(await q.deviceVp9Max()).toBe(2160);
    expect(store).toEqual({});
    expect(q.vp9Reason()).toBe('mc 2160:SmP');
  });
  it('a real decode failure turns VP9 off for this page only: the next load tries again', async () => {
    const store: Record<string, string> = {};
    stub(desk, store);
    const q = await import('../../web/src/components/previewQuality');
    q.noteVp9Failed();
    expect(await q.deviceVp9Max()).toBe(0);
    expect(q.vp9Reason()).toBe('failed-here');
    expect(store).toEqual({});
    vi.resetModules();
    expect(await (await import('../../web/src/components/previewQuality')).deviceVp9Max()).toBe(2160);
  });
});

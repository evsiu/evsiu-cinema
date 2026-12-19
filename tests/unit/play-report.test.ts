import { afterEach, describe, expect, it, vi } from 'vitest';

const sent: { what: string; detail: Record<string, unknown> }[] = [];
vi.mock('../../web/src/app/crumbs', () => ({ sendClientLog: (what: string, detail: Record<string, unknown>) => (sent.push({ what, detail }), true) }));
const { engineOf, watchPlay } = await import('../../web/src/player/playReport');

class FakeVideo extends EventTarget {
  seeking = false;
  currentTime = 0;
  videoWidth = 3840;
  videoHeight = 1608;
  error: { code: number } | null = null;
  getVideoPlaybackQuality() { return { droppedVideoFrames: 3, totalVideoFrames: 1440 }; }
}

describe('web play report', () => {
  afterEach(() => void (sent.length = 0));
  it('counts what the viewer felt, sends once', () => {
    let t = 1000;
    const v = new FakeVideo();
    const w = watchPlay(v as unknown as HTMLVideoElement, { decision: 'direct', live: false, engine: 'Chrome/83' }, () => t);
    v.dispatchEvent(new Event('waiting')); // the first load is not a rebuffer
    t = 2200;
    v.dispatchEvent(new Event('playing'));
    v.dispatchEvent(new Event('waiting'));
    v.seeking = true;
    v.dispatchEvent(new Event('waiting')); // a jump the viewer asked for is not one either
    v.currentTime = 60.4;
    t = 62_000;
    w.end();
    w.end();
    expect(sent).toHaveLength(1);
    expect(sent[0]!.what).toBe('play-report');
    expect(sent[0]!.detail).toMatchObject({ decision: 'direct', firstFrameMs: 1200, rebuffers: 1, watchedSec: 60, openSec: 61, video: '3840x1608', droppedFrames: 3, engine: 'Chrome/83' });
  });
  it('a play left before it started sends nothing', () => {
    const v = new FakeVideo();
    watchPlay(v as unknown as HTMLVideoElement, { decision: 'remux', live: false, engine: 'Safari' }).end();
    expect(sent).toHaveLength(0);
  });
  it('engine names', () => {
    expect(engineOf('Mozilla/5.0 (Linux; Android 11; Z9X 8K) AppleWebKit/537.36 Chrome/83.0.4103.120 Safari/537.36')).toBe('Chrome/83');
    expect(engineOf('Mozilla/5.0 (Android 11; Mobile; rv:148.0) Gecko/148.0 Firefox/148.0')).toBe('Firefox/148');
    expect(engineOf('Mozilla/5.0 (Macintosh) AppleWebKit/605.1.15 Version/18.0 Safari/605.1.15')).toBe('Safari');
  });
});

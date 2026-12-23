import { describe, expect, it, vi } from 'vitest';
import { chunkFor, vodBufferFor, watchSeekLoads, type SeekWatchHls } from '../../web/src/player/hlsTuning';

describe('VOD buffer fits the browser buffer (vodBufferFor)', () => {
  it('keeps the 60 s ahead / 20 s behind defaults for ordinary bitrates', () => {
    expect(vodBufferFor(8e6)).toEqual({ maxBufferLength: 60, backBufferLength: 20 });
    expect(vodBufferFor(0)).toEqual({ maxBufferLength: 60, backBufferLength: 20 });
  });
  it('a 4K remux gets lengths that fit ~120 MB in total (Chrome holds ~150 MB of video)', () => {
    for (const mbps of [20, 36, 60, 90]) {
      const f = vodBufferFor(mbps * 1e6);
      const bytes = ((f.maxBufferLength + f.backBufferLength) * mbps * 1e6) / 8;
      if (f.maxBufferLength > 12) expect(bytes).toBeLessThanOrEqual(125e6);
      expect(f.maxBufferLength).toBeGreaterThanOrEqual(12);
      expect(f.backBufferLength).toBeGreaterThanOrEqual(4);
    }
    expect(vodBufferFor(36e6)).toEqual({ maxBufferLength: 22, backBufferLength: 5 });
  });
});

describe('a jump always asks for the picture (watchSeekLoads)', () => {
  const mk = () => {
    const fns = new Map<string, (e: string, d: { frag?: { type?: string } }) => void>();
    const startLoad = vi.fn();
    const h: SeekWatchHls = { on: (e, f) => void fns.set(e, f), off: (e) => void fns.delete(e), streamController: { startLoad } };
    const v = Object.assign(new EventTarget(), { readyState: 1, currentTime: 4433 }) as unknown as HTMLVideoElement;
    return { h, v, startLoad, frag: (type: string) => fns.get('hlsFragLoading')?.('hlsFragLoading', { frag: { type } }) };
  };
  it('restarts only the picture loader when nothing was asked for', () => {
    vi.useFakeTimers();
    const { h, v, startLoad } = mk();
    const stop = watchSeekLoads(h, { FRAG_LOADING: 'hlsFragLoading' }, v, 2500);
    v.dispatchEvent(new Event('seeking'));
    vi.advanceTimersByTime(2400);
    expect(startLoad).not.toHaveBeenCalled();
    vi.advanceTimersByTime(200);
    expect(startLoad).toHaveBeenCalledWith(4433);
    stop();
    vi.useRealTimers();
  });
  it('leaves hls.js alone when the picture piece was asked for (the sound alone does not count)', () => {
    vi.useFakeTimers();
    const { h, v, startLoad, frag } = mk();
    watchSeekLoads(h, { FRAG_LOADING: 'hlsFragLoading' }, v, 2500);
    v.dispatchEvent(new Event('seeking'));
    frag('audio');
    frag('main');
    vi.advanceTimersByTime(5000);
    expect(startLoad).not.toHaveBeenCalled();
    vi.useRealTimers();
  });
  it("counts the piece hls.js asks for in its own 'seeking' handler, just before ours (12 Dec: the first piece was cut and re-asked)", () => {
    vi.useFakeTimers();
    const { h, v, startLoad, frag } = mk();
    watchSeekLoads(h, { FRAG_LOADING: 'hlsFragLoading' }, v, 2500);
    frag('main'); // hls.js's listener runs first, same task
    v.dispatchEvent(new Event('seeking'));
    vi.advanceTimersByTime(5000);
    expect(startLoad).not.toHaveBeenCalled();
    vi.useRealTimers();
  });
  it('a picture piece asked for long before the jump does not count', () => {
    vi.useFakeTimers();
    const { h, v, startLoad, frag } = mk();
    watchSeekLoads(h, { FRAG_LOADING: 'hlsFragLoading' }, v, 2500);
    frag('main');
    vi.advanceTimersByTime(4000);
    v.dispatchEvent(new Event('seeking'));
    vi.advanceTimersByTime(2600);
    expect(startLoad).toHaveBeenCalledWith(4433);
    vi.useRealTimers();
  });
});

describe('sound is passed on as it arrives', () => {
  it('from 4 KB for sound (a whole piece of stereo is under hls.js\'s own 128 KB); picture and init pieces as hls.js has them', () => {
    expect(chunkFor('audio', 131072)).toBe(4096);
    expect(chunkFor('main', 131072)).toBe(131072);
    expect(chunkFor('audio', Infinity)).toBe(Infinity);
    expect(chunkFor('audio', undefined)).toBeUndefined();
  });
  it('whole until the picture\'s clock is known: a late part overtook the ones hls.js had parked and the start froze', () => {
    expect(chunkFor('audio', 131072, false)).toBe(Infinity);
    expect(chunkFor('main', 131072, false)).toBe(131072);
  });
});

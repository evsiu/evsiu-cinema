import { describe, expect, it, vi } from 'vitest';
import { vodBufferFor, watchIdleLoads, watchSeekLoads, type IdleWatchEvents, type IdleWatchHls, type SeekWatchHls } from '../../web/src/player/hls';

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

describe('a picture that waits while nobody loads (watchIdleLoads)', () => {
  const NAMES = ['FRAG_LOADING', 'FRAG_LOADED', 'FRAG_BUFFERED', 'BUFFER_APPENDED', 'BUFFER_CREATED', 'BUFFER_FLUSHED', 'ERROR'] as const;
  const mk = () => {
    vi.useFakeTimers();
    const fns = new Map<string, (e: string, d: never) => void>();
    const startLoad = vi.fn();
    const h = { on: (e: string, f: never) => void fns.set(e, f), off: (e: string) => void fns.delete(e), startLoad } as unknown as IdleWatchHls;
    const v = Object.assign(new EventTarget(), { readyState: 1, currentTime: 908, ended: false });
    const stop = watchIdleLoads(h, Object.fromEntries(NAMES.map((n) => [n, n])) as IdleWatchEvents, v as unknown as HTMLVideoElement);
    return { v, startLoad, fns, fire: (e: (typeof NAMES)[number], d: unknown = {}) => fns.get(e)?.(e, d as never), done: () => (stop(), vi.useRealTimers()) };
  };
  it('starts the loaders again, at most twice for one wait', () => {
    const x = mk();
    x.fire('FRAG_LOADED', { frag: { type: 'main' } });
    vi.advanceTimersByTime(1000);
    expect(x.startLoad).not.toHaveBeenCalled();
    vi.advanceTimersByTime(600);
    expect(x.startLoad).toHaveBeenCalledWith(908);
    vi.advanceTimersByTime(30_000);
    expect(x.startLoad).toHaveBeenCalledTimes(2);
    x.done();
    expect(x.fns.size).toBe(0);
  });
  it('never cuts a slow piece, one going into the buffer, or a retry after an error, and does nothing while the film plays', () => {
    let x = mk();
    x.fire('FRAG_LOADED', { frag: { type: 'main' } });
    x.fire('FRAG_LOADING', { frag: { type: 'audio', stats: { loading: { end: 0 } } } });
    vi.advanceTimersByTime(60_000);
    expect(x.startLoad).not.toHaveBeenCalled();
    x.done();
    x = mk();
    x.fire('FRAG_LOADED', { frag: { type: 'main' } });
    x.fire('BUFFER_CREATED', { tracks: { video: { buffer: { updating: true } } } });
    vi.advanceTimersByTime(60_000);
    expect(x.startLoad).not.toHaveBeenCalled();
    x.done();
    x = mk();
    x.fire('FRAG_LOADED', { frag: { type: 'main' } });
    x.fire('ERROR');
    vi.advanceTimersByTime(9000);
    expect(x.startLoad).not.toHaveBeenCalled();
    x.done();
    x = mk();
    vi.advanceTimersByTime(60_000); // the very first piece of a cold film is still to come
    x.fire('FRAG_LOADED', { frag: { type: 'main' } });
    x.v.readyState = 4;
    vi.advanceTimersByTime(60_000);
    expect(x.startLoad).not.toHaveBeenCalled();
    x.done();
  });
});

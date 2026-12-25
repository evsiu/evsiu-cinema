// What a page may believe of a TV's own engine (web/src/player/engineFacts.ts) and how much video it may hand it (player/hls.ts).
import { describe, expect, it } from 'vitest';
import { framesDecoded, mediaRoom, soundDecoded, tvEngine } from '../../web/src/player/engineFacts';
import { fitBuffer, vodBufferFor } from '../../web/src/player/hls';

const LG = 'Mozilla/5.0 (Web0S; Linux/SmartTV) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/132.0.6834.207 Safari/537.36 WebAppManager';
const video = (frames: number | undefined, sound: number | undefined, src = 'blob:http://tv/1') => ({ currentSrc: src, getVideoPlaybackQuality: frames === undefined ? undefined : () => ({ totalVideoFrames: frames }), webkitAudioDecodedByteCount: sound });

describe('counters of an engine that may not count', () => {
  it('knows an LG TV from a desktop, a Fire TV and a Samsung', () => {
    expect(tvEngine(LG)).toBe(true);
    for (const ua of ['Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0 Safari/537.36', 'Mozilla/5.0 (Linux; Android 9; AFTMM) AppleWebKit/537.36 Chrome/120.0 Safari/537.36; wv)', 'Mozilla/5.0 (SMART-TV; LINUX; Tizen 7.0) AppleWebKit/537.36 (KHTML, like Gecko) 94.0.4606.31/7.0 TV Safari/537.36']) expect(tvEngine(ua)).toBe(false);
  });
  it('a 0 from a browser that decodes itself is a black screen or silence, as before', () => {
    expect(framesDecoded(video(0, 0), false)).toBe(0);
    expect(soundDecoded(video(0, 0), false)).toBe(0);
  });
  it('a 0 from a TV proves nothing until that counter has been seen to count', () => {
    expect(framesDecoded(video(0, 0), true)).toBeUndefined();
    expect(soundDecoded(video(0, 0), true)).toBeUndefined();
    expect(framesDecoded(video(240, 0), true)).toBe(240);
    expect(framesDecoded(video(0, 0), true)).toBe(0);
    // the sound's counter still never moved, and a file goes through the TV's other player
    expect(soundDecoded(video(0, 0), true)).toBeUndefined();
    expect(framesDecoded(video(0, 0, 'http://nas/file.mkv'), true)).toBeUndefined();
  });
  it('an element without the counters (Samsung AVPlay) says nothing', () => {
    expect(framesDecoded({}, true)).toBeUndefined();
    expect(framesDecoded(video(undefined, undefined), false)).toBeUndefined();
  });
});

describe('the buffer fits what a TV holds (50 MB of picture, 4 MB of sound)', () => {
  const room = mediaRoom(true);
  const bytes = (sec: number, bps: number) => (sec * bps) / 8;
  it.each([4, 8, 15, 25, 40])('%i Mbps: a full buffer and the piece on its way stay inside', (mbps) => {
    const f = vodBufferFor(mbps * 1e6, room);
    const sec = f.maxBufferLength + f.backBufferLength + 3;
    expect(bytes(sec, mbps * 1e6)).toBeLessThan(50 * 1024 * 1024);
    expect(bytes(sec, 768_000)).toBeLessThan(4 * 1024 * 1024);
    expect(f.maxBufferLength).toBeGreaterThanOrEqual(5);
  });
  it('the sound alone sets the limit when the playlist names no bitrate', () => {
    const f = vodBufferFor(0, room);
    expect(f.maxBufferLength + f.backBufferLength).toBeLessThan(40);
    expect(f.maxBufferLength).toBeGreaterThan(20);
  });
  it('a live channel and a tile only get shorter, never longer', () => {
    const live = { maxBufferLength: 40, maxMaxBufferLength: 60, backBufferLength: 20, liveBackBufferLength: 20 as number | null };
    fitBuffer(live, 12e6, room);
    expect(live.maxBufferLength).toBeLessThan(25);
    expect(live.maxMaxBufferLength).toBe(live.maxBufferLength);
    expect(live.liveBackBufferLength).toBe(live.backBufferLength);
    const tile = { maxBufferLength: 8, maxMaxBufferLength: 12, backBufferLength: 0, liveBackBufferLength: 0 as number | null };
    fitBuffer(tile, 3e6, room);
    expect(tile).toEqual({ maxBufferLength: 8, maxMaxBufferLength: 8, backBufferLength: 0, liveBackBufferLength: 0 });
  });
});

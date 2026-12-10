/// <reference path="../../web/src/vite-env.d.ts" />
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { attachCueWindows } from '../../web/src/player/subs';

// A jump reads subtitle windows from the same cold file the picture needs (Frankenweenie, 10 Dec): a drag asks for nothing until
// it settles, then only the target window; the next window follows once the jump has landed.
class FakeVideo extends EventTarget {
  currentTime = 0;
  seeking = false;
  textTracks: unknown[] = [];
  addTextTrack() {
    const t = { mode: 'disabled', cues: [] as unknown[], addCue: (c: unknown) => t.cues.push(c) };
    this.textTracks.push(t);
    return t;
  }
}

describe('subtitle windows around a jump', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    (globalThis as unknown as { VTTCue: unknown }).VTTCue = class { constructor(public startTime: number, public endTime: number, public text: string) {} };
  });
  afterEach(() => vi.useRealTimers());

  it('a drag through many positions asks only for the window where it settles, then the next one on seeked', async () => {
    const asked: string[] = [];
    const fetchImpl = (async (u: string) => (asked.push(u.split('/').pop()!), new Response('WEBVTT\n\n'))) as unknown as typeof fetch;
    const v = new FakeVideo();
    const off = attachCueWindows(v as unknown as HTMLVideoElement, '/s/2', { label: 'English', lang: 'en', fetchImpl });
    expect(asked).toEqual(['0.vtt', '1.vtt']);
    asked.length = 0;
    // a drag: seeking at 10 min, 20 min, 40 min, with timeupdates in between
    v.seeking = true;
    for (const t of [600, 1200, 2400]) {
      v.currentTime = t;
      v.dispatchEvent(new Event('seeking'));
      v.dispatchEvent(new Event('timeupdate'));
      await vi.advanceTimersByTimeAsync(100);
    }
    expect(asked).toEqual([]);
    await vi.advanceTimersByTimeAsync(300);
    expect(asked).toEqual(['80.vtt']);
    v.seeking = false;
    v.dispatchEvent(new Event('seeked'));
    await vi.advanceTimersByTimeAsync(10);
    expect(asked).toEqual(['80.vtt', '81.vtt']);
    off();
  });
});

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

  it('a jump lets go of the windows it left behind and never holds more than two of the browser\'s connections', async () => {
    const open = new Set<string>();
    let most = 0;
    // a cold film: no window ever answers
    const fetchImpl = ((u: string, o: { signal: AbortSignal }) => {
      const w = u.split('/').pop()!;
      open.add(w);
      most = Math.max(most, open.size);
      return new Promise((_ok, no) => o.signal.addEventListener('abort', () => (open.delete(w), no(new Error('aborted')))));
    }) as unknown as typeof fetch;
    const v = new FakeVideo();
    const off = attachCueWindows(v as unknown as HTMLVideoElement, '/s/2', { label: 'English', lang: 'en', fetchImpl });
    for (const t of [600, 1200, 610, 2400]) {
      v.seeking = true;
      v.currentTime = t;
      v.dispatchEvent(new Event('seeking'));
      expect(open.size).toBe(0);
      await vi.advanceTimersByTimeAsync(400);
      v.seeking = false;
      v.dispatchEvent(new Event('seeked'));
      await vi.advanceTimersByTimeAsync(5000);
      v.dispatchEvent(new Event('timeupdate'));
    }
    expect([...open]).toEqual(['80.vtt', '81.vtt']);
    expect(most).toBe(2);
    off();
    expect(open.size).toBe(0);
  });
});

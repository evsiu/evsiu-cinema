// A film opened part-way starts at its spot, without a jump for Safari's engine to lose (hls.ts openAtSpot, 25 Dec 2026)
import { describe, expect, it } from 'vitest';
import { openAtSpot } from '../../web/src/player/hls';

const EV = { MEDIA_ATTACHED: 'attached' };
const setup = (startSec?: number) => {
  const on = new Map<string, Set<() => void>>();
  const h = {
    on: (e: string, f: () => void) => void on.set(e, (on.get(e) ?? new Set()).add(f)),
    off: (e: string, f: () => void) => void on.get(e)?.delete(f),
  };
  const v = Object.assign(new EventTarget(), { currentTime: 0, readyState: 0 });
  const stop = openAtSpot(h, EV, v as unknown as HTMLVideoElement, startSec);
  return { v, stop, fire: (e: string) => on.get(e)?.forEach((f) => f()) };
};

describe('openAtSpot', () => {
  it('sets the spot before the element knows the film', () => {
    const { v, fire } = setup(2700);
    fire('attached');
    expect(v.currentTime).toBe(2700);
  });
  it('leaves a film from the beginning alone', () => {
    for (const s of [undefined, 0]) {
      const { v, fire } = setup(s);
      fire('attached');
      expect(v.currentTime).toBe(0);
    }
  });
  it('a rebuilt buffer opens where the picture was, not where the film was opened', () => {
    for (const at of [480, 0]) {
      const { v, fire } = setup(100);
      fire('attached');
      v.readyState = 4;
      v.currentTime = at;
      v.dispatchEvent(new Event(at ? 'timeupdate' : 'seeking'));
      // the element lets go of the old buffer: back at 0, and it says so
      v.readyState = 0;
      v.currentTime = 0;
      v.dispatchEvent(new Event('timeupdate'));
      fire('attached');
      expect(v.currentTime).toBe(at);
    }
  });
  it('never jumps a film that is already open, and keeps a skip made while it was opening', () => {
    const a = setup(100);
    a.v.readyState = 1;
    a.fire('attached');
    expect(a.v.currentTime).toBe(0);
    const b = setup(100);
    b.v.currentTime = 300;
    b.fire('attached');
    expect(b.v.currentTime).toBe(300);
  });
  it('stops with the stream', () => {
    const { v, stop, fire } = setup(100);
    stop();
    fire('attached');
    expect(v.currentTime).toBe(0);
  });
});

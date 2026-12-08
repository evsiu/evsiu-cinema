import { describe, expect, it } from 'vitest';
import { LiveWindowSmoother } from '../../web/src/player/liveTimeshift';

describe('LiveWindowSmoother (the live seek bar without the sawtooth)', () => {
  it('the playhead never jumps back while the window steps forward a segment at a time', () => {
    const s = new LiveWindowSmoother();
    let prev = NaN;
    for (let t = 0; t <= 120; t += 0.25) {
      const step = Math.floor(t / 6) * 6; // the window start/end move a 6 s segment at each refresh
      const w = s.update(t, { a: 40 + step, b: 100 + step });
      const playhead = 85 + t; // the picture: 15 s behind the newest second, moving smoothly
      const frac = (playhead - w.a) / (w.b - w.a);
      if (t > 10 && !Number.isNaN(prev)) expect(frac - prev).toBeGreaterThan(-0.01);
      prev = frac;
      if (t > 20) expect(Math.abs(w.b - w.a - 60)).toBeLessThan(6);
    }
  });

  it('a seek or a new channel snaps instead of easing', () => {
    const s = new LiveWindowSmoother();
    s.update(0, { a: 40, b: 100 });
    expect(s.update(0.25, { a: 900, b: 960 })).toEqual({ a: 900, b: 960 });
  });
});

// The companion-audio sync finder on synthetic film audio: shared music + effects, different "dialogue" per language.
import { describe, expect, it } from 'vitest';
import { findSync, SYNC_FS, type Decode } from '../../server/src/playback/audiosync';

const DUR = 600;
let seed = 1;
const rnd = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648);
const FS = SYNC_FS;
const N = DUR * FS;
function film(): { me: Float32Array; en: Float32Array; fr: Float32Array } {
  seed = 1;
  const me = new Float32Array(N);
  for (let t = 0; t < DUR; t += 0.5 + rnd() * 3) {
    const s = Math.floor(t * FS);
    for (let i = 0; i < FS * 0.08 && s + i < N; i++) me[s + i]! += 0.3 * (rnd() * 2 - 1) * Math.exp(-i / (FS * 0.02));
  }
  const dialog = (sd: number) => {
    seed = sd;
    const d = new Float32Array(N);
    for (let t = 0; t < DUR; t += 0.12 + rnd() * 0.25) {
      if (rnd() < 0.3) continue;
      const s = Math.floor(t * FS);
      const L = Math.floor(FS * (0.08 + rnd() * 0.15));
      const f0 = 120 + rnd() * 120;
      for (let i = 0; i < L && s + i < N; i++) d[s + i]! += 0.35 * Math.sin((Math.PI * i) / L) * Math.sin((2 * Math.PI * f0 * i) / FS);
    }
    return d;
  };
  return { me, en: dialog(7), fr: dialog(99) };
}
const { me, en, fr } = film();
const A = me.map((v, i) => v + en[i]!);
const Bfr = me.map((v, i) => v + fr[i]!);

/** B = A's effects + French, starting `pad` seconds later and running `speed` times faster (PAL); decode linear-interpolates */
function source(pad: number, speed: number, cut?: { at: number; extra: number }): Decode {
  return async (file, _s, start, len, ratio) => {
    const out = new Float32Array(Math.round(len * FS));
    const st = Math.max(0, start);
    for (let i = 0; i < out.length; i++) {
      const tFile = st + (i / FS) * ratio; // seconds in the file
      // B: an extra scene of `cut.extra` s inserted at shared time cut.at (another cut of the film)
      const tB0 = (tFile - pad) * speed;
      const tSrc = file === 'A' ? tFile : cut && tB0 > cut.at ? (tB0 < cut.at + cut.extra ? -1 : tB0 - cut.extra) : tB0; // the shared timeline
      const x = tSrc * FS;
      const j = Math.floor(x);
      const arr = file === 'A' ? A : file === 'noise' ? null : Bfr;
      if (!arr) out[i] = Math.sin(i * 12.9898 + st) * 0.3;
      else out[i] = j >= 0 && j + 1 < N ? arr[j]! + (arr[j + 1]! - arr[j]!) * (x - j) : 0;
    }
    return out;
  };
}

describe('companion audio sync', () => {
  it('a shifted French copy: k 1, the shift found', async () => {
    const src = source(7.821, 1);
    let readB = 0;
    const r = await findSync({ file: 'A', stream: 'a:0', durationSec: DUR }, { file: 'B', stream: 'a:0' }, (f, st, at, len, ratio) => ((readB += f === 'B' ? len : 0), src(f, st, at, len, ratio)));
    // reads little of the second copy (it streams from Usenet): 3 wide windows + 5 narrow ones + the dense pass, not 17 wide windows
    expect(readB).toBeLessThan(3 * 140 + 5 * 26 + 30 * 26 + 1);
    expect(r.ok).toBe(true);
    expect(r.k).toBeCloseTo(1, 4);
    expect(r.c).toBeCloseTo(7.821, 2);
  }, 60_000);

  it('a PAL copy (25 / 23.976 faster) with a pad', async () => {
    const r = await findSync({ file: 'A', stream: 'a:0', durationSec: DUR }, { file: 'B', stream: 'a:0' }, source(2.345, 25 / 23.976));
    expect(r.ok).toBe(true);
    expect(r.k).toBeCloseTo(23.976 / 25, 4);
    expect(r.c).toBeCloseTo(2.345, 1);
  }, 60_000);

  it('unrelated audio is refused', async () => {
    const r = await findSync({ file: 'A', stream: 'a:0', durationSec: DUR }, { file: 'noise', stream: 'a:0' }, source(0, 1));
    expect(r.ok).toBe(false);
  }, 60_000);

  it('a copy that is a different cut (an extra 4 s scene at 62 %) is refused, even though most probes agree', async () => {
    const r = await findSync({ file: 'A', stream: 'a:0', durationSec: DUR }, { file: 'B', stream: 'a:0' }, source(3.2, 1, { at: DUR * 0.62, extra: 4 }));
    expect(r.ok).toBe(false);
    expect(r.why).toMatch(/off the line|disagree/);
  }, 60_000);

  it('a good copy passes the dense check over the whole film', async () => {
    const r = await findSync({ file: 'A', stream: 'a:0', durationSec: DUR }, { file: 'B', stream: 'a:0' }, source(7.821, 1));
    expect(r.verify?.offAt).toBeUndefined();
    expect(r.verify!.confident).toBeGreaterThanOrEqual(Math.ceil(r.verify!.points * 0.6));
    expect(r.verify!.maxMs!).toBeLessThanOrEqual(10);
  }, 60_000);
});

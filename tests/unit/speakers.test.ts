// No speaker's sound gets lost (Edison, 22 Dec: "why does it feel like I'm only hearing dialogue and there's no background noise"): a
// different tone in every speaker, put through the very ffmpeg commands the server runs, then measured per output speaker.
import { execFile, execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { describe, expect, it } from 'vitest';
import { FOLD_51, FOLD_STEREO, ffmpegArgs, type AudioCodec } from '../../server/src/playback/audiohls';

const run = promisify(execFile);
const hasFfmpeg = (() => { try { execFileSync('ffmpeg', ['-version'], { stdio: 'ignore' }); return true; } catch { return false; } })();
const HZ = { FL: 400, FR: 500, FC: 700, LFE: 60, SL: 900, SR: 1100, BL: 1300, BR: 1700, BC: 2300, FLC: 2900, FRC: 3100, TFL: 3700, TFR: 4100, TBL: 4700, TBR: 5300 };
type Ch = keyof typeof HZ;
const QUIET = 0.05;
const wrapper = resolve(__dirname, '../../deploy/truenas/jellyfin-ffmpeg/ffmpeg');

/** the sound part of the commands Jellyfin 12.4 writes (DynamicHlsController.GetAudioArguments, DownMixAlgorithmsHelper "Ac4") */
const jellyfin = (layout: string, codec: string, out: number): string[] => {
  const ac4: Record<string, string> = {
    '5.1': 'pan=stereo|c0=c0+0.707*c2+0.707*c4|c1=c1+0.707*c2+0.707*c5',
    '7.1': 'pan=5.1(side)|c0=c0|c1=c1|c2=c2|c3=c3|c4=0.707*c4+0.707*c6|c5=0.707*c5+0.707*c7,pan=stereo|c0=c0+0.707*c2+0.707*c4|c1=c1+0.707*c2+0.707*c5',
  };
  const fold = out === 2 ? ac4[layout] : undefined;
  return ['-codec:a:0', codec, ...(fold ? [] : ['-ac', String(out)]), '-ab', out > 2 ? '640000' : '256000', ...(fold ? ['-af', fold] : [])];
};

interface Heard { levels: Record<string, Record<string, number>>; peak: number }
/** each source speaker → the level it has in each output speaker, in dB against the source (nothing under -25 dB listed); and the peak */
async function listen(layout: string, src: Ch[], codec: AudioCodec, out: string[], o: { amp?: number; by?: 'app' | 'jellyfin' } = {}): Promise<Heard> {
  const amp = o.amp ?? QUIET;
  const d = mkdtempSync(join(tmpdir(), 'spk-'));
  try {
    const file = join(d, 'a.wav');
    await run('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', `aevalsrc=${src.map((c) => `${amp}*sin(2*PI*${HZ[c]}*t)`).join('|')}:c=${layout}:s=48000:d=5`, '-c:a', 'pcm_f32le', file]);
    let made = join(d, 'out.m3u8');
    if (o.by === 'jellyfin') await run('sh', [wrapper, '-v', 'error', '-i', `file:${file}`, ...jellyfin(layout, codec, out.length), (made = join(d, 'out.mkv'))], { env: { ...process.env, EVSIU_FF_REAL: 'ffmpeg' } });
    else await run('ffmpeg', ffmpegArgs(file, 'a:0', 0, d, 0, codec, out.length, src.length));
    const { stdout } = await run('ffmpeg', ['-v', 'error', '-i', made, '-ss', '2', '-t', '2', '-f', 'f32le', '-'], { encoding: 'buffer', maxBuffer: 64 << 20 });
    const x = new Float32Array(stdout.buffer.slice(stdout.byteOffset, stdout.byteOffset + stdout.length));
    const n = x.length / out.length;
    const level = (ch: number, f: number) => {
      let a = 0;
      let b = 0;
      for (let i = 0; i < n; i++) {
        const w = (2 * Math.PI * f * i) / 48000;
        a += x[i * out.length + ch]! * Math.cos(w);
        b += x[i * out.length + ch]! * Math.sin(w);
      }
      return 20 * Math.log10((2 * Math.hypot(a, b)) / n / amp + 1e-9);
    };
    let peak = 0;
    for (const v of x) peak = Math.max(peak, Math.abs(v));
    return { peak, levels: Object.fromEntries(src.map((s) => [s, Object.fromEntries(out.map((c, i) => [c, Math.round(level(i, HZ[s])) + 0] as const).filter(([, db]) => db > -25))])) };
  } finally {
    rmSync(d, { recursive: true, force: true });
  }
}
const heard = async (...a: Parameters<typeof listen>) => (await listen(...a)).levels;

const S51: Ch[] = ['FL', 'FR', 'FC', 'LFE', 'SL', 'SR'];
const S61: Ch[] = ['FL', 'FR', 'FC', 'LFE', 'BC', 'SL', 'SR'];
const S71: Ch[] = ['FL', 'FR', 'FC', 'LFE', 'BL', 'BR', 'SL', 'SR'];
const OUT51 = ['FL', 'FR', 'FC', 'LFE', 'SL', 'SR'];
const fronts = { FL: { FL: 0 }, FR: { FR: 0 }, FC: { FC: 0 }, LFE: { LFE: 0 }, SL: { SL: 0 }, SR: { SR: 0 } };
const stereo = { FL: { L: 0 }, FR: { R: 0 }, FC: { L: -3, R: -3 }, LFE: { L: -6, R: -6 }, SL: { L: -3 }, SR: { R: -3 } };

describe.skipIf(!hasFfmpeg)('every speaker is still heard after a conversion', () => {
  for (const codec of ['eac3', 'ac3', 'aac'] as const) {
    it.concurrent(`5.1 stays 5.1 (${codec})`, async () => expect(await heard('5.1(side)', S51, codec, OUT51)).toEqual(fronts), 30_000);
    it.concurrent(`7.1 (TrueHD Atmos, DTS-HD) to 5.1 (${codec}): sides and backs as loud as they were`, async () =>
      expect(await heard('7.1', S71, codec, OUT51)).toEqual({ ...fronts, BL: { SL: 0 }, BR: { SR: 0 } }), 30_000);
  }
  it.concurrent('6.1 to 5.1: the back channel goes to both sides', async () => expect(await heard('6.1', S61, 'eac3', OUT51)).toEqual({ ...fronts, BC: { SL: -3, SR: -3 } }), 30_000);
  it.concurrent('5.1 to stereo: each side stays on its side, the bass stays', async () => expect(await heard('5.1(side)', S51, 'aac', ['L', 'R'])).toEqual(stereo), 30_000);
  it.concurrent('7.1 to stereo', async () => expect(await heard('7.1', S71, 'aac', ['L', 'R'])).toEqual({ ...stereo, BL: { L: -3 }, BR: { R: -3 } }), 30_000);
  it.concurrent('6.1 to stereo (the right surround used to vanish)', async () => expect(await heard('6.1', S61, 'aac', ['L', 'R'])).toEqual({ ...stereo, BC: { L: -6, R: -6 } }), 30_000);
  it.concurrent('5.0 and quad, which have no bass or centre channel, to stereo', async () => {
    expect(await heard('5.0(side)', ['FL', 'FR', 'FC', 'SL', 'SR'], 'aac', ['L', 'R'])).toEqual({ FL: { L: 0 }, FR: { R: 0 }, FC: { L: -3, R: -3 }, SL: { L: -3 }, SR: { R: -3 } });
    expect(await heard('quad', ['FL', 'FR', 'BL', 'BR'], 'aac', ['L', 'R'])).toEqual({ FL: { L: 0 }, FR: { R: 0 }, BL: { L: -3 }, BR: { R: -3 } });
  }, 30_000);

  // tracks with speakers of their own for the ceiling, and layouts with a few speakers
  const S712: Ch[] = [...S51, 'TFL', 'TFR'];
  const S714: Ch[] = [...S71, 'TFL', 'TFR', 'TBL', 'TBR'];
  const names = (c: Ch[]) => c.join('+');
  const tops = { TFL: { FL: -3 }, TFR: { FR: -3 } };
  for (const by of ['app', 'jellyfin'] as const) {
    it.concurrent(`${by}: 5.1.2 and 7.1.4 to 5.1, the ceiling joins the speakers below it`, async () => {
      expect(await heard(names(S712), S712, 'eac3', OUT51, { by })).toEqual({ ...fronts, ...tops });
      expect(await heard(names(S714), S714, 'aac', OUT51, { by })).toEqual({ ...fronts, BL: { SL: 0 }, BR: { SR: 0 }, ...tops, TBL: { SL: -3 }, TBR: { SR: -3 } });
    }, 30_000);
    it.concurrent(`${by}: 5.1.2 and 7.1.4 to stereo`, async () => {
      expect(await heard(names(S712), S712, 'aac', ['L', 'R'], { by })).toEqual({ ...stereo, TFL: { L: -3 }, TFR: { R: -3 } });
      expect(await heard(names(S714), S714, 'aac', ['L', 'R'], { by })).toEqual({ ...stereo, BL: { L: -3 }, BR: { R: -3 }, TFL: { L: -3 }, TFR: { R: -3 }, TBL: { L: -6 }, TBR: { R: -6 } });
    }, 30_000);
    it.concurrent(`${by}: 7.1 with wide fronts to 5.1`, async () =>
      expect(await heard('7.1(wide-side)', ['FL', 'FR', 'FC', 'LFE', 'FLC', 'FRC', 'SL', 'SR'], 'eac3', OUT51, { by })).toEqual({ ...fronts, FLC: { FL: 0 }, FRC: { FR: 0 } }), 30_000);
    it.concurrent(`${by}: 2.1 and 3.1 to stereo`, async () => {
      expect(await heard('2.1', ['FL', 'FR', 'LFE'], 'aac', ['L', 'R'], { by })).toEqual({ FL: { L: 0 }, FR: { R: 0 }, LFE: { L: -6, R: -6 } });
      expect(await heard('3.1', ['FL', 'FR', 'FC', 'LFE'], 'aac', ['L', 'R'], { by })).toEqual({ FL: { L: 0 }, FR: { R: 0 }, FC: { L: -3, R: -3 }, LFE: { L: -6, R: -6 } });
    }, 30_000);
    it.concurrent(`${by}: stereo stays stereo, 5.1 with back speakers stays 5.1`, async () => {
      expect(await heard('stereo', ['FL', 'FR'], 'aac', ['L', 'R'], { by })).toEqual({ FL: { L: 0 }, FR: { R: 0 } });
      expect(await heard('5.1', ['FL', 'FR', 'FC', 'LFE', 'BL', 'BR'], 'eac3', OUT51, { by })).toEqual({ FL: { FL: 0 }, FR: { FR: 0 }, FC: { FC: 0 }, LFE: { LFE: 0 }, BL: { SL: 0 }, BR: { SR: 0 } });
    }, 30_000);
    // every speaker near full scale at once: nothing past full scale (it would crackle), and everything turned down by the same amount
    for (const [layout, src, out] of [['7.1', S71, OUT51], ['7.1', S71, ['L', 'R']], ['5.1(side)', S51, ['L', 'R']]] as const)
      it.concurrent(`${by}: ${layout} at full volume to ${out.length} speakers: no crackle, same balance`, async () => {
        const [loud, quiet] = await Promise.all([listen(layout, [...src], 'aac', [...out], { by, amp: 0.9 }), listen(layout, [...src], 'aac', [...out], { by })]);
        expect(loud.peak).toBeLessThanOrEqual(1);
        const down = quiet.levels.FL![out[0]!]! - loud.levels.FL![out[0]!]!;
        expect(down).toBeGreaterThan(3);
        for (const [s, to] of Object.entries(quiet.levels)) for (const [o2, db] of Object.entries(to)) expect(Math.abs(db - loud.levels[s]![o2]! - down), `${s} in ${o2}`).toBeLessThanOrEqual(1);
      }, 30_000);
  }
  it.concurrent('what Jellyfin converts itself (Samsung TVs): 7.1 to 5.1, 7.1 and 5.1 to stereo', async () => {
    for (const codec of ['eac3', 'aac'] as const) expect(await heard('7.1', S71, codec, OUT51, { by: 'jellyfin' })).toEqual({ ...fronts, BL: { SL: 0 }, BR: { SR: 0 } });
    expect(await heard('7.1', S71, 'aac', ['L', 'R'], { by: 'jellyfin' })).toEqual({ ...stereo, BL: { L: -3 }, BR: { R: -3 } });
    expect(await heard('5.1(side)', S51, 'aac', ['L', 'R'], { by: 'jellyfin' })).toEqual(stereo);
  }, 30_000);
});

it('both converters fold by the same rule', () => {
  const sh = readFileSync(wrapper, 'utf8');
  expect(sh).toContain(`FOLD_51='${FOLD_51}'`);
  expect(sh).toContain(`FOLD_STEREO='${FOLD_STEREO}'`);
});

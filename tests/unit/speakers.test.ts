// No speaker's sound gets lost (Edison, 22 Dec: "why does it feel like I'm only hearing dialogue and there's no background noise"): a
// different tone in every speaker, put through the very ffmpeg commands the server runs, then measured per output speaker.
import { execFile, execFileSync } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { describe, expect, it } from 'vitest';
import { ffmpegArgs, type AudioCodec } from '../../server/src/playback/audiohls';

const run = promisify(execFile);
const hasFfmpeg = (() => { try { execFileSync('ffmpeg', ['-version'], { stdio: 'ignore' }); return true; } catch { return false; } })();
const HZ = { FL: 400, FR: 500, FC: 700, LFE: 60, SL: 900, SR: 1100, BL: 1300, BR: 1700, BC: 2300 };
type Ch = keyof typeof HZ;
const AMP = 0.05;

/** each source speaker → the level it has in each output speaker, in dB against the source (nothing under -25 dB listed) */
async function heard(layout: string, src: Ch[], codec: AudioCodec, out: string[]): Promise<Record<string, Record<string, number>>> {
  const d = mkdtempSync(join(tmpdir(), 'spk-'));
  await run('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', `aevalsrc=${src.map((c) => `${AMP}*sin(2*PI*${HZ[c]}*t)`).join('|')}:c=${layout}:s=48000:d=8`, '-c:a', 'flac', join(d, 'a.mkv')]);
  await run('ffmpeg', ffmpegArgs(join(d, 'a.mkv'), 'a:0', 0, d, 0, codec, out.length, src.length));
  const { stdout } = await run('ffmpeg', ['-v', 'error', '-i', join(d, 'out.m3u8'), '-ss', '2', '-t', '2', '-f', 'f32le', '-'], { encoding: 'buffer', maxBuffer: 64 << 20 });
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
    return 20 * Math.log10((2 * Math.hypot(a, b)) / n / AMP + 1e-9);
  };
  return Object.fromEntries(src.map((s) => [s, Object.fromEntries(out.map((o, i) => [o, Math.round(level(i, HZ[s])) + 0] as const).filter(([, db]) => db > -25))]));
}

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
});

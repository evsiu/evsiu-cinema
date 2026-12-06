// Reads the sync marks out of a media file the way a browser's MSE sees them: absolute timestamps (-copyts, fragment
// tfdt), edit lists IGNORED (hls.js / MSE do not apply an fMP4 edit list, so an encoder's priming that hides in one is
// heard). flashes = presentation times of the first white frame of each flash; beeps = the times each beep starts.
import { spawnSync } from 'node:child_process';

const FF = process.env.FFMPEG ?? 'ffmpeg';

function run(args: string[]): string {
  const r = spawnSync(FF, args, { encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 });
  if (r.status !== 0) throw new Error(`ffmpeg ${args.join(' ')}\n${r.stderr.slice(-800)}`);
  return `${r.stdout}\n${r.stderr}`;
}

const input = (file: string, o: { editlist?: boolean } = {}) => [...(o.editlist ? [] : ['-ignore_editlist', '1']), '-copyts', '-i', file];

export function flashes(file: string, o: { editlist?: boolean; stream?: number } = {}): number[] {
  const out = run(['-hide_banner', '-nostats', ...input(file, o), '-map', `0:v:${o.stream ?? 0}`, '-vf', 'signalstats,metadata=mode=print:key=lavfi.signalstats.YAVG', '-f', 'null', '-']);
  const res: number[] = [];
  let pts: number | null = null;
  let bright = false;
  for (const line of out.split('\n')) {
    const f = /pts_time:(-?[\d.]+)/.exec(line);
    if (f) pts = Number(f[1]);
    const y = /lavfi\.signalstats\.YAVG=([\d.]+)/.exec(line);
    if (y && pts !== null) {
      const on = Number(y[1]) > 128;
      if (on && !bright) res.push(pts);
      bright = on;
    }
  }
  return res;
}

export function beeps(file: string, o: { editlist?: boolean; stream?: number } = {}): number[] {
  const out = run(['-hide_banner', '-nostats', ...input(file, o), '-map', `0:a:${o.stream ?? 0}`, '-af', 'pan=mono|c0=c0,silencedetect=n=-30dB:d=0.25', '-f', 'null', '-']);
  // silencedetect also reports a silence_end where the stream simply ends during a silence: not a beep
  const fmt = spawnSync(process.env.FFPROBE ?? 'ffprobe', ['-v', 'error', '-show_entries', 'format=start_time,duration', '-of', 'csv=p=0', file], { encoding: 'utf8' }).stdout.trim().split(',').map(Number);
  const last = fmt.length === 2 && fmt.every(Number.isFinite) ? fmt[0] + fmt[1] : Infinity;
  // and a beep counts only when the silence after it was seen too: a "beep" with no silence_start after it is the stream
  // ending (a range cut at a segment boundary, whose end ffprobe can place a frame or two later than the decoder does)
  const ev = [...out.matchAll(/silence_(start|end): (-?[\d.]+)/g)].map((m) => ({ k: m[1], t: Number(m[2]) }));
  return ev.filter((e, i) => e.k === 'end' && e.t < last - 0.1 && ev.slice(i + 1).some((x) => x.k === 'start')).map((e) => e.t);
}

/** offset of each beep from the flash nearest to it (ms, + = audio late / video ahead); marks more than 1 s apart are unpaired */
export function offsets(fl: number[], bp: number[]): number[] {
  const out: number[] = [];
  for (const b of bp) {
    let best = Infinity;
    for (const f of fl) if (Math.abs(b - f) < Math.abs(best)) best = b - f;
    if (Math.abs(best) < 1) out.push(Math.round(best * 10000) / 10);
  }
  return out;
}

export const summary = (o: number[]) => (o.length ? { n: o.length, min: Math.min(...o), max: Math.max(...o), worst: o.reduce((a, b) => (Math.abs(b) > Math.abs(a) ? b : a), 0) } : { n: 0, min: NaN, max: NaN, worst: NaN });

/** stream start times as ffprobe reports them (diagnostics: the usual cause of a constant offset) */
export function startTimes(file: string): { video?: number; audio: number[]; format?: number } {
  const r = spawnSync(process.env.FFPROBE ?? 'ffprobe', ['-v', 'error', '-show_entries', 'stream=codec_type,start_time:format=start_time', '-of', 'json', file], { encoding: 'utf8' });
  const j = JSON.parse(r.stdout || '{}') as { streams?: { codec_type: string; start_time?: string }[]; format?: { start_time?: string } };
  const s = j.streams ?? [];
  return { video: Number(s.find((x) => x.codec_type === 'video')?.start_time), audio: s.filter((x) => x.codec_type === 'audio').map((x) => Number(x.start_time)), format: Number(j.format?.start_time) };
}

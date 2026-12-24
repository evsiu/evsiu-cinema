// the ffmpeg wrapper Jellyfin runs (deploy/truenas/jellyfin-ffmpeg/ffmpeg): after a jump its pieces must fall where Jellyfin's list says
import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { findSide } from '../../server/src/playback/firstpiece';

const wrapper = resolve(__dirname, '../../deploy/truenas/jellyfin-ffmpeg/ffmpeg');
let dir = '';
beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), 'jf-ffmpeg-'));
  writeFileSync(join(dir, 'real'), '#!/bin/sh\nfor a in "$@"; do printf "%s\\n" "$a"; done\n');
  chmodSync(join(dir, 'real'), 0o755);
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

function run(args: string[], env: Record<string, string> = {}): string[] {
  return execFileSync('sh', [wrapper, ...args], { env: { ...process.env, EVSIU_FF_REAL: join(dir, 'real'), EVSIU_FF_OFFFILE: join(dir, 'off'), EVSIU_FF_FIRSTOFF: join(dir, 'first-off'), ...env }, encoding: 'utf8' }).trimEnd().split('\n');
}
/** the shape Jellyfin 12 starts a jump with */
const jump = (ss: string | undefined, n: number, codec = 'copy') => [
  '-analyzeduration', '200M', ...(ss ? ['-ss', ss] : []), '-readrate', '10', '-f', 'matroska', '-i', 'file:/media/A Film (2026)/a film.mkv',
  '-map', '0:0', '-map', '-0:s', '-codec:v:0', codec, '-copyts', '-f', 'hls', '-hls_time', '3', '-start_number', String(n), '-y', '/t/x.m3u8',
];
const after = (a: string[], k: string) => a[a.indexOf(k) + 1];

describe('jellyfin ffmpeg wrapper: pieces after a jump', () => {
  it('a jump far past "number x 3 s" ends a piece at every keyframe, as the list does', () => {
    const out = run(jump('00:11:00.201', 172)); // The Odyssey: piece 172 starts at 659.70 s and lasts 1.75 s
    expect(after(out, '-hls_time')).toBe('0.1');
    // everything else is what Jellyfin asked for (plus the start-speed changes)
    expect(after(out, '-ss')).toBe('00:11:00.201');
    expect(after(out, '-start_number')).toBe('172');
    expect(out).toContain('file:/media/A Film (2026)/a film.mkv');
  });
  it('hours count', () => expect(after(run(jump('02:01:26.820', 1847)), '-hls_time')).toBe('0.1'));
  it('exactly one piece length to spare is enough, a little less is not', () => {
    expect(after(run(jump('00:00:33.500', 10)), '-hls_time')).toBe('0.1');
    expect(after(run(jump('00:00:33.400', 10)), '-hls_time')).toBe('3');
  });
  it('files with a keyframe every second keep 3 s pieces', () => expect(after(run(jump('00:44:43.180', 894)), '-hls_time')).toBe('3'));
  it('a play from the start and a converted picture are left alone', () => {
    expect(after(run(jump(undefined, 0)), '-hls_time')).toBe('3');
    expect(after(run(jump('00:11:00.201', 172, 'hevc_qsv')), '-hls_time')).toBe('3');
  });
  it('can be switched off alone, or with the whole wrapper', () => {
    expect(after(run(jump('00:11:00.201', 172), { EVSIU_FF_CUTS: '0' }), '-hls_time')).toBe('3');
    const args = jump('00:11:00.201', 172);
    expect(run(args, { EVSIU_FF_OFF: '1' })).toEqual(args);
  });
});

describe('jellyfin ffmpeg wrapper: the first seconds as a growing file', () => {
  const FILM = '/media/A Film (2026)/a film.mkv';
  /** Jellyfin 12's own line for a browser jump (22 Dec, from its log), pieces in `t` */
  const line = (t: string, o: { ss?: string; codec?: string; seg?: string } = {}) => [
    '-analyzeduration', '200M', '-probesize', '1G', ...(o.ss === '' ? [] : ['-ss', o.ss ?? '00:56:51.491']), '-readrate', '10', '-readrate_catchup', '1000', '-fflags', '+genpts', '-f', 'matroska', '-i', `file:${FILM}`,
    '-map_metadata', '-1', '-map_chapters', '-1', '-threads', '0', '-map', '0:0', '-map', '0:1', '-map', '-0:s', '-codec:v:0', o.codec ?? 'copy', '-tag:v:0', 'hvc1', '-bsf:v', 'hevc_mp4toannexb', '-start_at_zero',
    '-codec:a:0', 'libfdk_aac', '-ac', '2', '-copyts', '-avoid_negative_ts', 'disabled', '-f', 'hls', '-hls_time', '3', '-hls_segment_type', o.seg ?? 'fmp4', '-hls_fmp4_init_filename', 'job-1.mp4', '-start_number', '404',
    '-hls_segment_filename', join(t, 'job%d.mp4'), '-hls_playlist_type', 'vod', '-y', join(t, 'job.m3u8'),
  ];
  const fresh = () => mkdtempSync(join(dir, 'tc-'));

  it('adds one output to the same ffmpeg: the same picture, no sound, ended after 14 s of film; Jellyfin\'s own part is untouched', () => {
    const t = fresh();
    const plain = run(line(t), { EVSIU_FF_FIRST: '0' });
    const out = run(line(t));
    expect(out.slice(0, plain.length)).toEqual(plain);
    const more = out.slice(plain.length);
    expect(more.slice(0, 10)).toEqual(['-map', '0:0', '-codec:v:0', 'copy', '-tag:v:0', 'hvc1', '-bsf:v', 'hevc_mp4toannexb', '-an', '-sn']);
    expect(after(more, '-to')).toBe('3425.491');
    expect(more.filter((a) => a === '-i')).toHaveLength(0); // the film is read once
    expect(more.at(-1)).toMatch(/\/evsiu-first\/job\.evsiu-first-404-[0-9a-f]{12}-h0\.1-l14-t\d{13}\.mp4$/); // 56:51 is far past 404 x 3 s: every keyframe cuts
  });
  it('the app finds the file by the piece, the film and the piece length', async () => {
    const t = fresh();
    const p = run(line(t)).at(-1)!;
    writeFileSync(p, '');
    expect(await findSide(join(t, 'evsiu-first'), 404, FILM, 0)).toEqual({ path: p, hlsTime: 0.1 });
  });
  it('a play from the start has no -ss: the file ends 14 s in', () => expect(after(run(line(fresh(), { ss: '' })), '-to')).toBe('14.000'));
  it('not for a converted picture or TS pieces, and off by itself with the switch file', () => {
    for (const o of [{ codec: 'hevc_qsv' }, { seg: 'mpegts' }]) {
      const t = fresh();
      expect(run(line(t, o)).at(-1)).toBe(join(t, 'job.m3u8'));
      expect(existsSync(join(t, 'evsiu-first'))).toBe(false);
    }
    const t = fresh();
    writeFileSync(join(dir, 'sw'), '');
    expect(run(line(t), { EVSIU_FF_FIRSTOFF: join(dir, 'sw') }).at(-1)).toBe(join(t, 'job.m3u8'));
  });
});

describe('jellyfin ffmpeg wrapper: the sound it converts', () => {
  const make = (...a: string[]) => ['-i', 'http://tv/1.ts', '-codec:v:0', 'copy', '-codec:a:0', ...a, '-f', 'hls', '-y', '/t/x.m3u8'];
  it('5.1 and standard stereo get the app\'s fold, once', () => {
    const six = run(make('eac3', '-ac', '6', '-ab', '640000'));
    expect(after(six, '-af')).toMatch(/^pan=5\.1\(side\)\|FL=.*,alimiter=/);
    expect(after(six, '-ab')).toBe('640000');
    const two = run(make('libfdk_aac', '-ab', '256000', '-af', 'pan=5.1(side)|c0=c0|c4=0.707*c4,pan=stereo|c0=c0+0.707*c2+0.707*c4|c1=c1+0.707*c2,volume=2'));
    expect(after(two, '-af')).toMatch(/^pan=stereo\|FL=[^,]*,alimiter=[^,]*,volume=2$/);
    expect(two.filter((a) => a === '-af')).toHaveLength(1);
    expect(after(run(make('aac', '-ac', '2', '-af', 'volume=2')), '-af')).toMatch(/^pan=stereo\|FL=[^,]*,alimiter=[^,]*,volume=2$/);
  });
  it('a copy, mono, another stereo choice in Jellyfin\'s settings and the off switches are left alone', () => {
    for (const a of [make('copy'), make('aac', '-ac', '1'), make('aac', '-af', 'pan=stereo|c0=c2+0.30*c0+0.30*c4|c1=c2+0.30*c1+0.30*c5')]) expect(run(a)).toEqual(a);
    const a = make('eac3', '-ac', '6');
    expect(run(a, { EVSIU_FF_FOLD: '0' })).toEqual(a);
    expect(run(a, { EVSIU_FF_OFF: '1' })).toEqual(a);
  });
});

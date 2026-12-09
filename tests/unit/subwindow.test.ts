import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { fileSubSpec, parseVtt, SubWindows, vttOf, WIN_SEC, windowArgs, windowCues } from '../../server/src/playback/subwindow';
import { windowOf } from '../../shared/subs/cuewindow';

// fast text subtitles: the cues of one window of the file, with the file's own timestamps, without reading the rest of it
let ffmpeg = true;
try {
  execFileSync('ffmpeg', ['-version'], { stdio: 'ignore' });
} catch {
  ffmpeg = false;
}

const ts = (s: number) => `${String(Math.floor(s / 3600)).padStart(2, '0')}:${String(Math.floor(s / 60) % 60).padStart(2, '0')}:${String(Math.floor(s) % 60).padStart(2, '0')},000`;

describe('subtitle windows', () => {
  it('maps Jellyfin subtitle indexes to the file\'s own streams (external files are skipped)', () => {
    const streams = [
      { Type: 'Video', Index: 0 },
      { Type: 'Subtitle', Index: 1, IsExternal: true },
      { Type: 'Audio', Index: 2 },
      { Type: 'Subtitle', Index: 3 },
      { Type: 'Subtitle', Index: 4 },
    ];
    expect(fileSubSpec(streams, 3)).toBe('s:0');
    expect(fileSubSpec(streams, 4)).toBe('s:1');
    expect(fileSubSpec(streams, 1)).toBeUndefined();
  });

  it('parses and writes WebVTT, keeps a cue in the window it starts in, and one still on screen at the window start', () => {
    const cues = parseVtt('WEBVTT\n\n00:00:28.000 --> 00:00:31.500\nspans the edge\n\n00:31.000 --> 00:33.000\n<i>in</i> window 1\n\n01:00.000 --> 01:02.000\nwindow 2\n');
    expect(cues).toHaveLength(3);
    expect(windowCues(cues, 1).map((c) => c.text)).toEqual(['spans the edge', '<i>in</i> window 1']);
    expect(parseVtt(vttOf(cues))).toEqual(cues);
    expect(windowOf(59.9)).toBe(1);
    expect(windowArgs('/m/f.mkv', 's:2', 3)).toEqual(expect.arrayContaining(['-copyts', '-ss', String(3 * WIN_SEC - 8), '-to', String(4 * WIN_SEC), '0:s:2']));
  });

  it('same window asked twice = one read; a window cut short is not kept', async () => {
    let n = 0;
    const sw = new SubWindows({ run: async () => (n++, { out: 'WEBVTT\n\n00:00:01.000 --> 00:00:02.000\nhi\n', complete: n > 1 }) });
    const [a, b] = await Promise.all([sw.read('f', 's:0', 0), sw.read('f', 's:0', 0)]);
    expect(a).toBe(b);
    expect(n).toBe(1);
    await sw.read('f', 's:0', 0); // the first was cut short: read again
    expect(n).toBe(2);
    await sw.read('f', 's:0', 0);
    expect(n).toBe(2);
  });

  it.skipIf(!ffmpeg)('reads one window of a real file with absolute timestamps', async () => {
    const d = mkdtempSync(join(tmpdir(), 'subw-'));
    const srt = Array.from({ length: 50 }, (_, i) => `${i + 1}\n${ts(i * 5 + 1)} --> ${ts(i * 5 + 3)}\nLine ${i}\n`).join('\n');
    writeFileSync(join(d, 'a.srt'), srt);
    execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'testsrc=size=160x90:rate=24', '-i', join(d, 'a.srt'), '-map', '0:v', '-map', '1:s', '-c:v', 'libx264', '-preset', 'ultrafast', '-g', '48', '-c:s', 'srt', '-t', '250', join(d, 't.mkv')]);
    const vtt = await new SubWindows().read(join(d, 't.mkv'), 's:0', 2);
    const cues = parseVtt(vtt ?? '');
    expect(cues.map((c) => c.text)).toEqual(['Line 12', 'Line 13', 'Line 14', 'Line 15', 'Line 16', 'Line 17']);
    expect(cues[0]!.start).toBeCloseTo(61, 3);
  }, 30_000);
});

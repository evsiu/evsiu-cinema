import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { pgsParts, pgsPlace } from '../../web/src/player/subs';
import { activeCue, parsePgs } from '../../shared/subs/pgs';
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

  it('stops a read once everyone who asked for it has jumped away, and only then', async () => {
    const stopped: boolean[] = [];
    const sw = new SubWindows({
      run: (_a, _t, signal) =>
        new Promise((resolve, reject) => {
          const i = stopped.push(false) - 1;
          const t = setTimeout(() => resolve({ out: 'WEBVTT\n\n00:00:01.000 --> 00:00:02.000\nhi\n', complete: true }), 40);
          signal?.addEventListener('abort', () => (clearTimeout(t), (stopped[i] = true), reject(new Error('stopped'))));
        }),
    });
    const [a, b, c] = [new AbortController(), new AbortController(), new AbortController()];
    const one = sw.read('f', 's:0', 0, a.signal);
    const two = sw.read('f', 's:0', 0, b.signal);
    await Promise.resolve();
    a.abort();
    expect(await two).toContain('hi'); // the other one still waited
    expect(await one).toContain('hi');
    expect(stopped).toEqual([false]);
    const three = sw.read('f', 's:0', 5, c.signal);
    await new Promise((r) => setTimeout(r, 5));
    c.abort();
    const again = sw.read('f', 's:0', 5); // back at the same place: a new read, not the stopped one
    expect(await three).toBeNull();
    expect(stopped[1]).toBe(true);
    expect(await again).not.toBeNull();
    expect(stopped).toHaveLength(3);
    expect(sw.stats.failed).toBe(0);
    expect(await sw.read('f', 's:0', 9, c.signal)).toBeNull(); // gone before it began: nothing is read
    expect(stopped).toHaveLength(3);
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

  // Blu-ray bitmaps: a pick used to read the whole film before the first line showed
  it.skipIf(!ffmpeg)('reads one window of Blu-ray bitmaps, untouched, in the film\'s own time', async () => {
    const d = mkdtempSync(join(tmpdir(), 'subp-'));
    const sup = 'web/src/assets/media/reel.en.sup';
    execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'testsrc=size=160x90:rate=24', '-itsoffset', '58', '-i', sup, '-map', '0:v', '-map', '1:s', '-c:v', 'libx264', '-preset', 'ultrafast', '-g', '48', '-c:s', 'copy', '-t', '120', join(d, 't.mkv')]);
    const whole = parsePgs(readFileSync(sup)).filter((c) => c.objects.length);
    const sw = new SubWindows();
    // the first line runs from 58 to 70 s: across the edge of two windows, whole in both, once in the merged list
    const parts = pgsParts();
    // (read out of order, as after a jump back; the last line is wiped in window 3 only)
    for (const w of [3, 1, 2]) parts.add((await sw.readSup(join(d, 't.mkv'), 's:0', w))!);
    const all = parts.cues;
    expect(all.map((c) => Math.round(c.start))).toEqual(whole.map((c) => Math.round(c.start + 56)));
    expect(all.map((c) => Math.round(c.end))).toEqual(whole.map((c) => Math.round(c.end + 56)));
    const line = activeCue(all, 65)!.objects[0]!;
    expect([line.x, line.y, line.width, line.height]).toEqual([whole[0]!.objects[0]!.x, whole[0]!.objects[0]!.y, whole[0]!.objects[0]!.width, whole[0]!.objects[0]!.height]);
    expect(Buffer.from(line.rgba).equals(Buffer.from(whole[0]!.objects[0]!.rgba))).toBe(true);
  }, 30_000);

  it('Blu-ray bitmaps keep their shape on a picture cropped to its own shape', () => {
    // a 2.40:1 encode of a 1920x1080 disc: same scale both ways, centred
    expect(pgsPlace({ x: 0, y: 0, w: 1920, h: 800 }, { w: 1920, h: 1080 })).toEqual({ x: 0, y: -140, scale: 1 });
    expect(pgsPlace({ x: 0, y: 0, w: 3840, h: 2160 }, { w: 1920, h: 1080 })).toEqual({ x: 0, y: 0, scale: 2 });
  });
});

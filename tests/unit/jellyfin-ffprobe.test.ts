// the ffprobe Jellyfin runs on each new film (deploy/truenas/jellyfin-ffmpeg/ffprobe): a short look, and the long one only when it is needed
import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

const wrapper = resolve(__dirname, '../../deploy/truenas/jellyfin-ffmpeg/ffprobe');
let dir = '';
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'jf-ffprobe-'));
  // stands in for ffprobe: notes how far it was told to look and prints what was prepared for that
  writeFileSync(join(dir, 'real'), `#!/bin/sh\np=""; for a in "$@"; do [ "$p" = -analyzeduration ] && d=$a; p=$a; done\necho "$d" >> "${dir}/looks"\nprintf '%s\\n' "$@" > "${dir}/args"\n[ -e "${dir}/fail-$d" ] && exit 1\ncat "${dir}/$d.json"\n`);
  chmodSync(join(dir, 'real'), 0o755);
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

type Stream = Record<string, unknown>;
const video = (o: Stream = {}): Stream => ({ codec_name: 'hevc', codec_type: 'video', width: 3840, height: 2160, pix_fmt: 'yuv420p10le', disposition: { default: 1, attached_pic: 0 }, ...o });
const audio = (o: Stream = {}): Stream => ({ codec_name: 'dts', codec_type: 'audio', sample_fmt: 's32p', sample_rate: '48000', channels: 8, disposition: { default: 1, attached_pic: 0 }, ...o });
const pgs = (o: Stream = {}): Stream => ({ codec_name: 'hdmv_pgs_subtitle', codec_type: 'subtitle', disposition: { default: 0, attached_pic: 0 }, tags: { language: 'eng' }, ...o });
const sized = { width: 1920, height: 1080 };

/** ffprobe prints JSON with 4 spaces, the first frame before the streams */
const json = (streams: Stream[]) => JSON.stringify({ frames: [{ media_type: 'video', width: 1, pix_fmt: 'unknown' }], streams: streams.map((s, index) => ({ index, ...s })), chapters: [], format: { nb_streams: streams.length } }, null, 4);
const film = 'file:/media/movies/A Film (2016)/A Film (2016) $5 "WEBDL"-2160p.mkv';
const asked = (input = film, look = '200M') => ['-analyzeduration', look, '-probesize', '1G', '-i', input, '-threads', '0', '-v', 'warning', '-print_format', 'json', '-show_streams', '-show_chapters', '-show_format', '-show_frames', '-only_first_vframe'];
function probe(short: Stream[], long: Stream[], args = asked(), env: Record<string, string> = {}) {
  writeFileSync(join(dir, '5M.json'), json(short));
  writeFileSync(join(dir, '200M.json'), json(long));
  const out = execFileSync('sh', [wrapper, ...args], { env: { ...process.env, EVSIU_FF_REALPROBE: join(dir, 'real'), EVSIU_FF_OFFFILE: join(dir, 'off'), ...env }, encoding: 'utf8' });
  return { streams: (JSON.parse(out) as { streams: Stream[] }).streams, looks: readFileSync(join(dir, 'looks'), 'utf8').trim().split('\n') };
}

describe('jellyfin ffprobe wrapper', () => {
  it('a 4K film with Blu-ray subtitles is read from its first seconds alone', () => {
    const r = probe([video(), audio(), pgs()], [video(), audio(), pgs(sized)]);
    expect(r.looks).toEqual(['5M']);
    expect(r.streams).toHaveLength(3);
    // everything else is what Jellyfin asked for, the file's name in one piece
    expect(readFileSync(join(dir, 'args'), 'utf8').trimEnd().split('\n')).toEqual(asked(film, '5M'));
  });
  it('the long look comes when the short one left out something that counts', () => {
    const full = [video(), audio(), pgs(sized)];
    for (const short of [
      [video({ width: 0, height: 0 }), audio()],
      [video({ pix_fmt: 'unknown' }), audio()],
      [video(), audio({ sample_fmt: 'unknown' })],
      [video(), audio(), audio({ channels: 0 })],
      [],
    ]) {
      rmSync(join(dir, 'looks'), { force: true });
      const r = probe(short, full);
      expect(r.looks).toEqual(['5M', '200M']);
      expect(r.streams).toHaveLength(3);
    }
  });
  it('an old 4:3 film with Blu-ray subtitles keeps the size of its subtitles', () => {
    const old = video({ width: 1440, height: 1080 });
    expect(probe([old, audio(), pgs()], [old, audio(), pgs(sized)]).streams[2]).toMatchObject(sized);
    rmSync(join(dir, 'looks'));
    expect(probe([old, audio(), pgs(sized)], []).looks).toEqual(['5M']);
  });
  it('a cover picture is not the film\'s picture, and music has none', () => {
    const cover = video({ codec_name: 'mjpeg', width: 600, height: 900, disposition: { attached_pic: 1 } });
    expect(probe([video(), audio(), pgs(), cover], []).looks).toEqual(['5M']);
  });
  it('a short look that fails is not the answer', () => {
    writeFileSync(join(dir, 'fail-5M'), '');
    expect(probe([], [video(), audio()]).streams).toHaveLength(2);
  });
  it('live channels, recordings and other questions are passed on as they are', () => {
    for (const a of [asked('http://tv/1.ts'), asked('file:/media/sports/a.ts')]) {
      rmSync(join(dir, 'looks'), { force: true });
      expect(probe([], [video()], a).looks).toEqual(['200M']);
    }
  });
  it('can be switched off with the whole wrapper', () => {
    expect(probe([video(), audio()], [video(), audio()], asked(), { EVSIU_FF_OFF: '1' }).looks).toEqual(['200M']);
    rmSync(join(dir, 'looks'));
    writeFileSync(join(dir, 'off'), '');
    expect(probe([video(), audio()], [video(), audio()]).looks).toEqual(['200M']);
    expect(existsSync(wrapper)).toBe(true);
  });
});

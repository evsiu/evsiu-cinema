import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { alignToVideo, audioIdsOfInit, dropEdits, shiftTracks, stripAudioInit, stripAudioSegment, trackEdits } from '../../server/src/playback/fmp4';

const hasFfmpeg = (() => {
  try {
    execFileSync('ffmpeg', ['-version'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
})();

describe.skipIf(!hasFfmpeg)('fMP4 audio stripping', () => {
  const dir = mkdtempSync(join(tmpdir(), 'fmp4-'));
  afterAll(() => rmSync(dir, { recursive: true, force: true }));
  const make = (name: string, extra: string[]) => {
    const d = join(dir, name);
    execFileSync('sh', ['-c', `mkdir -p ${d} && ffmpeg -v error -f lavfi -i testsrc=size=160x90:rate=24:duration=9 -f lavfi -i sine=frequency=440:sample_rate=48000:duration=9 -c:v libx264 -g 24 -c:a aac ${extra.join(' ')} -f hls -hls_time 3 -hls_playlist_type vod -hls_segment_type fmp4 -hls_fmp4_init_filename init.mp4 -hls_segment_filename ${d}/%d.m4s ${d}/p.m3u8`]);
    return d;
  };
  const probe = (f: string) =>
    (JSON.parse(execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'stream=codec_type', '-of', 'json', f]).toString()).streams as { codec_type: string }[]).map((s) => s.codec_type);
  const frames = (f: string) => execFileSync('ffprobe', ['-v', 'error', '-select_streams', 'v', '-count_frames', '-show_entries', 'stream=nb_read_frames', '-of', 'csv=p=0', f]).toString().trim();
  const videoHash = (f: string) => execFileSync('sh', ['-c', `ffmpeg -v error -i ${f} -map 0:v -c copy -f md5 -`]).toString().trim();

  for (const [name, extra] of [['default', []], ['bframes', ['-bf', '2']], ['mono', ['-ac', '1']]] as const) {
    it(`removes the audio and keeps every video frame (${name})`, () => {
      const d = make(name, [...extra]);
      const init = readFileSync(join(d, 'init.mp4'));
      const ids = audioIdsOfInit(init)!;
      expect(ids.size).toBe(1);
      const vInit = stripAudioInit(init)!;
      expect(vInit).toBeTruthy();
      for (const seg of readdirSync(d).filter((x) => x.endsWith('.m4s'))) {
        const orig = readFileSync(join(d, seg));
        const v = stripAudioSegment(orig, ids)!;
        expect(v).toBeTruthy();
        expect(v.length).toBeLessThan(orig.length);
        const a = join(dir, `${name}-orig.mp4`);
        const b = join(dir, `${name}-video.mp4`);
        execFileSync('sh', ['-c', `cat ${join(d, 'init.mp4')} ${join(d, seg)} > ${a}`]);
        execFileSync('sh', ['-c', `cat > ${b}`], { input: Buffer.concat([vInit, v]) });
        expect(probe(a)).toEqual(['video', 'audio']);
        expect(probe(b)).toEqual(['video']);
        expect(frames(b)).toBe(frames(a));
        expect(videoHash(b)).toBe(videoHash(a));
        // decodes cleanly
        execFileSync('ffmpeg', ['-v', 'error', '-xerror', '-i', b, '-f', 'null', '-']);
      }
    });
  }
  it('refuses what it does not understand', () => {
    expect(stripAudioInit(Buffer.from('nonsense'))).toBeNull();
    expect(stripAudioSegment(Buffer.from('nonsense'), new Set([2]))).toBeNull();
  });
});

// A/V sync: edit lists baked into the fragment times (fmp4.ts trackEdits / dropEdits / shiftTracks / alignToVideo)
describe.skipIf(!hasFfmpeg)('fMP4 timeline: edit lists baked in', () => {
  const dir = mkdtempSync(join(tmpdir(), 'fmp4t-'));
  afterAll(() => rmSync(dir, { recursive: true, force: true }));
  let init = Buffer.alloc(0);
  beforeAll(() => {
    execFileSync('sh', ['-c', `ffmpeg -v error -f lavfi -i testsrc=size=160x90:rate=24:duration=6 -f lavfi -i sine=frequency=440:sample_rate=48000:duration=6 -c:v libx264 -bf 2 -g 24 -c:a aac -f hls -hls_time 3 -hls_playlist_type vod -hls_segment_type fmp4 -hls_fmp4_init_filename init.mp4 -hls_segment_filename ${dir}/%d.m4s ${dir}/p.m3u8`]);
    init = readFileSync(join(dir, 'init.mp4'));
  });
  const tfdts = (b: Buffer) => {
    const out: number[] = [];
    for (let i = b.indexOf('tfdt'); i >= 0; i = b.indexOf('tfdt', i + 4)) out.push(b[i + 4] === 1 ? Number(b.readBigUInt64BE(i + 8)) : b.readUInt32BE(i + 8));
    return out;
  };
  it('reads the B-frame delay of the video and the AAC priming of the audio', () => {
    const e = trackEdits(init)!;
    const v = e.find((x) => x.handler === 'vide')!;
    const a = e.find((x) => x.handler === 'soun')!;
    expect(v.mediaSec).toBeGreaterThan(0.04); // 1-2 frames at 24 fps of B-frame delay
    expect(v.mediaSec).toBeLessThan(0.1);
    expect(Math.abs(v.shiftSec)).toBeLessThan(0.1); // ffmpeg pairs it with an empty edit of about the same length
    expect([0, 1024 / 48000].some((p) => Math.abs(a.mediaSec - p) < 1e-4)).toBe(true); // ffmpeg HLS fMP4: no priming edit (the sidecar then uses AAC_PRIMING_SEC), other muxers: 1024 samples
  });
  it('moves the audio onto the picture and removes every edit list', () => {
    const e = trackEdits(init)!;
    const shifts = alignToVideo(e);
    const a = e.find((x) => x.handler === 'soun')!;
    const v = e.find((x) => x.handler === 'vide')!;
    expect(shifts.get(a.id)).toBe(Math.round((v.shiftSec - a.shiftSec) * a.timescale));
    expect(shifts.has(v.id)).toBe(false);
    const seg = readFileSync(join(dir, '1.m4s'));
    const moved = shiftTracks(seg, shifts)!;
    expect(moved.length).toBe(seg.length);
    const [before, after] = [tfdts(seg), tfdts(moved)];
    expect(after.filter((x, i) => x !== before[i]).length).toBe(1); // only the audio traf moved
    const clean = dropEdits(init)!;
    expect(clean.length).toBe(init.length);
    expect(trackEdits(clean)!.every((x) => x.shiftSec === 0)).toBe(true);
    // still a valid file with both tracks
    const types = JSON.parse(execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'stream=codec_type', '-of', 'json', join(dir, 'init.mp4')]).toString()).streams.map((x: { codec_type: string }) => x.codec_type);
    expect(types.sort()).toEqual(['audio', 'video']);
  });
  it('moves a time below zero as a signed tfdt (how Jellyfin writes it) and back without loss', () => {
    const seg0 = readFileSync(join(dir, '0.m4s'));
    const a = trackEdits(init)!.find((x) => x.handler === 'soun')!;
    const below = shiftTracks(seg0, new Map([[a.id, -10_000_000]]))!;
    expect(below).not.toBeNull();
    expect(shiftTracks(below, new Map([[a.id, 10_000_000]]))!.equals(seg0)).toBe(true);
  });
});

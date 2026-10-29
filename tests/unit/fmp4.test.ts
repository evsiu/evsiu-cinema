import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { audioIdsOfInit, stripAudioInit, stripAudioSegment } from '../../server/src/fmp4';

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

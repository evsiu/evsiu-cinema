// The plain MP4 head of a finished trailer clip (server/src/playback/clipHead.ts). That every frame and time stays the same is checked with real
// ffmpeg clips in tests/contract/preview.test.ts; here: the layouts it must leave alone.
import { execFileSync } from 'node:child_process';
import { describe, expect, it } from 'vitest';
import { plainHead } from '../../server/src/playback/clipHead';

const clip = (...flags: string[]) =>
  execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'testsrc=s=64x36:r=24', '-f', 'lavfi', '-i', 'sine=440:r=48000', '-t', '3', '-c:v', 'libx264', '-preset', 'ultrafast', '-bf', '2', '-g', '24', '-pix_fmt', 'yuv420p', '-c:a', 'aac', ...flags, '-f', 'mp4', 'pipe:1'], { maxBuffer: 1e8 });
const MADE = ['-movflags', 'frag_keyframe+empty_moov+default_base_moof+delay_moov', '-use_editlist', '0'];

describe('the plain head of a clip', () => {
  const ours = clip(...MADE);
  it('is made for a clip as the server cuts them', () => {
    const h = plainHead(ours)!;
    expect(h.head.toString('latin1', h.head.length - 4)).toBe('mdat');
    expect(h.head.readUInt32BE(h.head.length - 8)).toBe(8 + ours.length - h.from);
    expect(h.head.includes('mvex')).toBe(false);
  });
  it.each([
    ['one cut short', ours.subarray(0, ours.length - 100)],
    ['one without blocks', ours.subarray(0, plainHead(ours)!.from)],
    ['nothing', Buffer.alloc(0)],
    ['no MP4', Buffer.alloc(5000, 0x47)],
    ['one with an edit list', clip('-movflags', 'frag_keyframe+empty_moov+default_base_moof+delay_moov', '-use_editlist', '1')],
    ['frames counted from the start of the file', clip('-movflags', 'frag_keyframe+empty_moov', '-use_editlist', '0')],
  ])('leaves %s as it is', (_n, b) => expect(plainHead(b)).toBeNull());
});

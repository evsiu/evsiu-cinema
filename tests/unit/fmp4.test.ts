import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { streamPiece } from '../../server/src/playback/piecestream';
import { FragmentRewriter, alignToVideo, audioIdsOfInit, dropEdits, shiftTracks, stripAudioInit, stripAudioSegment, trackEdits } from '../../server/src/playback/fmp4';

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

// Streaming rewrite (FragmentRewriter): the proxy sends each piece as it arrives; the bytes must equal the buffered edit
describe.skipIf(!hasFfmpeg)('fMP4 streaming rewrite', () => {
  const dir = mkdtempSync(join(tmpdir(), 'fmp4s-'));
  afterAll(() => rmSync(dir, { recursive: true, force: true }));
  // a seeded random split, so a failure repeats
  const splits = (b: Buffer, seed: number) => {
    const out: Buffer[] = [];
    let s = seed;
    for (let i = 0; i < b.length; ) {
      s = (s * 1103515245 + 12345) >>> 0;
      const n = 1 + (s % (seed % 3 === 0 ? 7 : 4000));
      out.push(b.subarray(i, i + n));
      i += n;
    }
    return out;
  };
  const stream = (b: Buffer, opts: ConstructorParameters<typeof FragmentRewriter>[0], seed: number) => {
    const r = new FragmentRewriter(opts);
    const out: Buffer[] = [];
    for (const c of splits(b, seed)) {
      const o = r.push(c);
      if (!o) return null;
      out.push(...o);
    }
    const all = Buffer.concat(out);
    expect(r.end()).toBe(true);
    expect(r.out).toBe(all.length);
    return all;
  };
  const cases: [string, string][] = [
    ['hls', `-f hls -hls_time 3 -hls_playlist_type vod -hls_segment_type fmp4 -hls_fmp4_init_filename init.mp4 -hls_segment_filename DIR/%d.m4s DIR/p.m3u8`],
    // many moof+mdat pairs in one piece (what Jellyfin's longer pieces look like), default-base-is-moof
    ['frags', `-movflags frag_keyframe+empty_moov+default_base_moof -frag_duration 300000 DIR/f.mp4`],
    // an absolute base-data-offset in every tfhd (no default-base-is-moof)
    ['absolute', `-movflags frag_keyframe+empty_moov -frag_duration 300000 DIR/f.mp4`],
  ];
  for (const [name, out] of cases) {
    it(`streams the same bytes as the buffered edit, split anywhere (${name})`, () => {
      const d = join(dir, name);
      execFileSync('sh', ['-c', `mkdir -p ${d} && ffmpeg -v error -f lavfi -i testsrc=size=160x90:rate=24:duration=6 -f lavfi -i sine=frequency=440:sample_rate=48000:duration=6 -c:v libx264 -bf 2 -g 24 -c:a aac ${out.replaceAll('DIR', d)}`]);
      const files = readdirSync(d).filter((x) => x.endsWith('.m4s') || x === 'f.mp4');
      const init = readFileSync(join(d, name === 'hls' ? 'init.mp4' : 'f.mp4'));
      const ids = audioIdsOfInit(init)!;
      const shift = alignToVideo(trackEdits(init)!);
      shift.set([...ids][0], 1234); // a move that shows, whatever ffmpeg wrote
      for (const f of files) {
        const seg = readFileSync(join(d, f));
        for (const seed of [1, 2, 3, 7, 99]) {
          expect(stream(seg, { audioIds: ids }, seed)!.equals(stripAudioSegment(seg, ids)!)).toBe(true);
          expect(stream(seg, { shift }, seed)!.equals(shiftTracks(seg, shift)!)).toBe(true);
          expect(stream(seg, { audioIds: ids, shift }, seed)!.equals(stripAudioSegment(shiftTracks(seg, shift)!, ids)!)).toBe(true);
          expect(stream(seg, {}, seed)!.equals(seg)).toBe(true);
        }
      }
    });
  }
  it('says when a piece was cut off, and refuses what it does not understand', () => {
    const r = new FragmentRewriter({ audioIds: new Set([2]) });
    expect(r.push(Buffer.from([0, 0, 0, 16, 0x66, 0x72, 0x65, 0x65, 1, 2]))).toEqual([]);
    expect(r.end()).toBe(false);
    expect(new FragmentRewriter({}).push(Buffer.from([0, 0, 0, 16, 0x6d, 0x64, 0x61, 0x74, 0, 0, 0, 0, 0, 0, 0, 0]))).toBeNull(); // mdat with no moof
    expect(new FragmentRewriter({}).push(Buffer.from([0, 0, 0, 3, 0x66, 0x72, 0x65, 0x65]))).toBeNull();
  });
});

describe.skipIf(!hasFfmpeg)('piece streaming through the proxy (streamPiece)', () => {
  const dir = mkdtempSync(join(tmpdir(), 'fmp4p-'));
  afterAll(() => rmSync(dir, { recursive: true, force: true }));
  let init = Buffer.alloc(0);
  let seg = Buffer.alloc(0);
  beforeAll(() => {
    execFileSync('sh', ['-c', `ffmpeg -v error -f lavfi -i testsrc=size=160x90:rate=24:duration=6 -f lavfi -i sine=frequency=440:sample_rate=48000:duration=6 -c:v libx264 -g 24 -c:a aac -f hls -hls_time 3 -hls_playlist_type vod -hls_segment_type fmp4 -hls_fmp4_init_filename init.mp4 -hls_segment_filename ${dir}/%d.m4s ${dir}/p.m3u8`]);
    init = readFileSync(join(dir, 'init.mp4'));
    seg = readFileSync(join(dir, '1.m4s'));
  });
  const res = (b: Buffer, step = 1000, cutAt = Infinity) =>
    new Response(
      new ReadableStream<Uint8Array>({
        start(c) {
          for (let i = 0; i < Math.min(b.length, cutAt); i += step) c.enqueue(new Uint8Array(b.subarray(i, Math.min(i + step, b.length, cutAt))));
          c.close();
        },
      }),
    );
  const drain = async (r: NodeJS.ReadableStream) => {
    const out: Buffer[] = [];
    for await (const c of r) out.push(c as Buffer);
    return Buffer.concat(out);
  };
  it('sends the same bytes as the buffered edit', async () => {
    const ids = audioIdsOfInit(init)!;
    const p = await streamPiece(res(seg), { audioIds: ids });
    expect(p.body).toBeTruthy();
    expect((await drain(p.body!)).equals(stripAudioSegment(seg, ids)!)).toBe(true);
  });
  it('hands back the whole piece when the layout is not understood', async () => {
    const odd = Buffer.concat([Buffer.from([0, 0, 0, 16, 0x6d, 0x64, 0x61, 0x74]), Buffer.alloc(8), seg]);
    const p = await streamPiece(res(odd, 7), { audioIds: new Set([2]) });
    expect(p.body).toBeUndefined();
    expect(p.raw!.equals(odd)).toBe(true);
  });
  it('errors a piece cut off inside a box', async () => {
    const p = await streamPiece(res(seg, 1000, seg.length - 100), { audioIds: audioIdsOfInit(init)! });
    await expect(drain(p.body!)).rejects.toThrow(/inside a box/);
  });
});

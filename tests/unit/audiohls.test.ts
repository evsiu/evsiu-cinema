import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { AudioSidecar, CODEC_STRING, fileAudioSpec, PRIMING_SEC, SEG_SEC, audioCodecArgs, audioFilter, FOLD_51, FOLD_STEREO, audioPlaylist, audioShiftTicks, ffmpegArgs, segmentOf, shiftTfdt, withAudioRenditions } from '../../server/src/playback/audiohls';

const MASTER = [
  '#EXTM3U',
  '#EXT-X-STREAM-INF:BANDWIDTH=7872000,AVERAGE-BANDWIDTH=7872000,VIDEO-RANGE=SDR,CODECS="avc1.64002A,mp4a.40.2",RESOLUTION=1920x1080,FRAME-RATE=23.976',
  'main.m3u8?DeviceId=x&MediaSourceId=abc&PlaySessionId=ps&api_key=SECRET',
  '',
].join('\n');
const R = [
  { index: 1, name: 'Deutsch - AC3', lang: 'deu', isDefault: false },
  { index: 2, name: 'English - DTS', lang: 'eng', isDefault: true },
];

describe('audio renditions in the master playlist', () => {
  const out = withAudioRenditions(MASTER, R, 2, (rel) => `/api/stream/T/videos/abc/${rel}`, (i) => `/api/stream/T/evsiu/a/${i}.m3u8`)!;
  it('adds one EXT-X-MEDIA per track, the chosen one default', () => {
    const media = out.split('\n').filter((l) => l.startsWith('#EXT-X-MEDIA:'));
    expect(media).toHaveLength(2);
    expect(media[0]).toContain('NAME="Deutsch - AC3"');
    expect(media[0]).toContain('DEFAULT=NO');
    expect(media[1]).toContain('DEFAULT=YES');
    expect(media[1]).toContain('URI="/api/stream/T/evsiu/a/2.m3u8"');
  });
  it('points the variant at the audio group and declares the codec of our renditions', () => {
    const inf = out.split('\n').find((l) => l.startsWith('#EXT-X-STREAM-INF'))!;
    expect(inf).toContain('AUDIO="evsiu-aud"');
    expect(inf).toContain('CODECS="avc1.64002A,mp4a.40.2"');
    const ac3 = withAudioRenditions(MASTER.replace('mp4a.40.2', 'ec-3'), R, 2, (x) => x, () => 'u')!;
    expect(ac3).toContain('CODECS="avc1.64002A,mp4a.40.2"');
  });
  it('rewrites the variant URL and strips the api key', () => {
    expect(out).toContain('/api/stream/T/videos/abc/main.m3u8?DeviceId=x&MediaSourceId=abc&PlaySessionId=ps');
    expect(out).not.toContain('SECRET');
  });
  it('returns null for a master without a variant', () => {
    expect(withAudioRenditions('#EXTM3U\n', R, 1, (x) => x, () => 'x')).toBeNull();
  });
});

describe('audio playlist', () => {
  it('covers the whole runtime with fixed 3.84 s segments', () => {
    const p = audioPlaylist(13, '/b');
    expect(p).toContain('#EXT-X-MAP:URI="/b/init.mp4"');
    expect(p.match(/#EXTINF/g)).toHaveLength(4);
    expect(p).toContain('/b/3.m4s');
    expect(p).toContain('#EXT-X-ENDLIST');
    expect(segmentOf(3.85)).toBe(1);
    expect(segmentOf(0)).toBe(0);
  });
  it('maps the requested track and starts at the segment boundary', () => {
    const a = ffmpegArgs('/m/f.mkv', 2, 10, '/d', 4);
    expect(a).toContain('0:2');
    expect(a[a.indexOf('-ss') + 1]).toBe((10 * SEG_SEC).toFixed(3));
    expect(a[a.indexOf('-start_number') + 1]).toBe('60');
    expect(a.indexOf('-readrate')).toBeLessThan(a.indexOf('-i'));
    // A/V sync: no -copyts (the MP4 muxer re-based it to the track's first sample); a seek from 0 too, and the gap before a
    // late-starting track filled, so segment N always starts at N x 3.84 s of the file
    expect(a).not.toContain('-copyts');
    expect(a[a.indexOf('-af') + 1]).toBe('aresample=async=1:min_hard_comp=0.01:first_pts=0:rematrix_maxval=1');
    const z = ffmpegArgs('/m/f.mkv', 2, 0, '/d', 4);
    expect(z[z.indexOf('-ss') + 1]).toBe('0.000');
    expect(audioShiftTicks(0, 1024 / 48000, 0)).toBe(0);
    expect(audioShiftTicks(4, 1024 / 48000, 2 / 24)).toBe(Math.round((4 * SEG_SEC + 2 / 24 - 1024 / 48000) * 48000));
  });
});

describe('the file\'s own audio stream, not Jellyfin\'s Index (Spider-Man played Portuguese, 8 Dec)', () => {
  // two downloaded .srt files next to the movie: Jellyfin numbers them 0 and 1, every embedded stream moves up by 2
  const streams = [
    { Type: 'Subtitle', Index: 0, IsExternal: true },
    { Type: 'Subtitle', Index: 1, IsExternal: true },
    { Type: 'Video', Index: 2 },
    { Type: 'Audio', Index: 3 }, // English TrueHD = the file's stream 1, its first audio
    { Type: 'Audio', Index: 4 }, // English AC-3
    { Type: 'Audio', Index: 5 }, // Portuguese E-AC-3 = the file's stream 3
  ];
  it('maps by position among the file\'s own audio streams', () => {
    expect(fileAudioSpec(streams, 3)).toBe('a:0');
    expect(fileAudioSpec(streams, 5)).toBe('a:2');
    expect(fileAudioSpec(streams, 1)).toBeUndefined();
    const a = ffmpegArgs('/m/f.mkv', 'a:0', 0, '/d', 4);
    expect(a[a.indexOf('-map') + 1]).toBe('0:a:0');
  });
});

describe('rendition codec, bitrate and fold-down (rear-speaker crackle, 8 Dec)', () => {
  it('7.1 keeps sides and backs at full level behind a limiter; so does stereo', () => {
    expect(audioFilter(8, 6)).toBe(`${FOLD_51},alimiter=limit=0.891:attack=5:release=150:level=false,aresample=async=1:min_hard_comp=0.01:first_pts=0:rematrix_maxval=1`);
    expect(audioFilter(6, 2)).toBe(`${FOLD_STEREO},alimiter=limit=0.891:attack=5:release=150:level=false,aresample=async=1:min_hard_comp=0.01:first_pts=0:rematrix_maxval=1`);
    expect(audioFilter(8, 2)).toBe(audioFilter(6, 2)); // channels go by name: one mix for every layout
    expect(audioFilter(2, 2)).toBe('aresample=async=1:min_hard_comp=0.01:first_pts=0:rematrix_maxval=1');
    expect(audioFilter(undefined, 6)).not.toContain('pan=');
    const a = ffmpegArgs('/m/f.mkv', 1, 0, '/d', 4, 'aac', 6, 8);
    expect(a[a.indexOf('-af') + 1]).toContain('pan=5.1(side)');
    expect(a[a.indexOf('-ac') + 1]).toBe('6');
  });
  it('codec follows the device: E-AC-3 / Dolby Digital at disc rates, AAC 256 kbps stereo and 640 kbps 5.1', () => {
    expect(audioCodecArgs('aac', 2)).toEqual(['-c:a', 'aac', '-b:a', '256k']);
    expect(audioCodecArgs('aac', 6)).toEqual(['-c:a', 'aac', '-b:a', '640k']);
    expect(audioCodecArgs('eac3', 6)).toEqual(['-c:a', 'eac3', '-b:a', '640k']);
    expect(audioCodecArgs('ac3', 6)).toEqual(['-c:a', 'ac3', '-b:a', '640k']);
    const e = ffmpegArgs('/m/f.mkv', 1, 0, '/d', 4, 'eac3', 6, 6);
    expect(e[e.indexOf('-c:a') + 1]).toBe('eac3');
    expect(CODEC_STRING.eac3).toBe('ec-3');
    expect(PRIMING_SEC.eac3).toBeCloseTo(256 / 48000, 6);
    const m = withAudioRenditions(MASTER, R, 2, (x) => x, () => 'u', CODEC_STRING.eac3, 6)!;
    expect(m).toMatch(/CODECS="[^"]*ec-3"/);
    expect(m).not.toMatch(/CODECS="[^"]*mp4a/);
  });
});

const hasFfmpeg = (() => {
  try {
    execFileSync('ffmpeg', ['-version'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
})();

describe.skipIf(!hasFfmpeg)('AudioSidecar with real ffmpeg', () => {
  const dir = mkdtempSync(join(tmpdir(), 'audiohls-'));
  const file = join(dir, 'two.mkv');
  // 30 s of video with two different audio tracks (440 Hz, 880 Hz), 44.1 kHz and 48 kHz sources
  execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'testsrc=size=160x90:rate=24:duration=30', '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=44100:duration=30', '-f', 'lavfi', '-i', 'sine=frequency=880:sample_rate=48000:duration=30', '-map', '0', '-map', '1', '-map', '2', '-c:v', 'libx264', '-c:a', 'aac', file]);
  const side = new AudioSidecar({ cacheDir: dir, readRate: 0 });
  afterAll(() => {
    side.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const PRIMING = 1024 / 48000; // ffmpeg's AAC encoder delay
  /** the media decode time (tfdt) of a segment, in seconds: what the players place it by */
  const tfdt = (b: Buffer) => {
    const i = b.indexOf('tfdt');
    return (b[i + 4] === 1 ? Number(b.readBigUInt64BE(i + 8)) : b.readUInt32BE(i + 8)) / 48000;
  };
  const probe = (...parts: Buffer[]) => {
    const tmp = join(dir, 'cat.mp4');
    writeFileSync(tmp, Buffer.concat(parts));
    return JSON.parse(execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'stream=codec_name,sample_rate,channels,duration', '-of', 'json', tmp]).toString()).streams[0] as { codec_name: string; sample_rate: string; channels: number; duration: string };
  };
  it('makes an init segment and fixed-length AAC segments on an absolute timeline', async () => {
    const init = (await side.read('k-1', file, 1, 'init'))!;
    const s0 = (await side.read('k-1', file, 1, 0))!;
    const s1 = (await side.read('k-1', file, 1, 1))!;
    expect(init && s0 && s1).toBeTruthy();
    const a = probe(init, s0);
    expect(a.codec_name).toBe('aac');
    expect(a.sample_rate).toBe('48000');
    expect(a.channels).toBe(2);
    expect(Number(a.duration)).toBeCloseTo(SEG_SEC, 1);
    expect(tfdt(s0)).toBeCloseTo(0, 2); // (no video delay: the 21 ms of priming cannot go before 0)
    expect(tfdt(s1)).toBeCloseTo(SEG_SEC, 1);
    // the priming's edit list is baked in and removed: every player then hears the same timeline
    expect(init.includes(Buffer.from('edts'))).toBe(false); // (its bytes stay, inside a 'free' box of the same size)
  }, 60_000);
  it('a job started by a seek is moved to the right place on the timeline', async () => {
    const init = (await side.read('k-2', file, 2, 'init'))!;
    // on a picture presented 83 ms (2 frames at 24 fps) after its decode time, the job's priming moved out of the way
    const s4 = (await side.read('k-2', file, 2, 4, 0.0834))!;
    const s5 = (await side.read('k-2', file, 2, 5, 0.0834))!;
    expect(tfdt(s4)).toBeCloseTo(4 * SEG_SEC + 0.0834 - PRIMING, 3);
    expect(tfdt(s5)).toBeCloseTo(5 * SEG_SEC + 0.0834 - PRIMING, 2);
    expect(probe(init, s4).codec_name).toBe('aac');
    // going back before the job's start starts another job and is just as exact
    const s1 = (await side.read('k-2', file, 2, 1, 0.0834))!;
    expect(tfdt(s1)).toBeCloseTo(SEG_SEC + 0.0834 - PRIMING, 3);
  }, 60_000);
  it('an init request and segment requests that arrive together share one job and agree on timestamps', async () => {
    const [init, s2, s3] = await Promise.all([side.read('k-5', file, 2, 'init'), side.read('k-5', file, 2, 2), side.read('k-5', file, 2, 3)]);
    expect(init && s2 && s3).toBeTruthy();
    expect(tfdt(s2!)).toBeCloseTo(2 * SEG_SEC - PRIMING, 3);
    expect(tfdt(s3!)).toBeCloseTo(3 * SEG_SEC - PRIMING, 1);
    expect(side.active).toBeLessThanOrEqual(3);
  }, 60_000);
  it('a segment goes out in parts as it is made: whole frames, no gap, and byte for byte what a full read gives', async () => {
    /** [start, end) of every fragment, in 48 kHz ticks */
    const spans = (b: Buffer) => {
      const out: [number, number][] = [];
      for (let i = 0; i < b.length; i += b.readUInt32BE(i)) {
        const type = b.toString('latin1', i + 4, i + 8);
        expect(['moof', 'mdat']).toContain(type); // no 'styp' or 'sidx' of the small files
        if (type !== 'moof') continue;
        const m = b.subarray(i, i + b.readUInt32BE(i));
        const t = Math.round(tfdt(m) * 48000);
        out.push([t, t + m.readUInt32BE(m.indexOf('trun') + 8) * 1024]); // sample count x one AAC frame
      }
      return out;
    };
    for (const seg of [0, 2, 3]) {
      const got = (await side.open('k-p', file, 1, seg))!;
      const parts = [got.first];
      for await (const p of got.rest) parts.push(p);
      expect(parts).toHaveLength(6);
      const all = Buffer.concat(parts);
      expect(all.equals((await side.read('k-p', file, 1, seg))!)).toBe(true);
      const sp = parts.flatMap(spans);
      sp.slice(1).forEach(([from], i) => expect(from).toBe(sp[i][1]));
      expect(sp.at(-1)![1] - sp[0][0]).toBe(180 * 1024);
      // and the next segment follows on
      if (seg === 2) expect(spans((await side.read('k-p', file, 1, 3))!)[0][0]).toBe(sp.at(-1)![1]);
    }
    // the film ends inside its last segment (30 s = 7.8 segments): what there is, then a clean end
    const last = (await side.open('k-p', file, 1, 7))!;
    let n = 1;
    for await (const _ of last.rest) n += _ ? 1 : 0;
    expect(n).toBeGreaterThanOrEqual(5);
  }, 60_000);
  it('the first part does not wait for the rest of the segment, a job stopped half way is taken up again, and a sound that cannot go on is an error, not a short answer', async () => {
    const slow = new AudioSidecar({ cacheDir: join(dir, 'slow'), readRate: 1, ffmpeg: join(dir, 'slow-ffmpeg') });
    // read at playback speed from the first byte: a whole segment takes 3.84 s
    writeFileSync(join(dir, 'slow-ffmpeg'), '#!/bin/sh\nfor a; do shift; [ "$a" = 40 ] && a=0.1; set -- "$@" "$a"; done\nexec ffmpeg "$@"\n', { mode: 0o755 });
    try {
      const t0 = Date.now();
      const got = (await slow.open('s-1', file, 1, 3))!;
      expect(got.first.length).toBeGreaterThan(1000);
      expect(Date.now() - t0).toBeLessThan(2600);
      slow.killPlay('s-');
      let n = 1;
      for await (const _ of got.rest) n += _ ? 1 : 0;
      expect(n).toBe(6);
      const ac = new AbortController();
      const cut = (await slow.open('s-1', file, 1, 5, 0, ac.signal))!;
      ac.abort();
      await expect(
        (async () => {
          for await (const _ of cut.rest) void _;
        })(),
      ).rejects.toThrow(/half way/);
    } finally {
      slow.close();
    }
  }, 60_000);
  it('a sound that arrives slowly is not cut after 25 s: every part that comes starts the wait anew', async () => {
    let late = 0;
    const slow = new AudioSidecar({ cacheDir: join(dir, 'late'), readRate: 1, ffmpeg: join(dir, 'late-ffmpeg'), now: () => Date.now() + late });
    writeFileSync(join(dir, 'late-ffmpeg'), '#!/bin/sh\nfor a; do shift; [ "$a" = 40 ] && a=0.1; set -- "$@" "$a"; done\nexec ffmpeg "$@"\n', { mode: 0o755 });
    try {
      const got = (await slow.open('l-1', file, 1, 3))!;
      let n = 1;
      late += 15_000;
      for await (const _ of got.rest) {
        n += _ ? 1 : 0;
        late += 15_000; // 90 s in all
      }
      expect(n).toBe(6);
    } finally {
      slow.close();
    }
  }, 60_000);
  it('E-AC-3 renditions (devices that pass Dolby through) sit on the same timeline, with the AC-3 encoder delay', async () => {
    side.layout('k-e', 2, { codec: 'eac3', srcChannels: 1 });
    const init = (await side.read('k-e', file, 2, 'init'))!;
    const s1 = (await side.read('k-e', file, 2, 1))!;
    expect(probe(init, s1).codec_name).toBe('eac3');
    expect(tfdt(s1)).toBeCloseTo(SEG_SEC - 256 / 48000, 3);
  }, 60_000);
  it('a language copied as it is: the film\'s own frames, at the same spot whichever job made the piece', async () => {
    const src = join(dir, 'copy.mkv');
    execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'testsrc=size=160x90:rate=24:duration=30', '-f', 'lavfi', '-i', 'anoisesrc=r=48000:d=30:seed=1', '-map', '0', '-map', '1', '-map', '1', '-c:v', 'libx264', '-g', '120', '-c:a:0', 'eac3', '-c:a:1', 'aac', src]);
    const packets = (f: string, map: string) =>
      execFileSync('ffmpeg', ['-v', 'error', '-i', f, '-map', map, '-c', 'copy', '-f', 'data', '-'], { maxBuffer: 1 << 26 });
    for (const [codec, index] of [['eac3', 1], ['aac', 2]] as const) {
      const jumped = `k-c${index}a`, straight = `k-c${index}b`;
      for (const k of [jumped, straight]) side.layout(k, 2, { codec, srcChannels: 1, copy: true });
      const init = (await side.read(straight, src, index, 'init'))!;
      expect(probe(init, (await side.read(straight, src, index, 0))!).codec_name).toBe(codec);
      const s4 = (await side.read(jumped, src, index, 4, 0.0834))!; // a job started by a jump
      for (let i = 1; i < 4; i++) await side.read(straight, src, index, i, 0.0834);
      const same = (await side.read(straight, src, index, 4, 0.0834))!; // a job that ran from the start
      expect(Math.abs(tfdt(s4) - tfdt(same))).toBeLessThan(0.001); // (Matroska keeps whole milliseconds)
      expect(Math.abs(tfdt(s4) - (4 * SEG_SEC + 0.0834))).toBeLessThan(0.033); // within one sound frame of its place
      const piece = join(dir, 'piece.mp4');
      writeFileSync(piece, Buffer.concat([init, s4]));
      const cut = packets(piece, '0:a');
      expect(cut.length).toBeGreaterThan(1000);
      expect(packets(src, `0:${index}`).includes(cut)).toBe(true); // byte for byte the file's own sound
    }
  }, 60_000);
  it('a lossless stereo language stays lossless (FLAC), in whole frames', async () => {
    side.layout('k-f', 2, { codec: 'flac', srcChannels: 2 });
    const init = (await side.read('k-f', file, 2, 'init'))!;
    const s2 = (await side.read('k-f', file, 2, 2))!;
    expect(probe(init, s2).codec_name).toBe('flac');
    expect(CODEC_STRING.flac).toBe('flac'); // 'fLaC' is silent in Chromium 85 (Samsung 2022)
    expect(tfdt(s2)).toBeCloseTo(2 * SEG_SEC, 3);
  }, 60_000);
  it('a rendition named by its place among the file\'s audio streams reads that stream', async () => {
    // the file's streams: video 0, 440 Hz 1, 880 Hz 2 -> 'a:1' is the 880 Hz one, the same as stream 2
    const byIndex = (await side.read('k-m1', file, 2, 0))!;
    const bySpec = (await side.read('k-m2', file, 'a:1', 0))!;
    expect(bySpec.length).toBeGreaterThan(0);
    expect(Math.abs(bySpec.length - byIndex.length)).toBeLessThan(64);
  }, 60_000);
  it('an init segment in use is kept past 30 min; one unread for 30 min is swept', async () => {
    let t = 0;
    const s2 = new AudioSidecar({ cacheDir: join(dir, 'sweep'), readRate: 0, now: () => t });
    try {
      const initPath = join(dir, 'sweep', 'audio-hls', 'k-9-init', 'init.mp4');
      expect(await s2.read('k-9', file, 1, 'init')).toBeTruthy();
      // a film playing: a segment every few seconds, 40 minutes on
      for (let min = 5; min <= 40; min += 5) {
        t = min * 60_000;
        expect(await s2.read('k-9', file, 1, 0)).toBeTruthy();
        s2.sweep();
        await new Promise((r) => setTimeout(r, 100));
        expect(existsSync(initPath)).toBe(true);
      }
      // nobody has read it for 31 min: it goes
      t += 31 * 60_000;
      s2.sweep();
      await new Promise((r) => setTimeout(r, 200));
      expect(existsSync(initPath)).toBe(false);
    } finally {
      s2.close();
    }
  }, 60_000);
  it('different tracks are really different audio', async () => {
    const hz = (init: Buffer, seg: Buffer) => {
      writeFileSync(join(dir, 'h.mp4'), Buffer.concat([init, seg]));
      const pcm = execFileSync('ffmpeg', ['-v', 'error', '-i', join(dir, 'h.mp4'), '-f', 's16le', '-ac', '1', '-ar', '48000', '-'], { maxBuffer: 1 << 26 });
      let cross = 0;
      let prev = pcm.readInt16LE(0);
      for (let i = 2; i < pcm.length; i += 2) {
        const v = pcm.readInt16LE(i);
        if ((prev < 0) !== (v < 0)) cross++;
        prev = v;
      }
      return cross / 2 / (pcm.length / 2 / 48000);
    };
    const i1 = (await side.read('k-3', file, 1, 'init'))!;
    const s1 = (await side.read('k-3', file, 1, 1))!;
    const i2 = (await side.read('k-4', file, 2, 'init'))!;
    const s2 = (await side.read('k-4', file, 2, 1))!;
    expect(hz(i1, s1)).toBeGreaterThan(400);
    expect(hz(i1, s1)).toBeLessThan(480);
    expect(hz(i2, s2)).toBeGreaterThan(840);
    expect(hz(i2, s2)).toBeLessThan(920);
  }, 60_000);
});

describe.skipIf(!hasFfmpeg)('a seek while the old position is still being made (Frankenweenie froze 45 s, 10 Dec)', () => {
  const dir = mkdtempSync(join(tmpdir(), 'audioseek-'));
  const file = join(dir, 'long.mkv');
  // 150 s of audio: ~39 segments, so the old and new positions are out of each other's reach (more than 8 segments apart)
  execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000:duration=150', '-c:a', 'aac', file]);
  // an ffmpeg that takes 1.5 s to start, like one opening a file over the Usenet mount
  const slow = join(dir, 'slow-ffmpeg.sh');
  writeFileSync(slow, '#!/bin/sh\nsleep 1.5\nexec ffmpeg "$@"\n', { mode: 0o755 });
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  it('the newer request gets its sound at once; the abandoned older one gives way instead of restarting the job', async () => {
    const side = new AudioSidecar({ cacheDir: dir, readRate: 0, ffmpeg: slow });
    try {
      expect(await side.read('j-1', file, 0, 'init')).toBeTruthy();
      const old = side.read('j-1', file, 0, 30); // the player was here...
      await new Promise((r) => setTimeout(r, 300));
      const t0 = Date.now();
      const now = side.read('j-1', file, 0, 3); // ...and jumped back before segment 30 was ready
      const [o, n] = await Promise.all([old, now]);
      expect(n).toBeTruthy();
      expect(Date.now() - t0).toBeLessThan(8_000);
      expect(o).toBeNull();
      expect(side.active).toBe(1);
    } finally {
      side.close();
    }
  }, 60_000);

  it('warm: a language started ahead of a switch serves its first pick from the running job, never evicts a playing one, and stops if unused', async () => {
    const side = new AudioSidecar({ cacheDir: join(dir, 'w'), readRate: 0, ffmpeg: slow, maxJobs: 2 });
    try {
      expect(await side.warm('w-1', file, 0, 10)).toBe(true);
      expect(await side.warm('w-1', file, 0, 10)).toBe(false); // already running
      await new Promise((r) => setTimeout(r, 2_500)); // the menu is open for a moment
      const t0 = Date.now();
      expect(await side.read('w-1', file, 0, 10)).toBeTruthy();
      expect(Date.now() - t0).toBeLessThan(1_200); // no 1.5 s start: the warm job was already there
      expect(await side.read('w-2', file, 0, 0)).toBeTruthy(); // a playing track takes the second slot
      expect(await side.warm('w-3', file, 0, 5)).toBe(false); // no free slot: nothing is evicted
      expect(side.active).toBe(2);
      // unused warm jobs stop on their own
      expect(await side.warm('w-4', file, 0, 5, 300)).toBe(false);
    } finally {
      side.close();
    }
    const s2 = new AudioSidecar({ cacheDir: join(dir, 'w2'), readRate: 0, ffmpeg: slow });
    try {
      expect(await s2.warm('w-5', file, 0, 5, 300)).toBe(true);
      expect(s2.active).toBe(1);
      await new Promise((r) => setTimeout(r, 700));
      expect(s2.active).toBe(0);
    } finally {
      s2.close();
    }
  }, 60_000);

  it("a segment's job starts at once, beside the init run and the picture's delay (11 Dec: they used to run one after another)", async () => {
    const side = new AudioSidecar({ cacheDir: join(dir, 'p'), readRate: 0, ffmpeg: slow });
    try {
      // the picture's first piece (its delay) arrives 2 s later; the init run and the job each take the 1.5 s slow start
      const shift = new Promise<number>((r) => setTimeout(() => r(0), 2_000));
      const t0 = Date.now();
      expect(await side.read('p-1', file, 0, 12, shift)).toBeTruthy();
      // one after another: 1.5 (init) + 2 (shift) + 1.5 (job) = 5 s; side by side: ~2 s
      expect(Date.now() - t0).toBeLessThan(3_300);
    } finally {
      side.close();
    }
  }, 60_000);

  it("prestart: the Play starts the picked language's init and job, and the player's first requests join them", async () => {
    const side = new AudioSidecar({ cacheDir: join(dir, 'ps'), readRate: 0, ffmpeg: slow });
    try {
      side.prestart('q-1', file, 0, 20);
      side.prestart('q-1', file, 0, 20); // a second call changes nothing
      await new Promise((r) => setTimeout(r, 2_200)); // the player is still loading its playlists
      expect(side.active).toBe(1);
      const t0 = Date.now();
      const [init, seg] = await Promise.all([side.read('q-1', file, 0, 'init'), side.read('q-1', file, 0, 20)]);
      expect(init && seg).toBeTruthy();
      expect(Date.now() - t0).toBeLessThan(1_200); // no slow start left to pay
      expect(side.active).toBe(1);
      // a pick of the beginning instead ("Start over") just moves the job
      expect(await side.read('q-1', file, 0, 0)).toBeTruthy();
      expect(side.active).toBe(1);
    } finally {
      side.close();
    }
  }, 60_000);

  it('ahead: the next pieces of a warmed language come from its running job, and nothing else ever starts or keeps a job', async () => {
    const side = new AudioSidecar({ cacheDir: join(dir, 'ah'), readRate: 0, ffmpeg: slow, maxJobs: 2 });
    try {
      // no job for the language: nothing is started (it could take the playing language's slot)
      expect(await side.read('a-1', file, 0, 10, 0, undefined, true)).toBeNull();
      expect(side.active).toBe(0);
      expect(await side.warm('a-1', file, 0, 10, 2_500)).toBe(true);
      const got = await Promise.all([10, 11, 12].map((n) => side.read('a-1', file, 0, n, 0, undefined, true)));
      expect(got.every((b) => b && b.length > 0)).toBe(true);
      // far from the running job: not served, and the job is not moved
      expect(await side.read('a-1', file, 0, 35, 0, undefined, true)).toBeNull();
      expect(side.active).toBe(1);
      // read ahead only: the warm job still stops on its own when the language is not picked
      await new Promise((r) => setTimeout(r, 2_000));
      expect(side.active).toBe(0);
    } finally {
      side.close();
    }
  }, 60_000);

  it('a request the player dropped stops waiting at once', async () => {
    const side = new AudioSidecar({ cacheDir: join(dir, 'b'), readRate: 0, ffmpeg: slow });
    try {
      expect(await side.read('j-2', file, 0, 'init')).toBeTruthy();
      const gone = new AbortController();
      const t0 = Date.now();
      const r = side.read('j-2', file, 0, 20, 0, gone.signal);
      setTimeout(() => gone.abort(), 200);
      expect(await r).toBeNull();
      expect(Date.now() - t0).toBeLessThan(1_000);
    } finally {
      side.close();
    }
  }, 60_000);
});

describe.skipIf(!hasFfmpeg)('7.1 fold-down with real ffmpeg', () => {
  const peaks = (af: string) => {
    // a 0.9 full-scale tone in every one of the 8 channels, folded to 5.1: float samples, so nothing hides a value over 1
    const raw = execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000:duration=1', '-filter_complex', `[0]volume=7.2,asplit=8[a][b][c][d][e][f][g][h];[a][b][c][d][e][f][g][h]join=inputs=8:channel_layout=7.1,${af}`, '-ac', '6', '-f', 'f32le', '-c:a', 'pcm_f32le', '-'], { maxBuffer: 64 << 20 });
    const f = new Float32Array(raw.buffer, raw.byteOffset, raw.length / 4);
    const p = [0, 0, 0, 0, 0, 0];
    for (let i = 0; i < f.length; i++) p[i % 6] = Math.max(p[i % 6], Math.abs(f[i]));
    return p;
  };
  it("ffmpeg's own fold-down pushes the surround channels over full scale; ours is held at -1 dBFS", () => {
    const old = peaks('aresample=async=1:min_hard_comp=0.01:first_pts=0');
    expect(Math.max(old[4], old[5])).toBeGreaterThan(1.2);
    const now = peaks(audioFilter(8, 6));
    for (const v of now) expect(v).toBeLessThanOrEqual(0.91);
    expect(now[4]).toBeGreaterThan(0.85); // (each speaker's own level: tests/unit/speakers.test.ts)
  });
});

describe.skipIf(!hasFfmpeg)('surround to stereo loudness with real ffmpeg ("the volume is very low" on the iPad)', () => {
  const measure = (af: string, amp: number[]) => {
    const ins = amp.flatMap((a, i) => ['-f', 'lavfi', '-i', `anoisesrc=color=pink:amplitude=${a}:duration=6:seed=${i + 1}`]);
    const join = `${amp.map((_, i) => `[${i}]`).join('')}join=inputs=${amp.length}:channel_layout=5.1(side),${af}`;
    const raw = execFileSync('ffmpeg', ['-v', 'error', ...ins, '-filter_complex', join, '-ac', '2', '-f', 'f32le', '-c:a', 'pcm_f32le', '-'], { maxBuffer: 64 << 20 });
    const f = new Float32Array(raw.buffer, raw.byteOffset, raw.length / 4);
    let peak = 0;
    let sum = 0;
    for (const x of f) {
      peak = Math.max(peak, Math.abs(x));
      sum += x * x;
    }
    return { peak, rmsDb: 10 * Math.log10(sum / f.length) };
  };
  it('a film-like 5.1 mix plays ~7 dB louder than ffmpeg\'s normalised fold-down', () => {
    const film = [0.25, 0.25, 0.6, 0.1, 0.15, 0.15];
    const old = measure('aresample=async=1:min_hard_comp=0.01:first_pts=0:rematrix_maxval=1', film);
    const now = measure(audioFilter(6, 2), film);
    expect(now.rmsDb - old.rmsDb).toBeGreaterThan(6);
  });
  it('a full-scale scene in every channel is held at -1 dBFS (no clipping, no crackle)', () => {
    expect(measure(audioFilter(6, 2), [0.9, 0.9, 0.9, 0.9, 0.9, 0.9]).peak).toBeLessThanOrEqual(0.9);
  });
});

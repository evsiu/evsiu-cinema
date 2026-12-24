// Gapless audio-language switching (round 35).
//
// Jellyfin cannot serve "this audio track only" as HLS (its /Audio/{id}/main.m3u8 never maps AudioStreamIndex, so every
// language comes out as the file's first track), and a second muxed video stream per language is a whole extra video
// transcode. So the BFF serves the languages itself: one master playlist whose video variant is Jellyfin's own transcode
// and whose EXT-X-MEDIA audio renditions are small AAC-only fMP4 streams made here by ffmpeg straight from the file
// (-map 0:<track>, no video). hls.js / Media3 / AVPlayer then switch renditions the standard way: the new track is
// buffered at the playback position BEFORE the old audio is dropped, so neither picture nor sound stops.
//
// Segments are exactly 180 AAC frames (3.84 s at 48 kHz; also exactly 192 Opus frames) so every ffmpeg job — the first one, or the one started by a
// seek — cuts at the same boundaries and a seek never changes what segment N means.
//
// Timeline (A/V sync, measured by tests/av-sync): segment N starts at exactly N × 3.84 s of the FILE's timeline (zero = the
// file's start, as Jellyfin's video), whatever the audio track's own start: every job seeks with -ss (0 included) and pads
// the gap before a late-starting track with silence (aresample first_pts=0), instead of -copyts timestamps that the MP4
// muxer re-based to the job's first sample (a track starting 0.5 s late played 0.5 s early). The encoder's priming lives
// in an edit list that MSE ignores: it is baked into the fragment times and the edit list removed (server/src/playback/fmp4.ts),
// and the picture's own presentation delay is added so sound lands on Jellyfin's video as every player shows it.
import { keepCopyVariants } from './copyvariant';
import { spawn, type ChildProcess } from 'node:child_process';
import { mkdir, readFile, rm, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { dropEdits, trackEdits } from './fmp4';

export const SEG_SEC = 3.84;
/**
 * A segment is made and sent in this many parts of 0.64 s (30 AAC frames, 32 Opus, 20 Dolby: whole frames in each). After a jump into
 * a part of the film that isn't stored yet, the sound of 3.84 s of film means reading 20-30 MB of a 4K film first, and the sound was as
 * late as the picture (22 Dec, The Odyssey: 7.1 s and 7.4 s). The first part goes out after the first 0.64 s; the player adds the rest as it comes.
 */
export const SEG_PARTS = 6;
/** a jump this many segments past what the job has made waits for it; further ahead a new job is faster (the read is paced) */
const REACH = 3;

export interface AudioRendition {
  index: number;
  name: string;
  lang: string;
  isDefault: boolean;
  /** the track's own channel count (8 = 7.1: folded down with audioFilter) */
  channels?: number;
  /** the track inside the FILE, as ffmpeg names it ('a:1' = the file's second audio stream). Jellyfin's Index is not a file
   *  index: external files next to the video (downloaded .srt subtitles) are numbered first and push every embedded stream
   *  up (Spider-Man: Jellyfin's English track 3 was the file's Portuguese stream 3). */
  map?: string;
  /** the channels this language is sent with (renditionplan.ts); unset = the play's own number */
  out?: number;
  /** the file's own track, untouched (renditionplan.ts): nothing is encoded, Atmos stays Atmos */
  copy?: boolean;
  /** FLAC's sample depth, the same for every language (renditionplan.ts) */
  bits?: 16 | 24;
  /** a companion (server/src/pipeline/companions.ts): the language comes from ANOTHER copy of the title, lined up as tB = k * tA + c */
  file?: string;
  timeMap?: TimeMap;
}

/** where a second copy's audio sits on the library copy's timeline: tB = k * tA + c (k 1 = same speed; 23.976 / 25 = a PAL copy) */
export interface TimeMap {
  k: number;
  c: number;
}

/** an ffmpeg stream of input 0: a number (absolute stream index in the file) or a specifier such as 'a:1' */
export type StreamRef = number | string;

/** the file-level ffmpeg specifier of Jellyfin audio stream `index`: its position among the file's own (not external) audio streams */
export function fileAudioSpec(streams: { Type?: string | null; Index?: number; IsExternal?: boolean | null }[], index: number): string | undefined {
  const own = streams.filter((x) => x.Type === 'Audio' && !x.IsExternal && typeof x.Index === 'number').sort((a, b) => a.Index! - b.Index!);
  const n = own.findIndex((x) => x.Index === index);
  return n < 0 ? undefined : `a:${n}`;
}

/** absolute stream time → the 0-based segment holding it */
export const segmentOf = (sec: number): number => Math.max(0, Math.floor(sec / SEG_SEC));

/** VOD playlist for one audio rendition: every segment of the file, produced on demand by AudioSidecar */
export function audioPlaylist(durationSec: number, base: string): string {
  const n = Math.max(1, Math.ceil(durationSec / SEG_SEC));
  const out = ['#EXTM3U', '#EXT-X-PLAYLIST-TYPE:VOD', '#EXT-X-VERSION:7', `#EXT-X-TARGETDURATION:${Math.ceil(SEG_SEC)}`, '#EXT-X-MEDIA-SEQUENCE:0', '#EXT-X-INDEPENDENT-SEGMENTS', `#EXT-X-MAP:URI="${base}/init.mp4"`];
  for (let i = 0; i < n; i++) {
    const len = i === n - 1 ? Math.max(0.1, durationSec - i * SEG_SEC) : SEG_SEC;
    out.push(`#EXTINF:${len.toFixed(3)},`, `${base}/${i}.m4s`);
  }
  out.push('#EXT-X-ENDLIST', '');
  return out.join('\n');
}

/** add `ticks` (48 kHz) to the baseMediaDecodeTime of every fragment in an fMP4 segment (walks moof > traf > tfdt) */
export function shiftTfdt(b: Buffer, ticks: number): Buffer {
  const out = Buffer.from(b);
  const walk = (from: number, to: number, depth: number) => {
    let p = from;
    while (p + 8 <= to) {
      const size = out.readUInt32BE(p);
      const type = out.toString('latin1', p + 4, p + 8);
      if (size < 8 || p + size > to) return;
      if (type === 'moof' || type === 'traf') walk(p + 8, p + size, depth + 1);
      else if (type === 'tfdt') {
        if (out[p + 8] === 1) out.writeBigUInt64BE(out.readBigUInt64BE(p + 12) + BigInt(ticks), p + 12);
        else out.writeUInt32BE((out.readUInt32BE(p + 12) + ticks) >>> 0, p + 12);
      }
      p += size;
    }
  };
  walk(0, out.length, 0);
  return out;
}

const quote = (s: string) => s.replace(/["\r\n]/g, ' ').trim();

/**
 * Jellyfin's master (one variant, muxed audio) → the same variant with the audio renditions attached.
 * `variantUrl` turns Jellyfin's relative variant URI into the URL the player should fetch; `audioUri` is the playlist URL
 * of one rendition. Returns null when the master has no variant to attach to.
 */
export function withAudioRenditions(master: string, renditions: AudioRendition[], selected: number, variantUrl: (rel: string) => string, audioUri: (index: number) => string, audioCodec = 'mp4a.40.2', channels = 2): string | null {
  const lines = keepCopyVariants(master).split(/\r?\n/);
  const out: string[] = [];
  let attached = false;
  const media = renditions.map((r) => {
    const on = r.index === selected;
    return `#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="evsiu-aud",NAME="${quote(r.name) || `Track ${r.index}`}",LANGUAGE="${/^[a-z]{2,3}$/i.test(r.lang) && r.lang !== 'und' ? r.lang.toLowerCase() : 'und'}",DEFAULT=${on ? 'YES' : 'NO'},AUTOSELECT=YES,CHANNELS="${r.out ?? channels}",URI="${audioUri(r.index)}"`;
  });
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i];
    if (l.startsWith('#EXT-X-STREAM-INF:')) {
      if (!attached) {
        out.push('#EXT-X-INDEPENDENT-SEGMENTS', ...media);
        attached = true;
      }
      // the picture's codec plus the codec of OUR renditions (what Jellyfin muxes into the video no longer plays): the player
      // creates its audio buffer from this, so a missing or different audio codec here breaks the switch
      let a = l.replace(/CODECS="([^"]*)"/, (_m, c: string) => `CODECS="${[...c.split(',').filter((x) => !/^(mp4a|ac-3|ec-3|opus|flac|mp3|dts|alac|mlpa)/i.test(x.trim())), audioCodec].join(',')}"`);
      a = `${a},AUDIO="evsiu-aud"`;
      out.push(a);
      const uri = lines[i + 1];
      if (uri === undefined || uri.startsWith('#')) return null;
      out.push(variantUrl(uri.replace(/([?&])(api_key|ApiKey)=[^&]*&?/gi, '$1').replace(/[?&]$/, '')));
      i++;
      continue;
    }
    if (l.startsWith('#EXT-X-MEDIA:TYPE=AUDIO')) continue; // never mix Jellyfin's own groups with ours
    out.push(l);
  }
  return attached ? out.join('\n') : null;
}

interface Job {
  key: string;
  dir: string;
  start: number;
  proc: ChildProcess;
  done: boolean;
  lastUse: number;
  /** the request that started it (a sequence number: higher = asked later) */
  by: number;
  /** started ahead of a possible switch (warm): read at playback speed, and stopped soon unless a real request comes */
  warm?: boolean;
  /** ffmpeg reached the end of the file (exit code 0) */
  whole?: boolean;
}

/** a finished part's file and its job's first segment; 'end': the film ended before this part */
type PartAt = { path: string; startSeg: number } | 'end';

/** one segment request's limits: an absolute deadline (a wait in the lock or a followed restart never extends it), its place
 *  in the order requests arrived, and the player's connection (a request the player dropped stops waiting at once) */
interface SegAsk {
  until: number;
  /** the parts go out as they are made: each one that comes starts the wait anew (a slow line is no reason to cut a sound that is arriving) */
  each?: boolean;
  by: number;
  signal?: AbortSignal;
  /** fetched ahead of a possible switch (the Audio panel is open): served only from a job already running, never starts,
   *  moves or keeps one (a warm job still stops after warmMs unless the language is really picked) */
  ahead?: boolean;
}

export interface SidecarOpts {
  cacheDir: string;
  ffmpeg?: string;
  /** concurrent ffmpeg jobs (one per active rendition); the least recently used is stopped first */
  maxJobs?: number;
  /** a job nobody asked for in this long is stopped */
  idleMs?: number;
  /** input read speed relative to playback: enough to stay ahead and to buffer, never a whole-file read at line speed */
  readRate?: number;
  /** output codec (AAC everywhere; Opus only for the codec-limited test browser) */
  codec?: AudioCodec;
  now?: () => number;
}

/** ffmpeg command for one job: audio track `index` of `file`, from segment `startSeg` on */
// The codec follows the device (profile.ts transcodeAudioTarget): E-AC-3 where it passes through to the TV / soundbar,
// Dolby Digital where only that does ("Soundbar audio: Dolby Digital 5.1"), AAC elsewhere.
// FLAC for a lossless stereo track in a browser.
export type AudioCodec = 'aac' | 'opus' | 'eac3' | 'ac3' | 'flac';
/** bitrates: AAC about 107-128 kbps a channel (256 stereo, 640 for 5.1, the same as Dolby at disc rate) */
export function audioCodecArgs(c: AudioCodec, channels = 2, bits?: 16 | 24): string[] {
  if (c === 'opus') return ['-c:a', 'libopus', '-b:a', '160k'];
  if (c === 'eac3') return ['-c:a', 'eac3', '-b:a', channels > 2 ? '640k' : '256k'];
  if (c === 'ac3') return ['-c:a', 'ac3', '-b:a', channels > 2 ? '640k' : '224k'];
  // 45 whole frames per piece, so every job cuts at the same places. 24 bits said out loud: ffmpeg otherwise writes 32-bit FLAC, which
  // older engines (Samsung's 2022 TVs) can't decode: the film stopped with an error
  if (c === 'flac') return ['-c:a', 'flac', '-frame_size', '4096', '-strict', '-2', ...(bits === 16 ? ['-sample_fmt', 's16'] : ['-sample_fmt', 's32', '-bits_per_raw_sample', '24'])];
  return ['-c:a', 'aac', '-b:a', channels > 2 ? '640k' : channels === 2 ? '256k' : '160k'];
}

/** the HLS CODECS string of a rendition */
// ('flac', not the standard's 'fLaC': hls.js drops the audio tracks of a codec name the browser doesn't know, and engines before 2022 only
// know this one. The film then played in silence, with no error)
export const CODEC_STRING: Record<AudioCodec, string> = { aac: 'mp4a.40.2', eac3: 'ec-3', ac3: 'ac-3', opus: 'opus', flac: 'flac' };

/** ffmpeg's AAC encoder delay: 1024 samples at 48 kHz (Opus carries its pre-skip in dOps, which decoders apply) */
export const AAC_PRIMING_SEC = 1024 / 48000;
/** encoder delay per codec (measured with a click at a known sample: AAC 1024, AC-3 / E-AC-3 256) */
export const PRIMING_SEC: Record<AudioCodec, number> = { aac: AAC_PRIMING_SEC, eac3: 256 / 48000, ac3: 256 / 48000, opus: 0, flac: 0 };

/**
 * The fold-down: more channels than the device takes, every one of them still heard (22 Dec: Edison heard "only dialogue, no background";
 * tests/unit/speakers.test.ts: a tone per speaker). ffmpeg's own mixes were not usable: normalised they play 5 to 10 dB low, unnormalised they pass full scale
 * and crackle. Ours until then halved both surrounds of a 7.1 track (-6 dB against the dialogue) and named channels by position, which put
 * a 6.1 track's right surround nowhere and its left one on the right.
 *
 * Channels go by NAME: ffmpeg leaves out the ones a track doesn't have, so one line fits every layout (5.0, 5.1, 6.1, 7.1, quad...).
 *  - to 5.1: backs join their own side at full level, a single back channel goes to both sides at -3 dB; the fronts and the bass untouched
 *  - a track with its own height speakers (5.1.2, 7.1.4; Atmos inside TrueHD or Dolby Digital Plus is not one: it decodes to 7.1 or 5.1):
 *    front heights join the fronts, side and rear heights the surrounds, at -3 dB. Until 23 Dec 2026 they were left out
 *  - to stereo: the standard Lo/Ro weights (fronts 1, centre and surrounds -3 dB), plus the bass channel at -6 dB in each speaker, which
 *    the two speakers add up to its own level (the standard leaves it out, and explosions went thin)
 * A look-ahead limiter at -1 dBFS catches the loud moments that add up past full scale. It turns all channels down together, so the
 * balance stays.
 */
const LIMIT = 'alimiter=limit=0.891:attack=5:release=150:level=false';
// (the same two lines stand in deploy/truenas/jellyfin-ffmpeg/ffmpeg, for what Jellyfin converts itself; tests/unit/speakers.test.ts compares)
export const FOLD_51 = 'pan=5.1(side)|FL=FL+FLC+0.707*WL+0.707*TFL+0.5*TFC|FR=FR+FRC+0.707*WR+0.707*TFR+0.5*TFC|FC=FC|LFE=LFE|SL=SL+BL+SDL+0.707*WL+0.707*BC+0.707*TSL+0.707*TBL+0.5*TBC+0.5*TC|SR=SR+BR+SDR+0.707*WR+0.707*BC+0.707*TSR+0.707*TBR+0.5*TBC+0.5*TC';
export const FOLD_STEREO = 'pan=stereo|FL=FL+FLC+0.707*FC+0.707*SL+0.707*BL+0.5*BC+0.5*LFE+0.707*SDL+WL+0.707*TFL+0.5*TFC+0.5*TSL+0.5*TBL+0.354*TBC+0.354*TC|FR=FR+FRC+0.707*FC+0.707*SR+0.707*BR+0.5*BC+0.5*LFE+0.707*SDR+WR+0.707*TFR+0.5*TFC+0.5*TSR+0.5*TBR+0.354*TBC+0.354*TC';

export function audioFilter(srcChannels: number | undefined, channels: number): string {
  const base = 'aresample=async=1:min_hard_comp=0.01:first_pts=0:rematrix_maxval=1';
  const src = srcChannels ?? 0;
  if (src > 6 && channels === 6) return `${FOLD_51},${LIMIT},${base}`;
  if (src > 2 && channels === 2) return `${FOLD_STEREO},${LIMIT},${base}`;
  return base;
}

/** a companion's read: where to seek in ITS file for library time t, the speed change, and the silence before its first sound (library seconds) */
export function companionRead(t: number, tm: TimeMap): { seek: number; tempo: number; delaySec: number } {
  const tB = tm.k * t + tm.c;
  return { seek: Math.max(0, tB), tempo: tm.k, delaySec: tB < 0 ? -tB / tm.k : 0 };
}

export function ffmpegArgs(file: string, index: StreamRef, startSeg: number, dir: string, readRate: number, codec: AudioCodec = 'aac', channels = 2, srcChannels?: number, tm?: TimeMap, bits?: 16 | 24): string[] {
  const t = startSeg * SEG_SEC;
  const ch = codec === 'opus' ? 2 : channels;
  const cr = tm ? companionRead(t, tm) : null;
  // a companion: its own clock (seek, then played k times faster so k file-seconds last one library second) and its lead-in as silence
  const pre = cr ? [...(Math.abs(cr.tempo - 1) > 1e-6 ? [`atempo=${cr.tempo.toFixed(6)}`] : []), ...(cr.delaySec > 0 ? [`adelay=${Math.round(cr.delaySec * 1000)}:all=1`] : [])] : [];
  return [
    '-hide_banner', '-loglevel', 'error', '-nostdin',
    ...(readRate > 0 ? ['-readrate', String(readRate), '-readrate_initial_burst', '40'] : []),
    '-ss', (cr ? cr.seek : t).toFixed(3),
    '-i', file,
    '-map', `0:${index}`, '-vn', '-sn', '-dn', '-map_metadata', '-1', '-map_chapters', '-1',
    '-af', [...pre, audioFilter(srcChannels, ch)].join(','),
    ...audioCodecArgs(codec, ch, bits), '-ac', String(ch), '-ar', '48000',
    '-f', 'hls', '-hls_time', String(SEG_SEC / SEG_PARTS), '-hls_list_size', '4',
    '-hls_segment_type', 'fmp4', '-hls_fmp4_init_filename', 'init.mp4', '-hls_flags', 'independent_segments+temp_file',
    '-start_number', String(startSeg * SEG_PARTS), '-hls_segment_filename', join(dir, '%d.m4s'),
    join(dir, 'out.m3u8'),
  ];
}

/** 48 kHz ticks to add to a job's fragment times: its start segment, minus the encoder priming, plus the video's delay
 *  (never below 0: with no video delay the first 21 ms of priming stay at the very start of the file) */
export function audioShiftTicks(startSeg: number, primingSec: number, videoShiftSec: number): number {
  return Math.max(0, Math.round((startSeg * SEG_SEC + videoShiftSec - primingSec) * 48000));
}

/**
 * ffmpeg command for a language copied as it is. Its pieces carry the film's own times (-copyts, and frag_discont keeps them in the
 * fragments), and nothing from before the start is written (-copypriorss 0: a copy otherwise starts at the picture's keyframe before it),
 * so every job, wherever it starts, cuts the track at the same frames.
 */
export function copyArgs(file: string, index: StreamRef, startSeg: number, dir: string, readRate: number): string[] {
  return [
    '-hide_banner', '-loglevel', 'error', '-nostdin',
    ...(readRate > 0 ? ['-readrate', String(readRate), '-readrate_initial_burst', '40'] : []),
    '-ss', (startSeg * SEG_SEC).toFixed(3), '-copyts',
    '-i', file,
    '-map', `0:${index}`, '-vn', '-sn', '-dn', '-map_metadata', '-1', '-map_chapters', '-1',
    '-c:a', 'copy', '-copypriorss', '0',
    '-f', 'hls', '-hls_time', String(SEG_SEC / SEG_PARTS), '-hls_list_size', '4',
    '-hls_segment_type', 'fmp4', '-hls_segment_options', 'movflags=+frag_discont', '-hls_fmp4_init_filename', 'init.mp4', '-hls_flags', 'independent_segments+temp_file',
    '-start_number', String(startSeg * SEG_PARTS), '-hls_segment_filename', join(dir, '%d.m4s'),
    join(dir, 'out.m3u8'),
  ];
}

/** one part as it goes out: ffmpeg's segment type and index boxes describe a file of its own, and a part is a piece of one */
export function onlyFragments(b: Buffer): Buffer {
  const keep: Buffer[] = [];
  for (let i = 0; i + 8 <= b.length; ) {
    const size = b.readUInt32BE(i);
    if (size < 8 || i + size > b.length) return b; // not the plain boxes ffmpeg writes here: leave it as it is
    const type = b.toString('latin1', i + 4, i + 8);
    if (type !== 'styp' && type !== 'sidx') keep.push(b.subarray(i, i + size));
    i += size;
  }
  return Buffer.concat(keep);
}

export class AudioSidecar {
  private jobs = new Map<string, Job>();
  private ffmpeg: string;
  private maxJobs: number;
  private idleMs: number;
  private readRate: number;
  private now: () => number;
  private timer?: NodeJS.Timeout;

  constructor(private o: SidecarOpts) {
    this.ffmpeg = o.ffmpeg ?? 'ffmpeg';
    this.maxJobs = o.maxJobs ?? 4;
    this.idleMs = o.idleMs ?? 60_000;
    this.readRate = o.readRate ?? 4;
    this.now = o.now ?? Date.now;
    // leftovers of a previous run (the process was killed mid-play)
    void rm(join(o.cacheDir, 'audio-hls'), { recursive: true, force: true }).catch(() => undefined);
    this.timer = setInterval(() => this.sweep(), 15_000);
    this.timer.unref();
  }

  get active(): number {
    return this.jobs.size;
  }

  private dirFor(key: string): string {
    return join(this.o.cacheDir, 'audio-hls', key.replace(/[^A-Za-z0-9_-]/g, '_'));
  }

  private async start(key: string, file: string, index: StreamRef, seg: number, by = 0, warm = false): Promise<Job> {
    await this.kill(key);
    while (this.jobs.size >= this.maxJobs) {
      const oldest = [...this.jobs.values()].sort((a, b) => a.lastUse - b.lastUse)[0];
      if (!oldest) break;
      await this.kill(oldest.key);
    }
    const dir = this.dirFor(key);
    await rm(dir, { recursive: true, force: true });
    await mkdir(dir, { recursive: true });
    const proc = spawn(this.ffmpeg, this.args(key, file, index, seg, dir, warm ? 1 : this.readRate), { stdio: ['ignore', 'ignore', 'pipe'] });
    const job: Job = { key, dir, start: seg, proc, done: false, lastUse: this.now(), by, warm };
    let err = '';
    proc.stderr?.on('data', (c: Buffer) => {
      if (err.length < 2000) err += c.toString();
    });
    proc.on('close', (code) => {
      job.done = true;
      job.whole = code === 0;
      if (code && code !== 255 && err) console.warn('[audio-sidecar]', JSON.stringify({ key, index, seg, code, err: err.slice(0, 400) }));
    });
    proc.on('error', (e) => {
      job.done = true;
      console.warn('[audio-sidecar]', JSON.stringify({ key, spawn: e.message }));
    });
    this.jobs.set(key, job);
    return job;
  }

  private locks = new Map<string, Promise<unknown>>();
  /** one decision at a time per rendition: two requests that both find "no job" must not both start one */
  private serial<T>(key: string, fn: () => Promise<T>): Promise<T> {
    const prev = this.locks.get(key) ?? Promise.resolve();
    const run = prev.then(fn, fn);
    const tail = run.then(() => undefined, () => undefined);
    this.locks.set(key, tail);
    void tail.then(() => {
      if (this.locks.get(key) === tail) this.locks.delete(key);
    });
    return run;
  }

  private inits = new Map<string, Promise<string | null>>();
  /** when each init segment was last read: the sweep drops one nobody has read for 30 min (a play that ended or stopped long ago) */
  private initAt = new Map<string, number>();

  /** The init segment is the same whichever segment a job starts at, so it is made once by a short ffmpeg run of its own:
   *  asking the segment job for it would start a job at 0 even when playback resumes at the 40-minute mark. */
  private init(key: string, file: string, index: StreamRef): Promise<string | null> {
    let p = this.inits.get(key);
    if (!p) {
      p = (async () => {
        const dir = `${this.dirFor(key)}-init`;
        await rm(dir, { recursive: true, force: true });
        await mkdir(dir, { recursive: true });
        const args = this.args(key, file, index, 0, dir, 0);
        args.splice(args.indexOf('-i') + 2, 0, '-t', '1');
        await new Promise<void>((resolve) => {
          const proc = spawn(this.ffmpeg, args, { stdio: 'ignore' });
          const timer = setTimeout(() => proc.kill('SIGKILL'), 20_000);
          proc.on('close', () => (clearTimeout(timer), resolve()));
          proc.on('error', () => (clearTimeout(timer), resolve()));
        });
        const f = join(dir, 'init.mp4');
        return (await stat(f).then(() => true, () => false)) ? f : null;
      })();
      this.inits.set(key, p);
      this.initAt.set(key, this.now());
      void p.then((r) => {
        if (!r) this.inits.delete(key);
      });
    }
    return p;
  }

  /** languages copied from the file instead of made (copyArgs) */
  private copies = new Set<string>();
  private args(key: string, file: string, index: StreamRef, seg: number, dir: string, readRate: number): string[] {
    if (this.copies.has(key)) return copyArgs(file, index, seg, dir, readRate);
    return ffmpegArgs(file, index, seg, dir, readRate, this.codecOf(key), this.chans.get(key) ?? 2, this.src.get(key), this.maps.get(key), this.depths.get(key));
  }

  private priming = new Map<string, number>();
  private chans = new Map<string, number>();
  private maps = new Map<string, TimeMap>();
  private src = new Map<string, number>();
  private codecs = new Map<string, AudioCodec>();
  private depths = new Map<string, 16 | 24>();
  private codecOf(key: string): AudioCodec {
    return this.codecs.get(key) ?? this.o.codec ?? 'aac';
  }
  /** the channel count a rendition is made with (what Jellyfin would have sent: 2, or up to 6 for a surround setup), the
   *  track's own channel count (for the fold-down) and the codec; set before its first read */
  layout(key: string, channels: number, o: { srcChannels?: number; codec?: AudioCodec; timeMap?: TimeMap; copy?: boolean; bits?: 16 | 24 } = {}): void {
    if (o.timeMap) this.maps.set(key, o.timeMap);
    if (this.chans.has(key)) return;
    if (o.copy) this.copies.add(key);
    this.chans.set(key, Math.max(1, Math.min(6, Math.round(channels) || 2)));
    if (o.srcChannels) this.src.set(key, o.srcChannels);
    if (o.codec) this.codecs.set(key, o.codec);
    if (o.bits) this.depths.set(key, o.bits);
  }

  /**
   * Start a language at the playhead before it is picked (the Fire TV's Audio panel opening; 10 Dec, a first switch on Spider-Man
   * waited ~4 s for this). Never replaces or evicts a job: one already running for the track, or no free slot, and nothing
   * happens. Reads at playback speed (the region the picture just loaded, so mostly cached) and is stopped after warmMs unless a
   * real request takes it over.
   */
  async warm(key: string, file: string, index: StreamRef, seg: number, warmMs = 20_000): Promise<boolean> {
    if (this.jobs.has(key) || this.jobs.size >= this.maxJobs) return false;
    if (!(await this.init(key, file, index))) return false;
    this.initAt.set(key, this.now());
    return this.serial(key, async () => {
      if (this.jobs.has(key) || this.jobs.size >= this.maxJobs) return false;
      const j = await this.start(key, file, index, seg, ++this.asked, true);
      const t = setTimeout(() => {
        if (this.jobs.get(key) === j && j.warm) void this.kill(key);
      }, warmMs);
      t.unref?.();
      return true;
    });
  }

  /**
   * Start the rendition a Play just picked at its start segment (11 Dec): the init run and the segment's job begin with the Play
   * itself, beside Jellyfin's picture, instead of when the player gets round to asking for the sound (Fire TV asks for the sound's
   * init, then its first segment: 1.7 s + 2.1 s on top of the picture's own start). Not a guess: it is the position just asked for.
   * A job already running for the track is left alone.
   */
  prestart(key: string, file: string, index: StreamRef, seg: number): void {
    if (this.jobs.has(key)) return;
    void this.init(key, file, index);
    this.initAt.set(key, this.now());
    void this.serial(key, async () => {
      if (!this.jobs.has(key)) await this.start(key, file, index, seg, ++this.asked);
    }).catch(() => undefined);
  }

  /**
   * The segment's bytes on the picture's timeline (an init segment is segment "init"), or null when it cannot be made.
   * `videoShift` is the presentation delay of the video this audio goes with (its edit list: fmp4.ts trackEdits); it may still be
   * on its way (a promise): it is only needed for the finished segment.
   */
  async read(key: string, file: string, index: StreamRef, seg: number | 'init', videoShift: number | Promise<number> = 0, signal?: AbortSignal, ahead = false): Promise<Buffer | null> {
    const ask: SegAsk = { until: this.now() + 25_000, by: ++this.asked, signal, ahead };
    const initP = this.init(key, file, index);
    // a segment's job starts now, beside the init run and the picture's delay (each used to wait for the one before: 11 Dec, a
    // Fire TV resume waited 1.7 s for the init run, then for the picture's init, then 2 s for the job)
    const segP = seg === 'init' ? Promise.resolve(null) : this.segment(key, file, index, seg, ask);
    const initFile = await initP;
    if (!initFile) return null;
    // in use: the sweep keeps it (it used to delete it 30 min after it was made, mid-film, so a segment read in flight could fail)
    this.initAt.set(key, this.now());
    const init = await readFile(initFile);
    // ffmpeg's HLS fMP4 output does not mark the AAC encoder's 1024 priming samples with an edit list (measured: every
    // sidecar path sat +21 ms late): take them from the edit list when there is one, else from the encoder
    if (!this.priming.has(key)) this.priming.set(key, this.primingOf(key, init));
    if (seg === 'init') return dropEdits(init) ?? init;
    const parts: Buffer[] = [];
    for await (const p of this.parts(key, file, index, seg, ask, segP, videoShift)) parts.push(p);
    return parts.length ? Buffer.concat(parts) : null;
  }

  /** read(), part by part as ffmpeg makes them: the first one, and the rest to follow. null when the segment cannot be made. */
  async open(key: string, file: string, index: StreamRef, seg: number, videoShift: number | Promise<number> = 0, signal?: AbortSignal): Promise<{ first: Buffer; rest: AsyncGenerator<Buffer> } | null> {
    const ask: SegAsk = { until: this.now() + 25_000, by: ++this.asked, signal, each: true };
    const initP = this.init(key, file, index);
    const segP = this.segment(key, file, index, seg, ask);
    const initFile = await initP;
    if (!initFile) return null;
    this.initAt.set(key, this.now());
    if (!this.priming.has(key)) this.priming.set(key, this.primingOf(key, await readFile(initFile)));
    const rest = this.parts(key, file, index, seg, ask, segP, videoShift);
    const first = await rest.next();
    return first.done ? null : { first: first.value, rest };
  }

  /** the encoder's delay: ffmpeg's HLS fMP4 output does not mark it with an edit list (see read) */
  private primingOf(key: string, init: Buffer): number {
    return trackEdits(init)?.find((e) => e.handler === 'soun')?.mediaSec || PRIMING_SEC[this.codecOf(key)];
  }

  /** Throws when the sound stops half way (a cut answer the player asks for again), ends empty when it never started. */
  private async *parts(key: string, file: string, index: StreamRef, seg: number, ask: SegAsk, firstP: Promise<PartAt | null>, videoShift: number | Promise<number>): AsyncGenerator<Buffer> {
    for (let k = 0; k < SEG_PARTS; k++) {
      const r = await (k === 0 ? firstP : this.segment(key, file, index, seg, ask, k));
      if (r === 'end') return; // the film ends inside this segment
      if (!r) {
        if (k === 0) return;
        throw new Error('the sound of this part stopped half way');
      }
      if (ask.each) ask.until = this.now() + 25_000;
      const buf = await readFile(r.path);
      const shiftSec = await videoShift;
      // a copied track's pieces already sit at the film's own times: only the picture's delay is added. Every other
      // job's fragments start at 0 (the MP4 muxer re-bases them): move a job that began at segment N to N x 3.84 s, the
      // priming out of the way and onto the picture's presentation delay
      const out = onlyFragments(shiftTfdt(buf, this.copies.has(key) ? Math.round(shiftSec * 48000) : audioShiftTicks(r.startSeg, this.priming.get(key) ?? 0, shiftSec)));
      if (out.length) yield out; // (at the film's end ffmpeg can close with an empty one)
    }
  }

  /** requests seen so far (orders them: a request may only replace a job that an earlier request started) */
  private asked = 0;

  // Two requests on different sides of a seek used to restart each other's job forever: the player jumps from segment 1081 back
  // to 980 while 1081 is still being made; 980 replaces the job, the abandoned 1081 request follows the new job, finds 1081 out
  // of its reach and restarts it at 1081, which kills 980's ffmpeg, and so on: ~1,200 ffmpeg starts and no sound for 25 s (and
  // every followed restart got a fresh timeout). Frankenweenie froze 45 s on one jump (10 Dec). Now only a newer request may
  // replace a job, a dropped request stops waiting, and the deadline is fixed when the request arrives.
  private async segment(key: string, file: string, index: StreamRef, seg: number, ask: SegAsk, part = 0): Promise<PartAt | null> {
    const job = await this.serial(key, async () => {
      if (ask.signal?.aborted || this.now() > ask.until) return null;
      let j = this.jobs.get(key);
      if (ask.ahead) {
        // only what the running job makes next: never a job of its own (it could take the playing language's slot)
        if (!j || seg < j.start || seg > j.start + (await this.produced(j)) + 12 || (j.done && !(await this.has(j, seg)))) return null;
        return j;
      }
      // a seek (behind the job's start, or far past what it has made so far) starts a new job at that segment
      if (!j || (j.done && !(await this.has(j, seg))) || seg < j.start || seg > j.start + (await this.produced(j)) + REACH) {
        // a later request moved the job somewhere else (a seek): the player has moved on, so this older one gives way instead of
        // taking it back. Neighbours asked together (segments 2 and 3, decided in either order) still share one job.
        if (j && j.by > ask.by && Math.abs(seg - j.start) > 8) return null;
        j = await this.start(key, file, index, seg, ask.by);
      }
      j.lastUse = this.now();
      j.warm = false;
      return j;
    });
    if (!job) return null;
    const no = seg * SEG_PARTS + part;
    const at = { path: join(job.dir, `${no}.m4s`), startSeg: job.start };
    for (;;) {
      if (ask.signal?.aborted) return null;
      // a request for an earlier segment replaced this job while we waited (requests that arrive together can be decided in
      // any order: the one for segment 3 starts a job at 3, the one for segment 2 then restarts it at 2): follow the new job
      // instead of reporting the killed one's missing file as "cannot be made"
      if (this.jobs.get(key) !== job) return this.now() < ask.until && !ask.ahead ? this.segment(key, file, index, seg, ask, part) : null;
      // read before the list: a job that ends between the two has written its last list by then
      const over = job.done;
      if (no < (await this.madeUpTo(job))) {
        job.lastUse = this.now();
        return at;
      }
      if (over) {
        // killed while the check above was reading its playlist (a request for an earlier segment replaced it): follow the new job
        if (this.jobs.get(key) !== job) continue;
        return part > 0 && job.whole ? 'end' : null;
      }
      if (this.now() > ask.until) return null;
      await new Promise((r) => setTimeout(r, 40));
    }
  }

  /** the number after the last finished part (ffmpeg's list holds complete parts only, the last few of them) */
  private async madeUpTo(job: Job): Promise<number> {
    try {
      const t = await readFile(join(job.dir, 'out.m3u8'), 'utf8');
      const from = /#EXT-X-MEDIA-SEQUENCE:(\d+)/.exec(t);
      return from ? Number(from[1]) + (t.match(/#EXTINF/g) ?? []).length : 0;
    } catch {
      return 0;
    }
  }

  /** how many whole segments from job.start the job has finished */
  private async produced(job: Job): Promise<number> {
    return Math.max(0, Math.floor((await this.madeUpTo(job)) / SEG_PARTS) - job.start);
  }

  private async has(job: Job, seg: number): Promise<boolean> {
    // the film's last segment has fewer parts
    return seg >= job.start && seg * SEG_PARTS < (await this.madeUpTo(job));
  }

  /** stops the key's job; the returned promise settles when its files are gone */
  kill(key: string): Promise<void> {
    const j = this.jobs.get(key);
    if (!j) return Promise.resolve();
    this.jobs.delete(key);
    if (!j.done) j.proc.kill('SIGKILL');
    return rm(j.dir, { recursive: true, force: true }).catch(() => undefined);
  }

  /** stop every job of one play (the play token ended) */
  killPlay(prefix: string): void {
    for (const k of [...this.jobs.keys()]) if (k.startsWith(prefix)) void this.kill(k);
  }

  sweep(): void {
    const n = this.now();
    for (const [k, at] of this.initAt) {
      if (n - at < 30 * 60_000) continue;
      this.initAt.delete(k);
      this.inits.delete(k);
      this.priming.delete(k);
      this.chans.delete(k);
      this.src.delete(k);
      this.codecs.delete(k);
      this.depths.delete(k);
      this.copies.delete(k);
      this.maps.delete(k);
      void rm(`${this.dirFor(k)}-init`, { recursive: true, force: true }).catch(() => undefined);
    }
    for (const j of this.jobs.values()) if (n - j.lastUse > this.idleMs) void this.kill(j.key);
  }

  close(): void {
    if (this.timer) clearInterval(this.timer);
    for (const k of [...this.jobs.keys()]) void this.kill(k);
    for (const k of this.initAt.keys()) void rm(`${this.dirFor(k)}-init`, { recursive: true, force: true }).catch(() => undefined);
  }
}

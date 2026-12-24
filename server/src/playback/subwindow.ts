// Fast text subtitles: the cues around the playback position, read straight from the file.
//
// Jellyfin turns an embedded text subtitle into a file by reading the WHOLE video once (all its text tracks in one ffmpeg pass,
// SubtitleEncoder): on a 42 GB film that sits on Usenet behind AltMount the first pick showed nothing for over a minute
// (Spider-Man, 9 Dec: 80 s), and on a cold file it can take much longer. Subtitles are interleaved with the picture, so the cues
// for minute 40 sit next to minute 40's video. Here each request reads one short window (WIN_SEC) of the file from the playback
// position — bytes the player reads anyway, so they are usually already in the mount's cache — and answers with that window's
// cues as WebVTT, with the file's own (absolute) timestamps. The web player asks for the window it is in and the next one.
import { spawn } from 'node:child_process';
import { LEAD_SEC, parseVtt, WIN_SEC, type Cue } from '../../../shared/subs/cuewindow';

export { WIN_SEC, LEAD_SEC, parseVtt, type Cue };

/** the file-level ffmpeg specifier ('s:N') of Jellyfin subtitle stream `index`: its position among the file's own text/image subtitle
 *  streams (external .srt files next to the video are numbered by Jellyfin too, but are not inside the file) */
export function fileSubSpec(streams: { Type?: string | null; Index?: number; IsExternal?: boolean | null }[], index: number): string | undefined {
  const own = streams.filter((x) => x.Type === 'Subtitle' && !x.IsExternal && typeof x.Index === 'number').sort((a, b) => a.Index! - b.Index!);
  const n = own.findIndex((x) => x.Index === index);
  return n < 0 ? undefined : `s:${n}`;
}

/** text codecs ffmpeg turns into WebVTT cleanly. ASS / SSA too: the web player shows its plain lines at once, until its own renderer has
 *  the styled track, which needs the whole file read; Samsung's player shows the plain lines all along */
export const WINDOW_CODECS = new Set(['subrip', 'srt', 'webvtt', 'vtt', 'mov_text', 'text', 'ass', 'ssa']);
/** Blu-ray bitmaps, cut out of the file window by window as they are (`<window>.sup`). Before, a pick read the whole film first */
export const SUP_CODECS = new Set(['pgssub', 'pgs', 'hdmv_pgs_subtitle']);

const pad = (n: number, w = 2) => String(n).padStart(w, '0');
function stamp(s: number): string {
  const ms = Math.max(0, Math.round(s * 1000));
  return `${pad(Math.floor(ms / 3_600_000))}:${pad(Math.floor(ms / 60_000) % 60)}:${pad(Math.floor(ms / 1000) % 60)}.${pad(ms % 1000, 3)}`;
}
export function vttOf(cues: Cue[]): string {
  return ['WEBVTT', '', ...cues.map((c) => `${stamp(c.start)} --> ${stamp(c.end)}\n${c.text}\n`)].join('\n');
}

/** the cues of window `win` ([win*WIN_SEC, (win+1)*WIN_SEC)): a cue belongs to the window it starts in, or to the first one when it began
 *  before the read (still on screen at the window's start) */
export function windowCues(cues: Cue[], win: number): Cue[] {
  const a = win * WIN_SEC;
  const b = a + WIN_SEC;
  const seen = new Set<string>();
  return cues
    .filter((c) => c.end > a && c.start < b && (c.start >= a || c.end > a))
    .filter((c) => {
      const k = `${c.start}|${c.text}`;
      if (seen.has(k)) return false;
      seen.add(k);
      return true;
    })
    .sort((x, y) => x.start - y.start);
}

export function windowArgs(file: string, spec: string, win: number): string[] {
  const a = win * WIN_SEC;
  // -copyts: the cues keep the file's own timestamps (what the player's clock shows); -to stops at the window's end, so only the
  // window's stretch of the file is read
  return ['-hide_banner', '-loglevel', 'error', '-nostdin', '-copyts', '-ss', String(Math.max(0, a - LEAD_SEC)), '-i', file, '-map', `0:${spec}`, '-to', String(a + WIN_SEC), '-c:s', 'webvtt', '-f', 'webvtt', 'pipe:1'];
}

/** the same window's Blu-ray bitmaps, untouched. It reads on LEAD_SEC past the end, so a line still up there has its end too */
export function supArgs(file: string, spec: string, win: number): string[] {
  const a = win * WIN_SEC;
  return ['-hide_banner', '-loglevel', 'error', '-nostdin', '-copyts', '-ss', String(Math.max(0, a - LEAD_SEC)), '-i', file, '-map', `0:${spec}`, '-to', String(a + WIN_SEC + LEAD_SEC), '-c:s', 'copy', '-f', 'sup', 'pipe:1'];
}

export interface SubWindowOptions {
  ffmpeg?: string;
  /** windows read at once (all viewers) */
  maxJobs?: number;
  /** windows kept in memory */
  keep?: number;
  /** a window that takes longer is cut there: its cues so far are kept (a long quiet stretch must not read on and on) */
  timeoutMs?: number;
  run?: (args: string[], timeoutMs: number, signal?: AbortSignal) => Promise<{ out: string; raw?: Buffer; complete: boolean }>;
}

/** reads windows with ffmpeg; same window asked twice = one read; the last `keep` windows stay in memory */
export class SubWindows {
  private cache = new Map<string, string | Buffer>();
  private inflight = new Map<string, { p: Promise<string | Buffer | null>; askers: number; stop: AbortController }>();
  private running = 0;
  private queue: (() => void)[] = [];
  stats = { reads: 0, hits: 0, failed: 0 };
  constructor(private o: SubWindowOptions = {}) {}

  read(file: string, spec: string, win: number, signal?: AbortSignal): Promise<string | null> {
    return this.get(`${file}|${spec}|${win}`, windowArgs(file, spec, win), ({ out }) => vttOf(windowCues(parseVtt(out), win)), signal) as Promise<string | null>;
  }

  readSup(file: string, spec: string, win: number, signal?: AbortSignal): Promise<Buffer | null> {
    return this.get(`${file}|${spec}|${win}|sup`, supArgs(file, spec, win), ({ raw }) => raw ?? Buffer.alloc(0), signal) as Promise<Buffer | null>;
  }

  /** `signal`: this asker has gone (a jump). A read every asker has left is stopped, so it does not read on beside the picture's jump */
  private get(key: string, args: string[], make: (r: { out: string; raw?: Buffer }) => string | Buffer, signal?: AbortSignal): Promise<string | Buffer | null> {
    const hit = this.cache.get(key);
    if (hit !== undefined) {
      this.stats.hits++;
      this.cache.delete(key);
      this.cache.set(key, hit);
      return Promise.resolve(hit);
    }
    if (signal?.aborted) return Promise.resolve(null);
    let job = this.inflight.get(key);
    if (!job) {
      const stop = new AbortController();
      const p = this.slot()
        .then(() => {
          if (stop.signal.aborted) throw new Error('nobody waits');
          return (this.o.run ?? runFfmpeg(this.o.ffmpeg ?? 'ffmpeg'))(args, this.o.timeoutMs ?? 20_000, stop.signal);
        })
        .then(({ out, raw, complete }) => {
          this.stats.reads++;
          const vtt = make({ out, raw });
          // a window cut short is served but not kept: the next ask reads it again (by then the mount has more of it cached)
          if (complete) this.cache.set(key, vtt);
          while (this.cache.size > (this.o.keep ?? 400)) this.cache.delete(this.cache.keys().next().value as string);
          return vtt;
        })
        .catch(() => {
          if (!stop.signal.aborted) this.stats.failed++;
          return null;
        })
        .finally(() => {
          if (this.inflight.get(key)?.p === p) this.inflight.delete(key);
          this.running--;
          this.queue.shift()?.();
        });
      job = { p, askers: 0, stop };
      this.inflight.set(key, job);
    }
    const mine = job;
    mine.askers++;
    if (signal) {
      const left = () => {
        if (--mine.askers > 0) return;
        if (this.inflight.get(key) === mine) this.inflight.delete(key); // someone asking from here on starts a new read
        mine.stop.abort();
      };
      signal.addEventListener('abort', left, { once: true });
      void mine.p.finally(() => signal.removeEventListener('abort', left));
    }
    return mine.p;
  }

  private slot(): Promise<void> {
    if (this.running < (this.o.maxJobs ?? 4)) {
      this.running++;
      return Promise.resolve();
    }
    return new Promise((r) => this.queue.push(() => (this.running++, r())));
  }
}

function runFfmpeg(bin: string) {
  return (args: string[], timeoutMs: number, signal?: AbortSignal): Promise<{ out: string; raw: Buffer; complete: boolean }> =>
    new Promise((resolve, reject) => {
      const proc = spawn(bin, args, { stdio: ['ignore', 'pipe', 'ignore'] });
      const chunks: Buffer[] = [];
      let cut = false;
      const t = setTimeout(() => {
        cut = true;
        proc.kill('SIGKILL');
      }, timeoutMs);
      signal?.addEventListener('abort', () => proc.kill('SIGKILL'), { once: true });
      proc.stdout.on('data', (c: Buffer) => chunks.push(c));
      proc.on('error', (e) => (clearTimeout(t), reject(e)));
      proc.on('close', (code) => {
        clearTimeout(t);
        // cut short: what was read so far still counts (the rest of the window is asked again later)
        if (code === 0 || cut) {
          const raw = Buffer.concat(chunks);
          resolve({ out: args.includes('sup') ? '' : raw.toString('utf8'), raw, complete: !cut });
        }
        else reject(new Error(`ffmpeg exited ${code}`));
      });
    });
}

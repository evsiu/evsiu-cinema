// Subtitles made from the sound, for a title nobody has subtitles for (Edison, 30 Dec 2026: on every server). whisper.cpp's own small
// server (built into the image, Dockerfile) listens to the film where it is being watched and writes what it hears; the lines go out window by
// window like every other text subtitle (subwindow.ts). Nothing is kept on disk but the speech model, fetched once and checked against its
// hash. The listener only runs while somebody needs it, at the lowest priority, one pass at a time, and lets go of its memory a few minutes
// after the last ask. A machine that can't listen as fast as the film plays stops offering it. SUB_SPEECH=off turns it all off.
// What is heard becomes subtitle lines in shared/subs/speech.ts. Tests: tests/unit/speech-subs.test.ts, tests/contract/speech-subs.test.ts.
import { spawn, type ChildProcess } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createReadStream, createWriteStream, existsSync } from 'node:fs';
import { mkdir, readFile, rename, rm, statfs } from 'node:fs/promises';
import { createServer } from 'node:net';
import { cpus } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type { Cue } from '../../../shared/subs/cuewindow';
import { byWindow, SPEECH_BLOCK, speechCues, speechSpan, type Heard } from '../../../shared/subs/speech';

export interface SpeechModel {
  file: string;
  url: string;
  sha256: string;
  bytes: number;
}

/** built into the image from whisper.cpp's sources (Dockerfile) */
export const SPEECH_BIN = '/usr/local/lib/whisper/whisper-server';
/** Whisper small, 5-bit: 190 MB on disk. On 12 minutes of a hard TV scene (30 Dec 2026, 4 threads) it wrote ten times faster than the film
 *  plays and got about 3 of 4 words the way the real subtitles have them; the 60 MB model got fewer, the 574 MB one was far slower */
export const SPEECH_MODEL: SpeechModel = {
  file: 'ggml-small-q5_1.bin',
  url: 'https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-small-q5_1.bin',
  sha256: 'ae85e4a935d7a567bd102fe55afc16bb595bdb618e11b2fc7591bc08120411bb',
  bytes: 190_085_487,
};

export interface SpeechOptions {
  /** where the model lives */
  dir: string;
  /** whisper.cpp's server */
  bin: string;
  model: SpeechModel;
  threads?: number;
  ffmpeg?: string;
  /** the listener is stopped this long after the last ask */
  idleMs?: number;
  /** windows prepared past the one being watched */
  ahead?: number;
  /** memory that must be free before the listener starts, bytes */
  needFree?: number;
  log?: (msg: string, d?: Record<string, unknown>) => void;
  fetchImpl?: typeof fetch;
  /** tests: the sound of a stretch (16 kHz, one channel, 16 bit), and what is heard in it */
  read?: (file: string, spec: string, from: number, len: number, signal: AbortSignal) => Promise<Buffer>;
  hear?: (pcm: Buffer, lang: string, signal: AbortSignal) => Promise<Heard[]>;
}

const RATE = 16_000;

/** 16-bit mono sound with the header a WAV reader wants */
export function wav(pcm: Buffer): Buffer {
  const h = Buffer.alloc(44);
  h.write('RIFF', 0);
  h.writeUInt32LE(36 + pcm.length, 4);
  h.write('WAVEfmt ', 8);
  h.writeUInt32LE(16, 16);
  h.writeUInt16LE(1, 20);
  h.writeUInt16LE(1, 22);
  h.writeUInt32LE(RATE, 24);
  h.writeUInt32LE(RATE * 2, 28);
  h.writeUInt16LE(2, 32);
  h.writeUInt16LE(16, 34);
  h.write('data', 36);
  h.writeUInt32LE(pcm.length, 40);
  return Buffer.concat([h, pcm]);
}

export const soundArgs = (file: string, spec: string, from: number, len: number): string[] => [
  '-hide_banner', '-loglevel', 'error', '-nostdin', '-ss', String(from), '-i', file, '-t', String(len), '-map', `0:${spec}`, '-ac', '1', '-ar', String(RATE), '-f', 's16le', 'pipe:1',
];

interface Job {
  key: string;
  file: string;
  spec: string;
  lang: string;
  win: number;
  n: number;
  /** nobody waits for it yet: a cold ask goes first and stops it */
  early: boolean;
  stop: AbortController;
  done: Promise<void>;
  finish: () => void;
}

export class SpeechSubs {
  private cache = new Map<string, Cue[]>();
  private queue: Job[] = [];
  private now: Job | null = null;
  private proc: { child: ChildProcess; port: number } | null = null;
  private starting: Promise<number> | null = null;
  private idle: ReturnType<typeof setTimeout> | undefined;
  private fetching: Promise<void> | null = null;
  private ready = false;
  private closed = false;
  private failedAt = 0;
  /** seconds of film heard and seconds it took, to know if this machine keeps up */
  private pace = { film: 0, took: 0 };
  stats = { passes: 0, failed: 0 };
  constructor(private o: SpeechOptions) {}

  /** can a play be offered these? Not while the model is still on its way, nor on a machine that is slower than the film */
  get usable(): boolean {
    return (this.ready || !!this.o.hear) && !this.slow && !this.closed;
  }

  /** measured over two minutes of film: it hears slower than people talk */
  get slow(): boolean {
    return this.pace.film >= 120 && this.pace.film / this.pace.took < 1.1;
  }

  private get path(): string {
    return join(this.o.dir, this.o.model.file);
  }

  /** the model on this disk, fetched if it isn't there: once, checked, in the background (retried by the caller) */
  prepare(): Promise<void> {
    if (this.o.hear || this.ready) return Promise.resolve();
    return (this.fetching ??= this.getModel().finally(() => (this.fetching = null)));
  }

  private async getModel(): Promise<void> {
    if (!existsSync(this.o.bin)) throw new Error('no speech program in this build');
    await mkdir(this.o.dir, { recursive: true });
    if (!existsSync(this.path)) {
      const s = await statfs(this.o.dir);
      if (s.bavail * s.bsize < this.o.model.bytes * 4) throw new Error('not enough free space for the speech model');
      const part = `${this.path}.part`;
      try {
        const r = await (this.o.fetchImpl ?? fetch)(this.o.model.url, { signal: AbortSignal.timeout(3_600_000) });
        if (!r.ok || !r.body) throw new Error(`speech model ${r.status}`);
        await pipeline(Readable.fromWeb(r.body as never), createWriteStream(part));
        const sum = createHash('sha256');
        await pipeline(createReadStream(part), sum);
        if (sum.digest('hex') !== this.o.model.sha256) throw new Error('the speech model is not the one expected');
        await rename(part, this.path);
      } catch (e) {
        await rm(part, { force: true });
        throw e;
      }
      this.o.log?.('speech model ready', { mb: Math.round(this.o.model.bytes / 1e6) });
    }
    this.ready = true;
  }

  /** the cues of window `win`; null when they aren't there within `ms` (the listening goes on: ask again) */
  async window(file: string, spec: string, lang: string, win: number, ms: number): Promise<Cue[] | null> {
    const key = `${file}|${spec}|${lang}`;
    const at = `${key}|${win}`;
    if (!this.cache.has(at)) {
      if (!this.usable) return null;
      let job = [this.now, ...this.queue].find((j): j is Job => !!j && j.key === key && win >= j.win && win < j.win + j.n && !j.stop.signal.aborted);
      if (!job) {
        // a jump: what was being prepared elsewhere in this title is no longer wanted, and nothing prepared ahead is worth waiting for
        this.queue = this.queue.filter((j) => !(j.early && j.key === key && (j.finish(), true)));
        if (this.now?.early) this.now.stop.abort();
        job = this.add({ key, file, spec, lang, win, n: 1, early: false });
      } else if (job.early) {
        job.early = false;
        if (job !== this.now) this.queue = [job, ...this.queue.filter((j) => j !== job)];
      }
      let t: ReturnType<typeof setTimeout> | undefined;
      await Promise.race([job.done, new Promise<void>((r) => (t = setTimeout(r, ms)))]);
      clearTimeout(t);
    }
    const cues = this.cache.get(at) ?? null;
    if (cues) this.prepareAhead({ key, file, spec, lang }, win + 1);
    return cues;
  }

  /** the next stretch, so its lines are there before the film is */
  private prepareAhead(t: Pick<Job, 'key' | 'file' | 'spec' | 'lang'>, from: number): void {
    for (let w = from; w < from + (this.o.ahead ?? 6); w++) {
      if (this.cache.has(`${t.key}|${w}`)) continue;
      if ([this.now, ...this.queue].some((j) => j && j.key === t.key && w >= j.win && w < j.win + j.n && !j.stop.signal.aborted)) continue;
      // a start or a jump: the next half minute is needed soon, and four windows in one pass took 36 s on Edison's server (2 Jan 2027, the
      // viewer had 20 s without lines): one window, then two, then four at a time
      let run = 0;
      while (run < 3 && this.cache.has(`${t.key}|${w - 1 - run}`)) run++;
      this.add({ ...t, win: w, n: run < 2 ? 1 : run < 3 ? 2 : SPEECH_BLOCK, early: true });
      return;
    }
  }

  private add(j: Pick<Job, 'key' | 'file' | 'spec' | 'lang' | 'win' | 'n' | 'early'>): Job {
    let finish: () => void = () => undefined;
    const done = new Promise<void>((r) => (finish = r));
    const job: Job = { ...j, stop: new AbortController(), done, finish };
    if (job.early) this.queue.push(job);
    else this.queue.splice(this.queue.filter((q) => !q.early).length, 0, job);
    void this.next();
    return job;
  }

  private async next(): Promise<void> {
    if (this.now || this.closed) return;
    const job = this.queue.shift();
    if (!job) return this.rest();
    this.now = job;
    clearTimeout(this.idle);
    try {
      const { from, len } = speechSpan(job.win, job.n);
      const pcm = await (this.o.read ?? this.readSound)(job.file, job.spec, from, len, job.stop.signal);
      const t0 = performance.now();
      // past the end of the film, or less than a word
      const heard = pcm.length < RATE ? [] : await (this.o.hear ?? this.listen)(pcm, job.lang, job.stop.signal);
      if (pcm.length >= RATE * 20) {
        this.pace.film += job.n * 30;
        this.pace.took += (performance.now() - t0) / 1000;
      }
      this.stats.passes++;
      for (const [w, c] of byWindow(speechCues(heard.map((h) => ({ ...h, start: h.start + from, end: h.end + from }))), job.win, job.n)) this.keep(`${job.key}|${w}`, c);
      if (this.slow) this.o.log?.('subtitles from the sound are slower than the film here: no longer offered', { film: this.pace.film, took: Math.round(this.pace.took) });
    } catch (e) {
      if (!job.stop.signal.aborted) {
        this.stats.failed++;
        this.o.log?.('listening failed', { win: job.win, why: (e as Error).message });
      }
    } finally {
      job.finish();
      this.now = null;
      void this.next();
    }
  }

  private keep(k: string, c: Cue[]): void {
    this.cache.set(k, c);
    // about ten films' worth of text
    while (this.cache.size > 2400) this.cache.delete(this.cache.keys().next().value as string);
  }

  private readSound = (file: string, spec: string, from: number, len: number, signal: AbortSignal): Promise<Buffer> =>
    new Promise((resolve, reject) => {
      const p = spawn(this.o.ffmpeg ?? 'ffmpeg', soundArgs(file, spec, from, len), { stdio: ['ignore', 'pipe', 'ignore'], signal, timeout: 120_000, killSignal: 'SIGKILL' });
      const out: Buffer[] = [];
      p.stdout.on('data', (c: Buffer) => out.push(c));
      p.on('error', reject);
      p.on('close', (code) => (code === 0 ? resolve(Buffer.concat(out)) : reject(new Error(`ffmpeg exited ${code}`))));
    });

  private listen = async (pcm: Buffer, lang: string, signal: AbortSignal): Promise<Heard[]> => {
    const port = await this.start();
    const body = new FormData();
    body.set('file', new Blob([new Uint8Array(wav(pcm))]), 'a.wav');
    body.set('language', lang);
    body.set('response_format', 'verbose_json');
    const r = await fetch(`http://127.0.0.1:${port}/inference`, { method: 'POST', body, signal: AbortSignal.any([signal, AbortSignal.timeout(300_000)]) });
    if (!r.ok) throw new Error(`speech ${r.status}`);
    const j = (await r.json()) as { segments?: { start: number; end: number; text: string; no_speech_prob?: number }[] };
    return (j.segments ?? []).map((s) => ({ start: s.start, end: s.end, text: s.text, ...(typeof s.no_speech_prob === 'number' ? { silent: s.no_speech_prob } : {}) }));
  };

  /** the listener's port, started when it isn't running */
  private start(): Promise<number> {
    if (this.proc) return Promise.resolve(this.proc.port);
    if (Date.now() - this.failedAt < 60_000) return Promise.reject(new Error('the speech program did not start a moment ago'));
    return (this.starting ??= this.launch()
      .catch((e: Error) => {
        this.failedAt = Date.now();
        throw e;
      })
      .finally(() => (this.starting = null)));
  }

  private async launch(): Promise<number> {
    const free = Number(/MemAvailable:\s+(\d+)/.exec(await readFile('/proc/meminfo', 'utf8').catch(() => ''))?.[1] ?? 0) * 1024;
    if (free && free < (this.o.needFree ?? 0)) throw new Error('not enough free memory to listen');
    const port = await new Promise<number>((resolve, reject) => {
      const s = createServer();
      s.once('error', reject);
      s.listen(0, '127.0.0.1', () => {
        const a = s.address();
        s.close(() => resolve(typeof a === 'object' && a ? a.port : 0));
      });
    });
    const threads = this.o.threads ?? Math.max(1, Math.min(4, Math.floor(cpus().length / 2)));
    // (the lowest priority: a film that is being converted for somebody goes first)
    const child = spawn('nice', ['-n', '19', this.o.bin, '-m', this.path, '--host', '127.0.0.1', '--port', String(port), '-t', String(threads), '-nlp', '-sow', '-ml', '84', '-ng'], { stdio: 'ignore' });
    const gone = new Promise<never>((_, reject) => {
      child.once('error', reject);
      child.once('exit', (code) => reject(new Error(`the speech program ended (${code})`)));
    });
    gone.catch(() => undefined);
    child.once('exit', () => {
      if (this.proc?.child === child) this.proc = null;
    });
    const up = (async () => {
      for (let i = 0; i < 300; i++) {
        if ((await fetch(`http://127.0.0.1:${port}/health`, { signal: AbortSignal.timeout(2000) }).catch(() => null))?.ok) return;
        await new Promise((r) => setTimeout(r, 200));
      }
      throw new Error('the speech program did not answer');
    })();
    up.catch(() => undefined);
    try {
      await Promise.race([up, gone]);
    } catch (e) {
      child.kill('SIGKILL');
      throw e;
    }
    if (this.closed) child.kill('SIGKILL');
    this.proc = { child, port };
    return port;
  }

  /** nothing to do: the listener keeps the model in memory a little longer, then goes */
  private rest(): void {
    clearTimeout(this.idle);
    this.idle = setTimeout(() => this.halt(), this.o.idleMs ?? 180_000);
    this.idle.unref?.();
  }

  private halt(): void {
    this.proc?.child.kill('SIGKILL');
    this.proc = null;
  }

  close(): void {
    this.closed = true;
    clearTimeout(this.idle);
    this.now?.stop.abort();
    for (const j of this.queue) j.finish();
    this.queue = [];
    this.halt();
  }
}

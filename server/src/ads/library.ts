// Your ads folder as a library you manage from Settings (Settings > Ads > Your ads): import a video from a phone or computer, rename
// it (the name is the sponsor shown on sports ads), remove it. The folder stays the single source of truth: a file dropped in by hand
// shows up too (server/src/ads/ads.ts reads it on every listing).
//
// Import = chunked upload (16 MB parts, so a big phone video also gets through the Cloudflare tunnel's 100 MB request cap) into a
// hidden `.incoming` folder, then ONE ffmpeg pass that makes it play on every screen the app runs on: H.264 High + AAC-LC stereo in an
// MP4 with the index up front, at most 1080p / 60 fps / ~6 Mbit/s, 8-bit 4:2:0 (an iPhone's HDR video is tone-mapped instead of washed
// out), rotation applied, loudness evened out to -16 LUFS (the players play ads at 0.4 of the film's level, AD_VOLUME: about -24
// LUFS against a film's -23). Only the converted file is kept; the original is deleted (store as little as possible on the NAS).
// Conversions run one at a time at low CPU priority so a film playing on the NAS never feels them.
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { createWriteStream, writeFileSync, existsSync, mkdirSync, readdirSync, renameSync, rmSync, statSync, statfsSync, truncateSync } from 'node:fs';
import { setPriority } from 'node:os';
import { join } from 'node:path';
import type { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { Transform } from 'node:stream';
import type { AdItem, AdJob } from '../../../shared/types';
import { AD_EXT, adPath, idOf, listAds } from './ads';

export const CHUNK_MAX = 32 * 1024 * 1024;
export const UPLOAD_MAX_BYTES = 4 * 1024 * 1024 * 1024;
/** an ad longer than this is cut here (a stray full-length video would otherwise take minutes to convert) */
export const AD_MAX_SEC = 300;
const INCOMING = '.incoming';
const THUMBS = '.thumbs';
/** a failed import stays listed (with its reason) this long, unless dismissed */
const FAILED_TTL_MS = 60 * 60_000;
/** an upload that stopped half way is dropped after this */
const STALE_UPLOAD_MS = 30 * 60_000;

export interface Probe {
  durSec?: number; width?: number; height?: number; vcodec?: string; vprofile?: string; vlevel?: number; acodec?: string;
  transfer?: string; hasVideo: boolean; hasAudio: boolean;
}

export interface LibraryOpts {
  ffmpeg?: string | null; ffprobe?: string | null; maxBytes?: number; maxSec?: number;
  log?: { info: (o: object, m: string) => void; warn: (o: object, m: string) => void };
  /** free bytes on the disk of the folder (tests) */ freeBytes?: (dir: string) => number;
}

interface Job extends AdJob { file: string; touched: number; /** cancelled while converting: dropped when ffmpeg ends */ cancelled?: boolean }

/** a name that is safe as a file name and reads well as a sponsor name */
export function cleanName(raw: string): string {
  let s = String(raw ?? '').normalize('NFC').replace(AD_EXT, '');
  s = s.replace(/[\u0000-\u001f\u007f/\\:*?"<>|]+/g, ' ').replace(/\s+/g, ' ').replace(/^[.\s]+/, '').trim();
  if (s.length > 80) s = s.slice(0, 80).trim();
  return s || 'Ad';
}

/** the RFC 6381 codecs string of a probed file, so a browser can say up front whether it plays it */
export function codecsOf(p: Pick<Probe, 'vcodec' | 'vprofile' | 'vlevel' | 'acodec'>): string | undefined {
  const v = (() => {
    if (p.vcodec === 'h264') {
      const prof = /high/i.test(p.vprofile ?? '') ? '64' : /main/i.test(p.vprofile ?? '') ? '4d' : '42';
      const lvl = Math.max(10, Math.min(62, Math.round(p.vlevel ?? 40)));
      return `avc1.${prof}00${lvl.toString(16).padStart(2, '0')}`;
    }
    if (p.vcodec === 'hevc') return 'hvc1.1.6.L120.90';
    if (p.vcodec === 'vp9') return 'vp09.00.40.08';
    if (p.vcodec === 'vp8') return 'vp8';
    if (p.vcodec === 'av1') return 'av01.0.08M.08';
    return undefined;
  })();
  if (!v) return undefined;
  const a = p.acodec === 'aac' ? 'mp4a.40.2' : p.acodec === 'opus' ? 'opus' : p.acodec === 'vorbis' ? 'vorbis' : p.acodec === 'mp3' ? 'mp4a.6B' : undefined;
  return a ? `${v}, ${a}` : v;
}

/** run a tool, collect stdout (and the tail of stderr for the reason a conversion failed), kill it after `timeoutMs` */
function run(bin: string, args: string[], timeoutMs: number, lowPriority = false): Promise<{ code: number; out: string; err: string }> {
  return new Promise((resolve) => {
    let out = '';
    let err = '';
    let p;
    try {
      p = spawn(bin, args, { stdio: ['ignore', 'pipe', 'pipe'] });
    } catch (e) {
      resolve({ code: -1, out: '', err: String(e) });
      return;
    }
    if (lowPriority && p.pid) { try { setPriority(p.pid, 10); } catch { /* not allowed: normal priority */ } }
    const t = setTimeout(() => { try { p.kill('SIGKILL'); } catch { /* gone */ } }, timeoutMs);
    p.stdout?.on('data', (d: Buffer) => { if (out.length < 1_000_000) out += d.toString(); });
    p.stderr?.on('data', (d: Buffer) => { err = (err + d.toString()).slice(-4000); });
    p.on('error', (e) => { clearTimeout(t); resolve({ code: -1, out, err: err + String(e) }); });
    p.on('close', (code) => { clearTimeout(t); resolve({ code: code ?? -1, out, err }); });
  });
}

export async function probe(ffprobe: string, file: string): Promise<Probe | null> {
  const r = await run(ffprobe, ['-v', 'error', '-print_format', 'json', '-show_format', '-show_streams', file], 20_000);
  if (r.code !== 0) return null;
  try {
    const j = JSON.parse(r.out) as { format?: { duration?: string }; streams?: { codec_type?: string; codec_name?: string; profile?: string; level?: number; width?: number; height?: number; color_transfer?: string; duration?: string; disposition?: { attached_pic?: number } }[] };
    const v = j.streams?.find((s) => s.codec_type === 'video' && !s.disposition?.attached_pic);
    const a = j.streams?.find((s) => s.codec_type === 'audio');
    const dur = Number.parseFloat(j.format?.duration ?? v?.duration ?? '');
    const out: Probe = { hasVideo: !!v, hasAudio: !!a };
    if (Number.isFinite(dur) && dur > 0) out.durSec = Math.round(dur * 100) / 100;
    if (v?.width) out.width = v.width;
    if (v?.height) out.height = v.height;
    if (v?.codec_name) out.vcodec = v.codec_name;
    if (v?.profile) out.vprofile = v.profile;
    if (typeof v?.level === 'number' && v.level > 0) out.vlevel = v.level;
    if (v?.color_transfer) out.transfer = v.color_transfer;
    if (a?.codec_name) out.acodec = a.codec_name;
    return out;
  } catch {
    return null;
  }
}

/** the ffmpeg arguments of one import (pure: unit-tested) */
export function convertArgs(src: string, dst: string, p: Probe, o: { maxSec: number; tonemap: boolean }): string[] {
  const hdr = p.transfer === 'smpte2084' || p.transfer === 'arib-std-b67';
  const fit = "scale=w='min(1920,iw)':h='min(1080,ih)':force_original_aspect_ratio=decrease:force_divisible_by=2";
  const vf = [
    ...(hdr && o.tonemap ? ['zscale=t=linear:npl=100', 'format=gbrpf32le', 'zscale=p=bt709', 'tonemap=hable:desat=0', 'zscale=t=bt709:m=bt709:r=tv'] : []),
    fit, 'format=yuv420p',
  ].join(',');
  return [
    '-hide_banner', '-nostdin', '-v', 'error', '-y',
    '-i', src,
    // a video with no sound gets a silent track: every ad then behaves the same in every player (volume, the mute button)
    ...(p.hasAudio ? [] : ['-f', 'lavfi', '-i', 'anullsrc=r=48000:cl=stereo']),
    '-map', '0:v:0', '-map', p.hasAudio ? '0:a:0' : '1:a:0',
    '-t', String(o.maxSec),
    '-vf', vf, '-fpsmax', '60',
    '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '21', '-maxrate', '6M', '-bufsize', '12M', '-profile:v', 'high', '-g', '48',
    '-color_primaries', 'bt709', '-color_trc', 'bt709', '-colorspace', 'bt709',
    '-c:a', 'aac', '-b:a', '160k', '-ac', '2', '-ar', '48000', '-af', 'loudnorm=I=-16:TP=-1.5:LRA=11',
    ...(p.hasAudio ? [] : ['-shortest']),
    '-map_metadata', '-1', '-movflags', '+faststart',
    dst,
  ];
}

export class AdLibrary {
  private jobs = new Map<string, Job>();
  private queue: string[] = [];
  private working = false;
  private meta = new Map<string, Probe | null>();
  private thumbsBusy = new Map<string, Promise<string | null>>();
  readonly maxBytes: number;
  readonly maxSec: number;
  private ffmpeg: string | null;
  private ffprobe: string | null;
  /** the conversion running now (tests wait for it) */
  idle: Promise<void> = Promise.resolve();
  private idleResolve: (() => void) | null = null;

  constructor(readonly dir: string, private o: LibraryOpts = {}) {
    this.ffmpeg = o.ffmpeg === undefined ? 'ffmpeg' : o.ffmpeg;
    this.ffprobe = o.ffprobe === undefined ? 'ffprobe' : o.ffprobe;
    this.maxBytes = o.maxBytes ?? UPLOAD_MAX_BYTES;
    this.maxSec = o.maxSec ?? AD_MAX_SEC;
    // anything left half done by an earlier run (a restart mid-upload) is of no use: jobs live in memory
    try { rmSync(join(dir, INCOMING), { recursive: true, force: true }); } catch { /* nothing there */ }
  }

  get canImport(): boolean { return !!this.ffmpeg && !!this.ffprobe; }

  private ensure(sub?: string): string {
    const d = sub ? join(this.dir, sub) : this.dir;
    mkdirSync(d, { recursive: true });
    return d;
  }

  private async metaOf(path: string, bytes: number, mtime: number): Promise<Probe | null> {
    if (!this.ffprobe) return null;
    const key = `${path}|${bytes}|${mtime}`;
    if (this.meta.has(key)) return this.meta.get(key)!;
    const p = await probe(this.ffprobe, path);
    if (this.meta.size > 500) this.meta.clear();
    this.meta.set(key, p);
    return p;
  }

  /** every ready ad with what a player and the Settings list need */
  async list(): Promise<AdItem[]> {
    const files = listAds(this.dir);
    const out: AdItem[] = [];
    // (probes are cached by size + time: a listing after the first costs a readdir and a stat per file)
    for (const f of files) {
      const hit = adPath(this.dir, f.id);
      if (!hit) continue;
      let mtime = 0;
      try { mtime = statSync(hit.path).mtimeMs; } catch { continue; }
      const p = await this.metaOf(hit.path, hit.bytes, mtime);
      const item: AdItem = { id: f.id, name: f.name, url: `/api/ads/file/${f.id}`, bytes: hit.bytes, type: hit.type, thumb: `/api/ads/thumb/${f.id}?v=${Math.round(mtime)}`, at: Math.round(mtime) };
      if (p?.durSec) item.durSec = p.durSec;
      if (p?.width) item.width = p.width;
      if (p?.height) item.height = p.height;
      const c = p ? codecsOf(p) : undefined;
      if (c) item.codecs = c;
      out.push(item);
    }
    return out;
  }

  listJobs(): AdJob[] {
    const now = Date.now();
    for (const [id, j] of this.jobs) {
      if (j.state === 'failed' && now - j.touched > FAILED_TTL_MS) this.jobs.delete(id);
      else if (j.state === 'uploading' && now - j.touched > STALE_UPLOAD_MS) this.drop(id);
    }
    return [...this.jobs.values()].map((j) => this.pub(j));
  }

  private drop(id: string): void {
    const j = this.jobs.get(id);
    this.jobs.delete(id);
    this.queue = this.queue.filter((q) => q !== id);
    if (j) { try { rmSync(j.file, { force: true }); rmSync(j.file + '.mp4', { force: true }); } catch { /* gone */ } }
  }

  private free(): number {
    try {
      if (this.o.freeBytes) return this.o.freeBytes(this.dir);
      const s = statfsSync(this.dir);
      return Number(s.bavail) * Number(s.bsize);
    } catch {
      return Number.POSITIVE_INFINITY;
    }
  }

  /** start an import: room is checked now (the upload, and the converted copy next to it) */
  begin(rawName: string, bytes: number): AdJob {
    if (!this.canImport) throw new LibError(503, 'Importing needs ffmpeg on the server');
    if (!Number.isFinite(bytes) || bytes <= 0) throw new LibError(400, 'Empty file');
    if (bytes > this.maxBytes) throw new LibError(413, `That video is too big (the limit is ${Math.round(this.maxBytes / 1024 ** 3)} GB)`);
    if ([...this.jobs.values()].filter((j) => j.state === 'uploading').length >= 4) throw new LibError(429, 'Four videos are already uploading');
    this.ensure();
    const inc = this.ensure(INCOMING);
    if (this.free() < bytes * 1.5 + 256 * 1024 * 1024) throw new LibError(507, 'Not enough free space on the server');
    const id = randomBytes(8).toString('hex');
    const file = join(inc, `${id}.part`);
    // (an empty file now, so the first part's offset 0 matches)
    writeFileSync(file, '');
    const j: Job = { id, name: cleanName(rawName), state: 'uploading', received: 0, total: Math.round(bytes), at: Date.now(), file, touched: Date.now() };
    this.jobs.set(id, j);
    return this.pub(j);
  }

  private pub(j: Job): AdJob { const { file: _f, touched: _t, cancelled: _c, ...rest } = j; return rest; }

  /**
   * one part of an upload, appended at `offset`. A part sent again (its answer was lost) is answered with where the upload really is
   * (409 + `received`), so the client carries on from there; nothing is written twice.
   */
  async chunk(id: string, offset: number, body: Readable): Promise<AdJob> {
    const j = this.jobs.get(id);
    if (!j || j.state !== 'uploading') { body.resume(); throw new LibError(404, 'No such upload'); }
    if (offset !== j.received) { body.resume(); throw new LibError(409, 'Upload is elsewhere', { received: j.received }); }
    j.touched = Date.now();
    const start = j.received;
    let n = 0;
    const cap = Math.min(CHUNK_MAX, j.total - start);
    const count = new Transform({
      transform(c: Buffer, _e, cb) {
        n += c.length;
        if (n > cap) cb(new LibError(413, 'Part too big')); else cb(null, c);
      },
    });
    try {
      await pipeline(body, count, createWriteStream(j.file, { flags: 'r+', start }));
    } catch (e) {
      // a broken part is cut off again: the next try starts from the same offset
      try { truncateSync(j.file, start); } catch { /* gone */ }
      if (!this.jobs.has(id)) throw new LibError(404, 'Upload cancelled');
      throw e instanceof LibError ? e : new LibError(400, 'Upload interrupted');
    }
    if (!this.jobs.has(id)) throw new LibError(404, 'Upload cancelled');
    j.received = start + n;
    j.touched = Date.now();
    return this.pub(j);
  }

  /** every byte is there: convert (queued, one at a time) */
  finish(id: string): AdJob {
    const j = this.jobs.get(id);
    if (!j) throw new LibError(404, 'No such upload');
    if (j.state !== 'uploading') return this.pub(j);
    if (j.received !== j.total) throw new LibError(409, 'Upload is not complete', { received: j.received });
    j.state = 'preparing';
    j.touched = Date.now();
    this.queue.push(id);
    void this.pump();
    return this.pub(j);
  }

  /** cancel an upload, or dismiss a failed one */
  cancel(id: string): void {
    const j = this.jobs.get(id);
    if (!j) return;
    if (j.state === 'preparing' && !this.queue.includes(id)) { j.cancelled = true; return; } // converting now: dropped when it ends
    this.drop(id);
  }

  private async pump(): Promise<void> {
    if (this.working) return;
    this.working = true;
    this.idle = new Promise((r) => (this.idleResolve = r));
    try {
      while (this.queue.length) {
        const id = this.queue.shift()!;
        const j = this.jobs.get(id);
        if (!j) continue;
        try {
          await this.convert(j);
          if (j.cancelled) this.jobs.delete(id);
        } catch (e) {
          if (j.cancelled) { this.jobs.delete(id); continue; }
          j.state = 'failed';
          j.error = e instanceof LibError ? e.message : 'Couldn’t use this video';
          j.touched = Date.now();
          this.o.log?.warn({ ad: j.name, err: e instanceof Error ? e.message : String(e) }, 'ad import failed');
        } finally {
          try { rmSync(j.file, { force: true }); rmSync(j.file + '.mp4', { force: true }); } catch { /* gone */ }
        }
      }
    } finally {
      this.working = false;
      this.idleResolve?.();
    }
  }

  private async convert(j: Job): Promise<void> {
    const p = await probe(this.ffprobe!, j.file);
    if (!p || !p.hasVideo) throw new LibError(415, 'That file isn’t a video this server can read');
    const out = j.file + '.mp4';
    const budget = Math.max(120_000, Math.min(this.maxSec, p.durSec ?? this.maxSec) * 8000);
    let r = await run(this.ffmpeg!, convertArgs(j.file, out, p, { maxSec: this.maxSec, tonemap: true }), budget, true);
    // an ffmpeg without the zimg filters: the HDR picture is converted without the tone map (a little flat, still plays)
    if (r.code !== 0 && (p.transfer === 'smpte2084' || p.transfer === 'arib-std-b67')) r = await run(this.ffmpeg!, convertArgs(j.file, out, p, { maxSec: this.maxSec, tonemap: false }), budget, true);
    if (r.code !== 0) throw new Error(`ffmpeg ${r.code}: ${r.err.trim().split('\n').slice(-2).join(' ')}`);
    const q = await probe(this.ffprobe!, out);
    if (!q?.hasVideo || !q.durSec || q.durSec < 0.3) throw new Error('converted file has no picture');
    if (j.cancelled) return;
    const name = this.freeName(j.name);
    const final = join(this.dir, `${name}.mp4`);
    renameSync(out, final);
    this.jobs.delete(j.id);
    this.o.log?.info({ ad: name, sec: q.durSec, w: q.width, h: q.height }, 'ad imported');
    void this.thumb(idOf(`${name}.mp4`)).catch(() => undefined);
  }

  /** `name`, or `name 2`, `name 3` … when an ad already has it */
  private freeName(name: string, except?: string): string {
    const taken = new Set(listAds(this.dir).filter((a) => a.id !== except).map((a) => a.name.toLowerCase()));
    if (!taken.has(name.toLowerCase())) return name;
    for (let k = 2; k < 1000; k++) if (!taken.has(`${name} ${k}`.toLowerCase())) return `${name} ${k}`;
    return `${name} ${randomBytes(3).toString('hex')}`;
  }

  rename(id: string, rawName: string): AdItem['id'] {
    const hit = adPath(this.dir, id);
    if (!hit) throw new LibError(404, 'No such ad');
    const ext = (/\.[^.]+$/.exec(hit.path)?.[0] ?? '.mp4').toLowerCase();
    const cur = listAds(this.dir).find((a) => a.id === id)?.name ?? '';
    const want = cleanName(rawName);
    if (want === cur) return id;
    const name = want.toLowerCase() === cur.toLowerCase() ? want : this.freeName(want, id);
    const file = `${name}${ext}`;
    renameSync(hit.path, join(this.dir, file));
    this.dropThumbs(id);
    return idOf(file);
  }

  remove(id: string): void {
    const hit = adPath(this.dir, id);
    if (!hit) throw new LibError(404, 'No such ad');
    rmSync(hit.path, { force: true });
    this.dropThumbs(id);
  }

  private dropThumbs(id: string): void {
    try { for (const f of readdirSync(join(this.dir, THUMBS))) if (f.startsWith(`${id}-`)) rmSync(join(this.dir, THUMBS, f), { force: true }); } catch { /* none */ }
  }

  /** a small still of the ad (for the Settings list): made once per file version, kept next to the folder */
  async thumb(id: string): Promise<string | null> {
    const hit = adPath(this.dir, id);
    if (!hit || !this.ffmpeg) return null;
    let mtime = 0;
    try { mtime = Math.round(statSync(hit.path).mtimeMs); } catch { return null; }
    const file = join(this.ensure(THUMBS), `${id}-${hit.bytes}-${mtime}.jpg`);
    if (existsSync(file)) return file;
    const busy = this.thumbsBusy.get(file);
    if (busy) return busy;
    const job = (async () => {
      this.dropThumbs(id);
      const p = await this.metaOf(hit.path, hit.bytes, statSync(hit.path).mtimeMs);
      const at = Math.min(1.5, Math.max(0, (p?.durSec ?? 2) / 3));
      const tmp = `${file}.tmp.jpg`;
      const r = await run(this.ffmpeg!, ['-hide_banner', '-nostdin', '-v', 'error', '-y', '-ss', at.toFixed(2), '-i', hit.path, '-frames:v', '1', '-vf', 'scale=480:-2', '-q:v', '4', tmp], 30_000, true);
      if (r.code !== 0 || !existsSync(tmp)) { rmSync(tmp, { force: true }); return null; }
      renameSync(tmp, file);
      return file;
    })().finally(() => this.thumbsBusy.delete(file));
    this.thumbsBusy.set(file, job);
    return job;
  }
}

export class LibError extends Error {
  constructor(public status: number, message: string, public extra?: Record<string, unknown>) { super(message); }
}

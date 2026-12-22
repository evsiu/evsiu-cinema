// Channel check: a slow, recurring sweep that finds which free live channels really play (Dec 2026). The playlist probe and the ranker
// only prove that a stream ANSWERS; plenty of channels answer with a black screen, a frozen "we'll be right back" card or sound only,
// and those cluttered the Live page. Here each published channel gets one finished segment of its stream downloaded (through the
// same VPN egress and per-host headers as the relay) and decoded by ffmpeg for a few seconds, and the picture is judged:
//   ok     moving picture
//   still  a picture that does not change (a slate, a test card, a frozen feed) and no sound of a programme with it. A still picture WITH
//          music or speech is a music / radio channel's card: that channel plays, and is 'ok' (21 Dec 2026: Stingray's music channels were
//          hidden as "not on air" whenever their background photo stood still)
//   black  no light in the picture
//   dead   no playlist, no segment, no video track, or nothing ffmpeg can decode
// A channel is HIDDEN only after two bad checks in a row at least `confirmMs` apart (three for a still picture; one bad moment never hides it), and stays hidden
// until a check finds it playing; hidden channels are checked again with a growing gap (2 h, 4 h ... `maxBackoffMs`), so a channel
// that comes back reappears by itself. Working channels are re-checked every `okEveryMs`; STARRED channels every `starredEveryMs`, up or
// down, since theirs is the status people look at (21 Dec 2026: ESPN's source had stopped, and the app went by a check 5 h old). Something
// that contradicts the last verdict (a play that failed, a press on a hidden channel) asks for a check at once (look). Nothing is judged while
// the server itself has no way out (`online`): an internet or VPN outage says nothing about a channel. State is kept on disk.
// Nothing here is a list of channels: every verdict comes from the stream itself.
import { spawn } from 'node:child_process';
import { createDecipheriv } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { parseMaster } from './streamrank';

type Fetch = typeof fetch;
export type Verdict = 'ok' | 'still' | 'black' | 'dead' | 'slow';

export interface FrameStat { yavg: number; yhigh: number; ydif: number }

/** ffmpeg's signalstats, printed by the metadata filter: one frame per `frame:` line, then its `lavfi.signalstats.KEY=value` lines */
export function parseSignalStats(text: string): FrameStat[] {
  const out: FrameStat[] = [];
  let cur: Partial<FrameStat> | null = null;
  const push = () => { if (cur && cur.yavg !== undefined) out.push({ yavg: cur.yavg, yhigh: cur.yhigh ?? cur.yavg, ydif: cur.ydif ?? 0 }); };
  for (const l of text.split(/\r?\n/)) {
    if (l.startsWith('frame:')) { push(); cur = {}; continue; }
    const m = /^lavfi\.signalstats\.(YAVG|YHIGH|YDIF)=([\d.]+)/.exec(l);
    if (!m || !cur) continue;
    const v = Number(m[2]);
    if (m[1] === 'YAVG') cur.yavg = v; else if (m[1] === 'YHIGH') cur.yhigh = v; else cur.ydif = v;
  }
  push();
  return out;
}

/**
 * The picture's verdict from its frames (sampled at 4 per second). Still: nothing changes between frames (the first frame has no
 * predecessor and is left out). Black: still, and even the bright end of every frame stays near video black (16 in limited range).
 */
export function judgeFrames(frames: FrameStat[]): Verdict {
  if (frames.length < 2) return 'dead';
  const diffs = frames.slice(1).map((f) => f.ydif);
  const moving = Math.max(...diffs) >= 0.4;
  // a dark film scene still moves (measured: brightest point ~34, frame change ~5): only a dark AND motionless picture is black
  if (!moving && frames.every((f) => f.yhigh < 40)) return 'black';
  if (!moving && frames.length >= 4) return 'still';
  return 'ok';
}

export const ffmpegCheckArgs = (): string[] => [
  '-nostdin', '-hide_banner', '-loglevel', 'error', '-protocol_whitelist', 'pipe,file', '-probesize', '4000000', '-analyzeduration', '4000000', '-i', 'pipe:0',
  '-t', '4', '-an', '-sn', '-vf', 'fps=4,scale=160:-2,signalstats,metadata=mode=print:file=\'pipe\\:1\'', '-f', 'null', '-',
];

/** the loudness of each short piece of the sample's sound (dB), one per line */
export const ffmpegSoundArgs = (): string[] => [
  '-nostdin', '-hide_banner', '-loglevel', 'error', '-protocol_whitelist', 'pipe,file', '-probesize', '4000000', '-analyzeduration', '4000000', '-i', 'pipe:0',
  '-t', '6', '-vn', '-sn', '-af', 'astats=metadata=1:reset=1,ametadata=mode=print:key=lavfi.astats.Overall.RMS_level:file=\'pipe\\:1\'', '-f', 'null', '-',
];
/** music or speech: loud enough to hear, and its loudness moves (a test tone or a hum stays level, silence is silence) */
export function hasProgrammeSound(text: string): boolean {
  const v = [...text.matchAll(/^lavfi\.astats\.Overall\.RMS_level=(\S+)/gm)].map((m) => (/^-?[\d.]+$/.test(m[1]!) ? Number(m[1]) : -120)).sort((a, b) => a - b);
  if (v.length < 10) return false;
  const at = (q: number) => v[Math.floor((v.length - 1) * q)]!;
  return at(0.9) > -50 && at(0.9) - at(0.1) >= 1.5;
}

/** run ffmpeg on `input` (stdin), resolve its stdout text; '' on any failure */
/** ffmpeg's stdout; null when ffmpeg could not run at all (that says nothing about the channel) */
export type CheckRunner = (args: string[], input: Buffer, timeoutMs: number) => Promise<string | null>;
export function spawnCheckRunner(bin = process.env.FFMPEG || 'ffmpeg'): CheckRunner {
  return (args, input, timeoutMs) => new Promise((resolve) => {
    let done = false;
    const out: Buffer[] = [];
    let p: ReturnType<typeof spawn>;
    try { p = spawn(bin, args, { stdio: ["pipe", "pipe", "ignore"] }); } catch { resolve(null); return; }
    const end = () => { if (done) return; done = true; clearTimeout(t); p.kill('SIGKILL'); resolve(Buffer.concat(out).toString('utf8').slice(0, 400_000)); };
    const t = setTimeout(end, timeoutMs);
    p.stdin!.on('error', () => undefined);
    p.stdin!.end(input);
    p.stdout!.on('data', (c: Buffer) => { out.push(c); });
    // 'error' = the process could not start (no ffmpeg): unknown, never a dead channel
    p.on('error', () => { if (done) return; done = true; clearTimeout(t); resolve(null); });
    p.on('close', end);
  });
}


interface MediaSeg { uri: string; seq: number; map?: string; key?: { method: string; uri: string; iv?: Buffer } }
/** the segments of a media playlist with the init section and key in force for each */
export function mediaSegments(text: string): MediaSeg[] {
  const out: MediaSeg[] = [];
  let seq = Number(/#EXT-X-MEDIA-SEQUENCE:(\d+)/.exec(text)?.[1] ?? 0);
  let map: string | undefined;
  let key: MediaSeg['key'];
  for (const l of text.split(/\r?\n/)) {
    if (l.startsWith('#EXT-X-MAP:')) map = /URI="([^"]+)"/.exec(l)?.[1];
    else if (l.startsWith('#EXT-X-KEY:')) {
      const method = /METHOD=([A-Z0-9-]+)/.exec(l)?.[1] ?? 'NONE';
      const uri = /URI="([^"]+)"/.exec(l)?.[1];
      const iv = /IV=0[xX]([0-9a-fA-F]+)/.exec(l)?.[1];
      key = method === 'NONE' || !uri ? undefined : { method, uri, ...(iv ? { iv: Buffer.from(iv.padStart(32, '0').slice(-32), 'hex') } : {}) };
    } else if (l && !l.startsWith('#')) out.push({ uri: l.trim(), seq: seq++, ...(map ? { map } : {}), ...(key ? { key } : {}) });
  }
  return out;
}
const seqIv = (n: number): Buffer => { const b = Buffer.alloc(16); b.writeBigUInt64BE(BigInt(n), 8); return b; };

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const get = (f: Fetch, url: string, ms: number) => f(url, { signal: AbortSignal.timeout(ms), redirect: 'follow', headers: { 'user-agent': UA } });

/** the newest finished segment (plus its fMP4 init section) of a media playlist, decrypted when it is AES-128 */
async function segmentOf(text: string, base: string, f: Fetch, ms: number): Promise<Buffer | 'encrypted' | undefined> {
  // the newest segment may still be written: take the one before it
  const segs = mediaSegments(text);
  const pick = segs[Math.max(0, segs.length - 2)];
  if (!pick) return undefined;
  if (pick.key && pick.key.method !== 'AES-128') return 'encrypted';
  const parts: Buffer[] = [];
  if (pick.map) { const mr = await get(f, new URL(pick.map, base).toString(), ms); if (!mr.ok) return undefined; parts.push(Buffer.from(await mr.arrayBuffer())); }
  const sr = await get(f, new URL(pick.uri, base).toString(), 20_000);
  if (!sr.ok) return undefined;
  let body = Buffer.from(await sr.arrayBuffer());
  if (body.length < 4000) return undefined;
  if (pick.key) {
    // AES-128 (Pluto and other ad-stitched FAST channels): the key is a 16-byte file, the IV is given or is the media sequence number
    const kr = await get(f, new URL(pick.key.uri, base).toString(), ms);
    if (!kr.ok) return undefined;
    const key = Buffer.from(await kr.arrayBuffer());
    if (key.length !== 16) return undefined;
    const d = createDecipheriv('aes-128-cbc', key, pick.key.iv ?? seqIv(pick.seq)).setAutoPadding(false);
    body = Buffer.concat([d.update(body), d.final()]);
  }
  parts.push(body);
  return Buffer.concat(parts);
}

/**
 * One finished segment (plus its fMP4 init section) of the rendition we would play: the best H.264 one up to 25 Mbps. undefined when the
 * stream does not deliver; 'encrypted' when its segments are AES-encrypted (they cannot be judged by picture, only by delivery).
 */
export async function fetchSample(url: string, f: Fetch, ms = 15_000): Promise<Buffer | 'encrypted' | undefined> {
  try {
    let r = await get(f, url, ms);
    if (!r.ok) return undefined;
    let text = await r.text();
    let base = r.url || url;
    if (text.includes('#EXT-X-STREAM-INF')) {
      const vs = parseMaster(text, base).sort((a, b) => b.bw - a.bw);
      const v = vs.find((x) => !x.hevc && x.bw <= 25_000_000) ?? vs.find((x) => x.bw <= 25_000_000) ?? vs[vs.length - 1];
      if (!v) return undefined;
      r = await get(f, v.url, ms);
      if (!r.ok) return undefined;
      text = await r.text();
      base = r.url || v.url;
    }
    return await segmentOf(text, base, f, ms);
  } catch {
    return undefined;
  }
}

/** one segment of the stream's separate sound track (EXT-X-MEDIA TYPE=AUDIO), undefined when it has none */
export async function fetchSoundSample(url: string, f: Fetch, ms = 15_000): Promise<Buffer | undefined> {
  try {
    const r = await get(f, url, ms);
    if (!r.ok) return undefined;
    const base = r.url || url;
    const rows = (await r.text()).split(/\r?\n/).filter((l) => l.startsWith('#EXT-X-MEDIA:') && /TYPE=AUDIO/.test(l) && /URI="/.test(l));
    const uri = /URI="([^"]+)"/.exec(rows.find((l) => /DEFAULT=YES/.test(l)) ?? rows[0] ?? '')?.[1];
    if (!uri) return undefined;
    const a = await get(f, new URL(uri, base).toString(), ms);
    if (!a.ok) return undefined;
    const got = await segmentOf(await a.text(), a.url || new URL(uri, base).toString(), f, ms);
    return got === 'encrypted' ? undefined : got;
  } catch {
    return undefined;
  }
}

class RunnerUnavailable extends Error {}
/** the server itself had no way out: nothing was learned about the channel */
class Offline extends Error {}

export interface ChannelState { verdict: Verdict; at: number; bad: number; firstBadAt?: number; hidden: boolean; next: number; url?: string; /** streams of the channel that showed no programme on that check, while another did */ badUrls?: string[] }

export interface ChannelCheckOptions {
  /** the published free channels: name + its streams, best first */
  channels: () => { name: string; urls: string[] }[];
  fetch: Fetch;
  run?: CheckRunner;
  file: string;
  now?: () => number;
  log?: (m: string) => void;
  okEveryMs?: number;
  confirmMs?: number;
  backoffMs?: number;
  maxBackoffMs?: number;
  /** pause between two channels (keeps the NAS quiet: one decode every few seconds at most) */
  gapMs?: number;
  /** a channel dead (or black) and hidden for this long leaves the lineup altogether (retired) */
  retireMs?: number;
  /** a retired channel's state is forgotten this long after it retired, so the next lineup refresh gives it one fresh chance */
  retireForMs?: number;
  timeoutMs?: number;
  /** a stream whose playlist -> rendition -> one segment took longer than this is too slow to start (verdict 'slow'); 0 = off */
  slowMs?: number;
  /** a press on a hidden channel (or a failed play) re-checks it at most this often */
  recheckEveryMs?: number;
  /** is this channel starred by anyone? Starred ones are checked every `starredEveryMs` */
  starred?: (name: string) => boolean;
  starredEveryMs?: number;
  /** can the server reach the outside at all? Asked before a channel that did not answer is counted as bad */
  online?: () => Promise<boolean>;
  /** every verdict 'ok' (the channel's health flag is cleared with it) */
  onOk?: (name: string) => void;
}

export class ChannelCheck {
  private st = new Map<string, ChannelState>();
  private o: Required<Omit<ChannelCheckOptions, 'log'>> & { log: (m: string) => void };
  private timer?: NodeJS.Timeout;
  private running = false;
  private inflight = new Map<string, Promise<ChannelState>>();
  private stopped = false;
  private dirty = false;
  /** bumped whenever a channel is hidden or shown again (the guide caches against it) */
  version = 0;

  constructor(o: ChannelCheckOptions) {
    this.o = {
      run: spawnCheckRunner(), now: Date.now, log: () => undefined,
      okEveryMs: 6 * 3600_000, confirmMs: 30 * 60_000, backoffMs: 30 * 60_000, maxBackoffMs: 6 * 3600_000, gapMs: 3000, timeoutMs: 20_000, slowMs: Number(process.env.LIVE_CHECK_SLOW_MS ?? 12_000), retireMs: 7 * 24 * 3600_000, retireForMs: 30 * 24 * 3600_000, recheckEveryMs: 60_000,
      starred: () => false, starredEveryMs: 10 * 60_000, online: async () => true, onOk: () => undefined,
      ...o,
    };
    try {
      for (const [k, v] of JSON.parse(readFileSync(o.file, 'utf8')) as [string, ChannelState][]) this.st.set(k, v);
    } catch { /* first run */ }
  }

  private key = (name: string) => name.trim().toLowerCase();
  isHidden(name: string): boolean { return !!this.st.get(this.key(name))?.hidden; }
  /**
   * Gone for good (Edison, 12 Dec 2026: "if they are just dead channels just get rid of them"): no picture (dead or black, not a still
   * music card) on every check for `retireMs`. Measured that day: the hidden dead channels were playlists frozen days to years ago whose
   * segments answer 403/404, and 404 playlists. The lineup drops a retired channel (iptvorg.ts), so Jellyfin and the guide never list it;
   * after `retireForMs` its state is forgotten and it gets one fresh look.
   */
  retired(name: string): boolean { return this.isRetired(this.st.get(this.key(name))); }
  private isRetired(s: ChannelState | undefined): boolean {
    if (!s || !s.hidden || (s.verdict !== 'dead' && s.verdict !== 'black') || s.firstBadAt === undefined) return false;
    const age = this.o.now() - s.firstBadAt;
    return age >= this.o.retireMs && age < this.o.retireMs + this.o.retireForMs;
  }
  /** how many channels are hidden now */
  count(): number { let n = 0; for (const s of this.st.values()) if (s.hidden) n++; return n; }
  state(name: string): ChannelState | undefined { return this.st.get(this.key(name)); }
  /** the stream a check last saw playing, when it was not the channel's first one */
  workingUrl(name: string): string | undefined { const s = this.st.get(this.key(name)); return s && s.verdict === 'ok' ? s.url : undefined; }
  /** a stream of this channel that showed no programme on the last check, while another of its streams did */
  isBadStream(name: string, url: string): boolean { return !!this.st.get(this.key(name))?.badUrls?.includes(url); }
  summary(): { checked: number; ok: number; hidden: number; bad: Record<string, number> } {
    const bad: Record<string, number> = {};
    let ok = 0; let hidden = 0;
    for (const s of this.st.values()) { if (s.verdict === 'ok') ok++; else bad[s.verdict] = (bad[s.verdict] ?? 0) + 1; if (s.hidden) hidden++; }
    return { checked: this.st.size, ok, hidden, bad };
  }

  /** fold one verdict into the channel's state (pure state machine; exported behaviour is tested through it) */
  record(name: string, v: Verdict, url: string | undefined, badUrls: string[] = []): ChannelState {
    const k = this.key(name);
    const t = this.o.now();
    const prev = this.st.get(k);
    const star = this.o.starred(name);
    let s: ChannelState;
    if (v === 'ok') {
      s = { verdict: 'ok', at: t, bad: 0, hidden: false, next: t + (star ? this.o.starredEveryMs : this.o.okEveryMs), ...(url ? { url } : {}), ...(badUrls.length ? { badUrls } : {}) };
    } else {
      const bad = (prev?.bad ?? 0) + 1;
      const firstBadAt = prev && prev.bad > 0 ? prev.firstBadAt ?? t : t;
      // a frozen picture can be a quiet moment (a music channel's cover art, a long still shot), and a slow origin can have a bad half hour:
      // both need a third look before they hide
      // (a starred channel is looked at every few minutes, so its two or three looks fit in less time)
      const confirm = star ? Math.min(this.o.confirmMs, this.o.starredEveryMs) : this.o.confirmMs;
      const hidden = !!prev?.hidden || (bad >= (v === 'still' || v === 'slow' ? 3 : 2) && t - firstBadAt >= confirm);
      const next = t + (star ? this.o.starredEveryMs : hidden ? Math.min(this.o.maxBackoffMs, this.o.backoffMs * 2 ** Math.min(20, Math.max(0, bad - 2))) : this.o.confirmMs);
      s = { verdict: v, at: t, bad, firstBadAt, hidden, next };
    }
    if (!!prev?.hidden !== s.hidden) {
      this.version++;
      this.o.log(`channel check: ${name} ${s.hidden ? `hidden (${v})` : 'plays again, shown'}`);
    }
    this.st.set(k, s);
    this.dirty = true;
    if (v === 'ok') this.o.onOk(name);
    return s;
  }

  /** the picture's verdict for one sample; a still picture with a programme's sound is a music / radio channel playing */
  private async judge(url: string, sample: Buffer): Promise<Verdict> {
    const run = async (args: string[], input: Buffer): Promise<string> => {
      const out = await this.o.run(args, input, this.o.timeoutMs);
      if (out === null) throw new RunnerUnavailable();
      return out;
    };
    const v = judgeFrames(parseSignalStats(await run(ffmpegCheckArgs(), sample)));
    if (v !== 'still') return v;
    if (hasProgrammeSound(await run(ffmpegSoundArgs(), sample))) return 'ok';
    const sound = await fetchSoundSample(url, this.o.fetch);
    return sound && hasProgrammeSound(await run(ffmpegSoundArgs(), sound)) ? 'ok' : v;
  }

  /** check one channel: its streams in order until one plays (an encrypted stream that delivers counts as playing) */
  checkOne(name: string, urls: string[]): Promise<ChannelState> {
    // (a press and the sweep can ask for the same channel at once: one check answers both, or it would count twice)
    const k = this.key(name);
    const have = this.inflight.get(k);
    if (have) return have;
    const p = this.checkStreams(name, urls).finally(() => { this.inflight.delete(k); });
    this.inflight.set(k, p);
    return p;
  }
  private async checkStreams(name: string, urls: string[]): Promise<ChannelState> {
    let worst: Verdict = 'dead';
    const bad: string[] = [];
    const plays = (u: string) => this.record(name, 'ok', u === urls[0] ? undefined : u, bad);
    for (const u of urls.slice(0, 4)) {
      const t0 = performance.now();
      const sample = await fetchSample(u, this.o.fetch);
      // 14 Dec 2026, every channel timed the way a player starts it: a few origins (30A's channels) need 10-15 s for one segment, which
      // reads as "loads forever". Such a stream plays, but too slowly to start: another stream of the channel is tried, and a channel with
      // nothing faster is hidden like a still one (three slow looks, half an hour apart)
      const slow = !!this.o.slowMs && performance.now() - t0 > this.o.slowMs;
      if (sample === 'encrypted') {
        if (!slow) return plays(u);
        if (worst === 'dead') worst = 'slow';
        continue;
      }
      if (!sample) { bad.push(u); continue; }
      const v = await this.judge(u, sample);
      if (v === 'ok' && !slow) return plays(u);
      if (v !== 'ok') bad.push(u);
      if (worst === 'dead' || (worst === 'slow' && v !== 'ok')) worst = v === 'ok' ? 'slow' : v;
    }
    if (worst === 'dead' && !(await this.o.online().catch(() => false))) throw new Offline();
    return this.record(name, worst, undefined);
  }

  private looked = new Map<string, number>();
  /**
   * Something contradicts the last verdict (a press on a hidden channel, a play that found no stream): look at the channel now, beside the
   * sweep, at most once per `recheckEveryMs` per channel. Resolves with whether it plays; undefined when it was not looked at (asked a moment
   * ago, not in the free lineup, ffmpeg missing, the server offline).
   */
  async look(name: string): Promise<boolean | undefined> {
    const k = this.key(name);
    const busy = this.inflight.get(k);
    const t = this.o.now();
    if (!busy && t - (this.looked.get(k) ?? -Infinity) < this.o.recheckEveryMs) return undefined;
    const c = this.o.channels().find((x) => this.key(x.name) === k);
    if (!c?.urls.length) return undefined;
    this.looked.delete(k);
    this.looked.set(k, t);
    if (this.looked.size > 500) this.looked.delete(this.looked.keys().next().value as string);
    try {
      const s = await (busy ?? this.checkOne(c.name, c.urls));
      if (!this.running) this.save();
      return s.verdict === 'ok';
    } catch { return undefined; }
  }

  /** one pass over the channels that are due (never-checked first), stopping when `budgetMs` is spent */
  async sweep(budgetMs = 50 * 60_000): Promise<number> {
    if (this.running) return 0;
    this.running = true;
    const t0 = this.o.now();
    let n = 0;
    try {
      const list = this.o.channels();
      const live = new Set(list.map((c) => this.key(c.name)));
      // forget channels that left the lineup
      // (a retired channel left on purpose: its state stays until its time is up, or it would come straight back)
      for (const k of [...this.st.keys()]) if (!live.has(k) && !this.isRetired(this.st.get(k))) { if (this.st.get(k)!.hidden) this.version++; this.st.delete(k); this.dirty = true; }
      const dueAt = (c: { name: string }) => this.st.get(this.key(c.name))?.next ?? 0;
      const starred = list.filter((c) => c.urls.length && this.o.starred(c.name));
      // (a channel starred since its last check is due by its starred interval, not by the long one it was given then)
      const starDue = () => starred.filter((c) => Math.min(dueAt(c), (this.st.get(this.key(c.name))?.at ?? 0) + this.o.starredEveryMs) <= this.o.now());
      const rest = list.filter((c) => c.urls.length && !starred.includes(c) && dueAt(c) <= this.o.now()).sort((a, b) => dueAt(a) - dueAt(b));
      let stop = false;
      const check = async (c: { name: string; urls: string[] }): Promise<void> => {
        const e = await this.checkOne(c.name, c.urls).then(() => undefined, (x: unknown) => x);
        if (e instanceof RunnerUnavailable) this.o.log('channel check: ffmpeg did not start; nothing judged this pass');
        else if (e instanceof Offline) this.o.log('channel check: the server can\'t reach the internet (or its VPN); nothing judged this pass');
        else if (e === undefined) {
          n++;
          if (n % 50 === 0) this.save();
          if (this.o.gapMs) await new Promise((r) => setTimeout(r, this.o.gapMs).unref());
          return;
        }
        stop = true;
      };
      const over = () => stop || this.stopped || this.o.now() - t0 > budgetMs;
      // a long pass (hundreds of channels) stops for the starred ones whenever they are due again
      for (let i = -1; i < rest.length && !over(); i++) {
        for (const c of starDue()) { if (over()) break; await check(c); }
        if (i >= 0 && !over()) await check(rest[i]!);
      }
    } finally {
      this.running = false;
      this.save();
    }
    if (n) { const s = this.summary(); this.o.log(`channel check: ${n} checked; ${s.ok} playing, ${s.hidden} hidden of ${s.checked} (${JSON.stringify(s.bad)})`); }
    return n;
  }

  save(): void {
    if (!this.dirty) return;
    this.dirty = false;
    try { mkdirSync(dirname(this.o.file), { recursive: true }); writeFileSync(this.o.file, JSON.stringify([...this.st])); } catch { /* best effort */ }
  }

  /** sweep now and then every `everyMs` (each sweep only checks what is due) */
  start(everyMs = 5 * 60_000, firstMs = 2 * 60_000): void {
    const run = () => void this.sweep().catch(() => undefined);
    setTimeout(run, firstMs).unref();
    this.timer = setInterval(run, everyMs);
    this.timer.unref();
  }
  stop(): void { this.stopped = true; if (this.timer) clearInterval(this.timer); this.save(); }
}

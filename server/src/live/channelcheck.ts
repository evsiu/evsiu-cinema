// Channel check: a slow, recurring sweep that finds which free live channels really play (Dec 2026). The playlist probe and the ranker
// only prove that a stream ANSWERS; plenty of channels answer with a black screen, a frozen "we'll be right back" card or sound only,
// and those cluttered the Live page. Here each published channel gets one finished segment of its stream downloaded (through the
// same VPN egress and per-host headers as the relay) and decoded by ffmpeg for a few seconds, and the picture is judged:
//   ok     moving picture
//   still  a picture that does not change (a slate, a test card, a frozen feed)
//   black  no light in the picture
//   dead   no playlist, no segment, no video track, or nothing ffmpeg can decode
// A channel is HIDDEN only after two bad checks in a row at least `confirmMs` apart (three for a still picture; one bad moment never hides it), and stays hidden
// until a check finds it playing; hidden channels are checked again with a growing gap (2 h, 4 h ... `maxBackoffMs`), so a channel
// that comes back reappears by itself. Working channels are re-checked every `okEveryMs`. One ffmpeg at a time; state is kept on disk.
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
  } catch {
    return undefined;
  }
}

class RunnerUnavailable extends Error {}

export interface ChannelState { verdict: Verdict; at: number; bad: number; firstBadAt?: number; hidden: boolean; next: number; url?: string }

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
  /** a press on a hidden channel re-checks it at most this often */
  recheckEveryMs?: number;
}

export class ChannelCheck {
  private st = new Map<string, ChannelState>();
  private o: Required<Omit<ChannelCheckOptions, 'log'>> & { log: (m: string) => void };
  private timer?: NodeJS.Timeout;
  private running = false;
  private stopped = false;
  private dirty = false;
  /** bumped whenever a channel is hidden or shown again (the guide caches against it) */
  version = 0;

  constructor(o: ChannelCheckOptions) {
    this.o = {
      run: spawnCheckRunner(), now: Date.now, log: () => undefined,
      okEveryMs: 12 * 3600_000, confirmMs: 30 * 60_000, backoffMs: 2 * 3600_000, maxBackoffMs: 24 * 3600_000, gapMs: 3000, timeoutMs: 20_000, slowMs: Number(process.env.LIVE_CHECK_SLOW_MS ?? 12_000), retireMs: 7 * 24 * 3600_000, retireForMs: 30 * 24 * 3600_000, recheckEveryMs: 10 * 60_000,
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
  summary(): { checked: number; ok: number; hidden: number; bad: Record<string, number> } {
    const bad: Record<string, number> = {};
    let ok = 0; let hidden = 0;
    for (const s of this.st.values()) { if (s.verdict === 'ok') ok++; else bad[s.verdict] = (bad[s.verdict] ?? 0) + 1; if (s.hidden) hidden++; }
    return { checked: this.st.size, ok, hidden, bad };
  }

  /** fold one verdict into the channel's state (pure state machine; exported behaviour is tested through it) */
  record(name: string, v: Verdict, url: string | undefined): ChannelState {
    const k = this.key(name);
    const t = this.o.now();
    const prev = this.st.get(k);
    let s: ChannelState;
    if (v === 'ok') {
      s = { verdict: 'ok', at: t, bad: 0, hidden: false, next: t + this.o.okEveryMs, ...(url ? { url } : {}) };
    } else {
      const bad = (prev?.bad ?? 0) + 1;
      const firstBadAt = prev && prev.bad > 0 ? prev.firstBadAt ?? t : t;
      // a frozen picture can be a quiet moment (a music channel's cover art, a long still shot), and a slow origin can have a bad half hour:
      // both need a third look before they hide
      const hidden = !!prev?.hidden || (bad >= (v === 'still' || v === 'slow' ? 3 : 2) && t - firstBadAt >= this.o.confirmMs);
      const next = hidden ? t + Math.min(this.o.maxBackoffMs, this.o.backoffMs * 2 ** Math.max(0, bad - 2)) : t + this.o.confirmMs;
      s = { verdict: v, at: t, bad, firstBadAt, hidden, next };
    }
    if (!!prev?.hidden !== s.hidden) {
      this.version++;
      this.o.log(`channel check: ${name} ${s.hidden ? `hidden (${v})` : 'plays again, shown'}`);
    }
    this.st.set(k, s);
    this.dirty = true;
    return s;
  }

  /** check one channel: its streams in order until one plays (an encrypted stream that delivers counts as playing) */
  async checkOne(name: string, urls: string[]): Promise<ChannelState> {
    let worst: Verdict = 'dead';
    for (const u of urls.slice(0, 4)) {
      const t0 = performance.now();
      const sample = await fetchSample(u, this.o.fetch);
      // 14 Dec 2026, every channel timed the way a player starts it: a few origins (30A's channels) need 10-15 s for one segment, which
      // reads as "loads forever". Such a stream plays, but too slowly to start: another stream of the channel is tried, and a channel with
      // nothing faster is hidden like a still one (three slow looks, half an hour apart)
      const slow = !!this.o.slowMs && performance.now() - t0 > this.o.slowMs;
      if (sample === 'encrypted') {
        if (!slow) return this.record(name, 'ok', u === urls[0] ? undefined : u);
        if (worst === 'dead') worst = 'slow';
        continue;
      }
      if (!sample) continue;
      const out = await this.o.run(ffmpegCheckArgs(), sample, this.o.timeoutMs);
      if (out === null) throw new RunnerUnavailable();
      const v = judgeFrames(parseSignalStats(out));
      if (v === 'ok' && !slow) return this.record(name, 'ok', u === urls[0] ? undefined : u);
      if (worst === 'dead' || (worst === 'slow' && v !== 'ok')) worst = v === 'ok' ? 'slow' : v;
    }
    return this.record(name, worst, undefined);
  }

  private rechecked = new Map<string, number>();
  /**
   * Somebody pressed a hidden channel: look at it again now (in the background, at most once per `recheckEveryMs` per channel), so a
   * channel whose source came back plays on the next press instead of waiting hours for its backed-off check. During a sweep it is only
   * moved to the front of the queue (one ffmpeg at a time).
   */
  recheck(name: string): void {
    const k = this.key(name);
    const s = this.st.get(k);
    const t = this.o.now();
    if (!s?.hidden || t - (this.rechecked.get(k) ?? 0) < this.o.recheckEveryMs) return;
    this.rechecked.set(k, t);
    if (this.rechecked.size > 500) this.rechecked.delete(this.rechecked.keys().next().value as string);
    if (this.running) { s.next = t; this.dirty = true; return; }
    const c = this.o.channels().find((x) => this.key(x.name) === k);
    if (!c?.urls.length) return;
    this.running = true;
    void this.checkOne(c.name, c.urls).catch(() => undefined).finally(() => { this.running = false; this.save(); });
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
      const due = list.filter((c) => c.urls.length && (this.st.get(this.key(c.name))?.next ?? 0) <= this.o.now())
        .sort((a, b) => (this.st.get(this.key(a.name))?.next ?? 0) - (this.st.get(this.key(b.name))?.next ?? 0));
      for (const c of due) {
        if (this.stopped || this.o.now() - t0 > budgetMs) break;
        const stop = await this.checkOne(c.name, c.urls).then(() => false, (e) => e instanceof RunnerUnavailable);
        if (stop) { this.o.log('channel check: ffmpeg did not start; nothing judged this pass'); break; }
        n++;
        if (n % 50 === 0) this.save();
        if (this.o.gapMs) await new Promise((r) => setTimeout(r, this.o.gapMs).unref());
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
  start(everyMs = 10 * 60_000, firstMs = 5 * 60_000): void {
    const run = () => void this.sweep().catch(() => undefined);
    setTimeout(run, firstMs).unref();
    this.timer = setInterval(run, everyMs);
    this.timer.unref();
  }
  stop(): void { this.stopped = true; if (this.timer) clearInterval(this.timer); this.save(); }
}

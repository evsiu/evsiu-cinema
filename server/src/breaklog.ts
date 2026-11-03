// The audit trail of the CNN break detector (breakdetect.ts, docs/ads-break-detection.md): every span it declares, ends, cuts or drops is
// written as one JSON line, with three small pictures (start, middle, end) kept for review, so a week of real news can be checked for
// false positives. The admin labels each span good / false-positive; enough false positives in a day switch that feed's detector off.
//
// Files under BREAK_LOG_DIR (default: <state dir>/breakdetect):
//   events.jsonl, events.1.jsonl ...  the audit lines, rotated by size, total capped (BREAK_LOG_MAX_MB, default 20)
//   spans.json                        the review index (one record per span, newest last, capped), including the labels
//   disabled.json                     feeds switched off (persisted across restarts)
//   shots/<spanId>-<start|mid|end>.jpg  320x180 JPEGs, FIFO-evicted (BREAK_SHOTS_MAX / BREAK_SHOTS_MAX_MB)
// Nothing here runs unless the detector runs, which only happens while a player that asked for ads (`?ads=1`) polls the channel.
import { spawn } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { FRAME_H, FRAME_W, type EndReason, type Feat, type Shot, type SpanSink } from './breakdetect';

export type Label = 'good' | 'fp';
export type ShotKind = 'start' | 'mid' | 'end';
export const SHOT_KINDS: readonly ShotKind[] = ['start', 'mid', 'end'];

export interface SpanRecord {
  id: string;
  feed: string;
  /** playlist this was seen on (query stripped) */
  key: string;
  /** wall clock, ms: when the span was declared / its estimated first picture / when it ended */
  declaredAt: number;
  startedAt: number;
  endedAt?: number;
  /** offsets (s) on the channel's relay timeline, and segment names the start / declare / end fall in */
  start: number;
  declaredT: number;
  end?: number;
  startSeg?: string;
  declaredSeg?: string;
  endSeg?: string;
  /** seconds covered (end - start), set when it ends */
  dur?: number;
  /** seconds of unbroken break look it took to declare it */
  confirmedAfter: number;
  reason?: EndReason;
  scores: { declare: Partial<Feat>; end?: Partial<Feat> };
  shots: ShotKind[];
  label?: Label;
  labelledAt?: number;
}

export interface LogConfig {
  dir: string;
  /** one events file is rotated at this size; the files together never exceed maxTotalBytes */
  maxFileBytes: number;
  maxTotalBytes: number;
  maxSpans: number;
  maxShots: number;
  maxShotBytes: number;
  /** auto-safety: this many false-positive spans of one feed inside the window switch the feed off */
  fpDisableN: number;
  fpWindowMs: number;
}

export function logConfigFromEnv(stateDir: string, env: NodeJS.ProcessEnv = process.env): LogConfig {
  const num = (v: string | undefined, d: number, min: number): number => {
    const n = Number(v);
    return v !== undefined && v !== '' && Number.isFinite(n) && n >= min ? n : d;
  };
  const totalMb = num(env.BREAK_LOG_MAX_MB, 20, 1);
  return {
    dir: env.BREAK_LOG_DIR || join(stateDir, 'breakdetect'),
    maxFileBytes: Math.max(64 * 1024, Math.floor((totalMb * 1024 * 1024) / 10)),
    maxTotalBytes: Math.floor(totalMb * 1024 * 1024),
    maxSpans: Math.floor(num(env.BREAK_SPANS_MAX, 500, 10)),
    maxShots: Math.floor(num(env.BREAK_SHOTS_MAX, 900, 3)),
    maxShotBytes: Math.floor(num(env.BREAK_SHOTS_MAX_MB, 25, 1) * 1024 * 1024),
    fpDisableN: Math.floor(num(env.BREAK_FP_DISABLE_N, 2, 1)),
    fpWindowMs: num(env.BREAK_FP_WINDOW_H, 24, 1) * 3_600_000,
  };
}

/** `BREAK_LOG=off` keeps the detector but writes nothing (and keeps no pictures) */
export const breakLogEnabled = (env: NodeJS.ProcessEnv = process.env): boolean => !/^(off|0|false)$/i.test((env.BREAK_LOG ?? '').trim());

// ---------- the pure parts ----------

/** whether the next line needs a fresh file, and how many rotated files may stay so that current + rotated never pass the total cap */
export function rotationPlan(currentBytes: number, lineBytes: number, maxFileBytes: number, maxTotalBytes: number): { rotate: boolean; keepRotated: number } {
  const files = Math.max(2, Math.floor(maxTotalBytes / maxFileBytes));
  return { rotate: currentBytes > 0 && currentBytes + lineBytes > maxFileBytes, keepRotated: files - 1 };
}

/** FIFO: ids to drop (oldest first) until at most `maxCount` items and `maxBytes` remain; the newest item is never dropped */
export function evictOldest(items: readonly { id: string; bytes: number }[], maxCount: number, maxBytes: number): string[] {
  const out: string[] = [];
  let count = items.length;
  let bytes = items.reduce((a, b) => a + b.bytes, 0);
  for (let i = 0; i < items.length - 1 && (count > maxCount || bytes > maxBytes); i++) {
    out.push(items[i]!.id);
    count--;
    bytes -= items[i]!.bytes;
  }
  return out;
}

/** labelled false-positive rate: fp / (good + fp); null while nothing is labelled */
export function fpRate(spans: readonly Pick<SpanRecord, 'label'>[]): number | null {
  let good = 0;
  let fp = 0;
  for (const s of spans) {
    if (s.label === 'good') good++;
    else if (s.label === 'fp') fp++;
  }
  return good + fp ? fp / (good + fp) : null;
}

/** the auto-safety: true when `n` or more spans of the feed declared inside the window are labelled false-positive */
export function shouldDisable(spans: readonly SpanRecord[], feed: string, now: number, n: number, windowMs: number): boolean {
  let c = 0;
  for (const s of spans) if (s.feed === feed && s.label === 'fp' && s.declaredAt >= now - windowMs && s.declaredAt <= now + 60_000) c++;
  return c >= n;
}

export interface FeedSummary {
  feed: string;
  declared: number;
  open: number;
  coveredSec: number;
  good: number;
  falsePositive: number;
  unlabelled: number;
  fpRate: number | null;
  disabled: DisabledInfo | null;
}
export interface BreakSummary {
  total: FeedSummary;
  feeds: FeedSummary[];
  /** auto-safety settings in force */
  autoDisable: { n: number; windowH: number };
  /** spans / pictures kept */
  kept: { spans: number; shots: number; shotBytes: number };
}
export interface DisabledInfo { at: number; by: 'auto' | 'admin'; why: string }

const emptyFeed = (feed: string, disabled: DisabledInfo | null): FeedSummary => ({ feed, declared: 0, open: 0, coveredSec: 0, good: 0, falsePositive: 0, unlabelled: 0, fpRate: null, disabled });

export function summarize(spans: readonly SpanRecord[], disabled: Readonly<Record<string, DisabledInfo>>, knownFeeds: readonly string[] = []): Omit<BreakSummary, 'autoDisable' | 'kept'> {
  const by = new Map<string, FeedSummary>();
  const feedOf = (f: string): FeedSummary => {
    let x = by.get(f);
    if (!x) by.set(f, (x = emptyFeed(f, disabled[f] ?? null)));
    return x;
  };
  for (const f of knownFeeds) feedOf(f);
  for (const f of Object.keys(disabled)) feedOf(f);
  const add = (x: FeedSummary, s: SpanRecord): void => {
    x.declared++;
    if (s.endedAt === undefined) x.open++;
    else x.coveredSec += s.dur ?? 0;
    if (s.label === 'good') x.good++;
    else if (s.label === 'fp') x.falsePositive++;
    else x.unlabelled++;
  };
  const total = emptyFeed('all', null);
  for (const s of spans) {
    add(feedOf(s.feed), s);
    add(total, s);
  }
  for (const x of [...by.values(), total]) {
    x.coveredSec = Math.round(x.coveredSec * 10) / 10;
    x.fpRate = x.good + x.falsePositive ? x.falsePositive / (x.good + x.falsePositive) : null;
  }
  return { total, feeds: [...by.values()].sort((a, b) => a.feed.localeCompare(b.feed)) };
}

// ---------- JPEG ----------

export type JpegEncoder = (rgb: Shot) => Promise<Buffer | null>;

/** one extra cheap ffmpeg run on an already decoded 320x180 picture */
export function ffmpegJpeg(bin = process.env.FFMPEG || 'ffmpeg', timeoutMs = 10_000): JpegEncoder {
  return (rgb) =>
    new Promise((resolve) => {
      const p = spawn(bin, ['-hide_banner', '-loglevel', 'error', '-threads', '1', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-s', `${FRAME_W}x${FRAME_H}`, '-i', 'pipe:0', '-frames:v', '1', '-q:v', '6', '-f', 'image2pipe', '-c:v', 'mjpeg', 'pipe:1'], { stdio: ['pipe', 'pipe', 'ignore'] });
      const chunks: Buffer[] = [];
      let done = false;
      const end = (v: Buffer | null) => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        p.kill('SIGKILL');
        resolve(v);
      };
      const timer = setTimeout(() => end(null), timeoutMs);
      p.on('error', () => end(null));
      p.stdin!.on('error', () => undefined);
      p.stdout!.on('data', (c: Buffer) => chunks.push(c));
      p.on('close', (code) => end(code === 0 && chunks.length ? Buffer.concat(chunks) : null));
      p.stdin!.end(Buffer.from(rgb.buffer, rgb.byteOffset, rgb.byteLength));
    });
}

// ---------- the log ----------

const ID_RE = /^[a-z0-9]+-[0-9a-z]+-[0-9a-z]+$/;
export const validSpanId = (s: string): boolean => s.length < 64 && ID_RE.test(s);

export class BreakLog implements SpanSink {
  private spans: SpanRecord[] = [];
  private disabled: Record<string, DisabledInfo> = {};
  private seq = 0;
  private pending = new Set<Promise<void>>();
  private shotBytes = new Map<string, number>(); // `${id}-${kind}` -> bytes

  constructor(
    readonly cfg: LogConfig,
    private encode: JpegEncoder = ffmpegJpeg(),
    private now: () => number = Date.now,
    private warn: (msg: string) => void = () => undefined,
  ) {
    try {
      mkdirSync(join(cfg.dir, 'shots'), { recursive: true });
      this.spans = (JSON.parse(readFileSync(join(cfg.dir, 'spans.json'), 'utf8')) as SpanRecord[]).filter((s) => s && typeof s.id === 'string');
      for (const s of this.spans) if (s.endedAt === undefined) { s.endedAt = s.declaredAt; s.reason = 'abandoned'; s.end = s.declaredT; s.dur = 0; } // open when the server stopped
    } catch { /* first run, or unreadable: start empty */ }
    try {
      this.disabled = JSON.parse(readFileSync(join(cfg.dir, 'disabled.json'), 'utf8')) as Record<string, DisabledInfo>;
    } catch { /* none */ }
    try {
      for (const f of readdirSync(join(cfg.dir, 'shots'))) this.shotBytes.set(f.replace(/\.jpg$/, ''), statSync(join(cfg.dir, 'shots', f)).size);
    } catch { /* none */ }
  }

  // ----- SpanSink -----
  feedEnabled(feed: string): boolean { return !this.disabled[feed]; }

  declared(e: Parameters<SpanSink['declared']>[0]): string {
    const t = this.now();
    const id = `${e.feed}-${t.toString(36)}-${(this.seq++).toString(36)}`;
    const rec: SpanRecord = {
      id, feed: e.feed, key: e.key, declaredAt: t, startedAt: t - Math.round((e.declaredT - e.start) * 1000), start: e.start, declaredT: e.declaredT,
      startSeg: e.startSeg, declaredSeg: e.declaredSeg, confirmedAfter: Math.round((e.declaredT - e.start) * 10) / 10, scores: { declare: e.scores }, shots: [],
    };
    this.spans.push(rec);
    this.event({ ev: 'declared', id, feed: e.feed, startT: e.start, declaredT: e.declaredT, startSeg: e.startSeg, declaredSeg: e.declaredSeg, confirmedAfter: rec.confirmedAfter, pictures: e.pictures, scores: e.scores });
    if (e.start_shot) this.shot(rec, 'start', e.start_shot);
    if (e.mid_shot) this.shot(rec, 'mid', e.mid_shot);
    this.trim();
    this.saveSpans();
    return id;
  }

  midShot(id: string, shot: Shot): void {
    const rec = this.spans.find((s) => s.id === id);
    if (rec) this.shot(rec, 'mid', shot);
  }

  ended(id: string, e: Parameters<SpanSink['ended']>[1]): void {
    const rec = this.spans.find((s) => s.id === id);
    if (!rec) return;
    rec.endedAt = this.now();
    rec.end = e.end;
    rec.endSeg = e.endSeg;
    rec.dur = Math.round((e.end - rec.start) * 10) / 10;
    rec.reason = e.reason;
    rec.scores.end = e.scores;
    this.event({ ev: 'ended', id, feed: rec.feed, startT: rec.start, endT: e.end, endSeg: e.endSeg, dur: rec.dur, reason: e.reason, scores: e.scores });
    if (e.end_shot) this.shot(rec, 'end', e.end_shot);
    this.saveSpans();
  }

  // ----- review -----
  list(o: { feed?: string; label?: string; limit?: number; before?: number } = {}): SpanRecord[] {
    const lim = Math.min(Math.max(o.limit ?? 50, 1), 200);
    const out: SpanRecord[] = [];
    for (let i = this.spans.length - 1; i >= 0 && out.length < lim; i--) {
      const s = this.spans[i]!;
      if (o.feed && s.feed !== o.feed) continue;
      if (o.before && s.declaredAt >= o.before) continue;
      if (o.label === 'unlabelled' && s.label) continue;
      if ((o.label === 'good' || o.label === 'fp') && s.label !== o.label) continue;
      out.push(s);
    }
    return out;
  }

  get(id: string): SpanRecord | undefined { return this.spans.find((s) => s.id === id); }

  summary(knownFeeds: readonly string[] = []): BreakSummary {
    let shotBytes = 0;
    for (const b of this.shotBytes.values()) shotBytes += b;
    return {
      ...summarize(this.spans, this.disabled, knownFeeds),
      autoDisable: { n: this.cfg.fpDisableN, windowH: this.cfg.fpWindowMs / 3_600_000 },
      kept: { spans: this.spans.length, shots: this.shotBytes.size, shotBytes },
    };
  }

  /** label a span (null clears it); may switch the feed off. Returns the span and whether the auto-safety just fired */
  label(id: string, label: Label | null): { span: SpanRecord; disabledNow: boolean } | null {
    const rec = this.get(id);
    if (!rec) return null;
    if (label) { rec.label = label; rec.labelledAt = this.now(); } else { delete rec.label; delete rec.labelledAt; }
    this.event({ ev: 'labelled', id, feed: rec.feed, label });
    let disabledNow = false;
    if (label === 'fp' && !this.disabled[rec.feed] && shouldDisable(this.spans, rec.feed, this.now(), this.cfg.fpDisableN, this.cfg.fpWindowMs)) {
      this.disabled[rec.feed] = { at: this.now(), by: 'auto', why: `${this.cfg.fpDisableN} false-positive spans within ${this.cfg.fpWindowMs / 3_600_000} h` };
      this.event({ ev: 'feed_disabled', feed: rec.feed, by: 'auto', why: this.disabled[rec.feed]!.why });
      this.saveDisabled();
      disabledNow = true;
    }
    this.saveSpans();
    return { span: rec, disabledNow };
  }

  setEnabled(feed: string, enabled: boolean): void {
    if (enabled) {
      if (!this.disabled[feed]) return;
      delete this.disabled[feed];
      this.event({ ev: 'feed_enabled', feed, by: 'admin' });
    } else if (!this.disabled[feed]) {
      this.disabled[feed] = { at: this.now(), by: 'admin', why: 'switched off by the admin' };
      this.event({ ev: 'feed_disabled', feed, by: 'admin', why: this.disabled[feed]!.why });
    }
    this.saveDisabled();
  }

  disabledFeeds(): Readonly<Record<string, DisabledInfo>> { return this.disabled; }

  shotPath(id: string, kind: string): string | null {
    if (!validSpanId(id) || !(SHOT_KINDS as readonly string[]).includes(kind)) return null;
    const p = join(this.cfg.dir, 'shots', `${id}-${kind}.jpg`);
    return existsSync(p) ? p : null;
  }

  /** resolves when every picture being encoded is on disk (tests, shutdown) */
  async flush(): Promise<void> {
    while (this.pending.size) await Promise.all([...this.pending]);
  }

  // ----- internals -----
  private shot(rec: SpanRecord, kind: ShotKind, rgb: Shot): void {
    const p = this.encode(rgb)
      .then((jpg) => {
        if (!jpg || !this.get(rec.id)) return;
        writeFileSync(join(this.cfg.dir, 'shots', `${rec.id}-${kind}.jpg`), jpg);
        this.shotBytes.set(`${rec.id}-${kind}`, jpg.length);
        if (!rec.shots.includes(kind)) rec.shots.push(kind);
        this.trim();
        this.saveSpans();
      })
      .catch((e: Error) => this.warn(`break log: picture not saved (${e.message})`))
      .finally(() => this.pending.delete(p));
    this.pending.add(p);
  }

  /** FIFO caps: spans (index records), then pictures by count and bytes, oldest span first */
  private trim(): void {
    while (this.spans.length > this.cfg.maxSpans) this.dropShots(this.spans.shift()!.id);
    const per = new Map<string, number>();
    const order: string[] = [];
    for (const s of this.spans) {
      let b = 0;
      let n = 0;
      for (const k of SHOT_KINDS) {
        const x = this.shotBytes.get(`${s.id}-${k}`);
        if (x !== undefined) { b += x; n++; }
      }
      if (n) { per.set(s.id, n); order.push(s.id); }
    }
    // the cap counts pictures, so evict by span until both caps hold
    const items = order.map((id) => ({ id, bytes: SHOT_KINDS.reduce((a, k) => a + (this.shotBytes.get(`${id}-${k}`) ?? 0), 0) }));
    let count = [...per.values()].reduce((a, b) => a + b, 0);
    let bytes = items.reduce((a, b) => a + b.bytes, 0);
    for (let i = 0; i < items.length - 1 && (count > this.cfg.maxShots || bytes > this.cfg.maxShotBytes); i++) {
      const it = items[i]!;
      this.dropShots(it.id);
      const rec = this.spans.find((s) => s.id === it.id);
      if (rec) rec.shots = [];
      count -= per.get(it.id) ?? 0;
      bytes -= it.bytes;
    }
  }

  private dropShots(id: string): void {
    for (const k of SHOT_KINDS) {
      const key = `${id}-${k}`;
      if (!this.shotBytes.has(key)) continue;
      this.shotBytes.delete(key);
      try { rmSync(join(this.cfg.dir, 'shots', `${key}.jpg`), { force: true }); } catch { /* gone */ }
    }
  }

  private event(o: Record<string, unknown>): void {
    try {
      const line = JSON.stringify({ ts: new Date(this.now()).toISOString(), ...o }) + '\n';
      const file = join(this.cfg.dir, 'events.jsonl');
      let size = 0;
      try { size = statSync(file).size; } catch { /* none yet */ }
      const plan = rotationPlan(size, Buffer.byteLength(line), this.cfg.maxFileBytes, this.cfg.maxTotalBytes);
      if (plan.rotate) {
        rmSync(join(this.cfg.dir, `events.${plan.keepRotated}.jsonl`), { force: true });
        for (let i = plan.keepRotated - 1; i >= 1; i--) if (existsSync(join(this.cfg.dir, `events.${i}.jsonl`))) renameSync(join(this.cfg.dir, `events.${i}.jsonl`), join(this.cfg.dir, `events.${i + 1}.jsonl`));
        renameSync(file, join(this.cfg.dir, 'events.1.jsonl'));
      }
      appendFileSync(file, line);
    } catch (e) { this.warn(`break log: line not written (${(e as Error).message})`); }
  }

  private saveSpans(): void { this.write('spans.json', this.spans); }
  private saveDisabled(): void { this.write('disabled.json', this.disabled); }
  private write(name: string, data: unknown): void {
    try {
      const f = join(this.cfg.dir, name);
      writeFileSync(`${f}.tmp`, JSON.stringify(data));
      renameSync(`${f}.tmp`, f);
    } catch (e) { this.warn(`break log: ${name} not saved (${(e as Error).message})`); }
  }
}

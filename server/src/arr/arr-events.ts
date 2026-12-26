// Event-driven readiness (pipeline phase 2, item 4). Everything here is an ACCELERATOR: polling stays as the fallback, every
// piece fails open, and nothing in a webhook body is trusted beyond ids (a path or a title in a payload is never used; the state
// is re-read from the arr's own API by the callers).
//
//   hookTokenOk       constant-time compare of the shared secret (header X-Evsiu-Hook, or ?token= for old setups)
//   parseHook         a hostile-input-safe reader for Radarr / Sonarr webhook bodies (event whitelist, bounded numbers)
//   StageMachine      forward-only per item stage (idempotent: a repeated or late event never moves it back)
//   StatusWaiters     long-poll wake-ups: GET /api/status/:id?wait=N holds until something changed for that item
//   AltMountWatcher   while a request is active: poll AltMount's SAB history every ~400 ms; the moment an item is complete AND its
//                     path is visible, tell Sonarr / Radarr RefreshMonitoredDownloads (their own monitor runs once a minute)
//
// Kill switches: ARR_EVENTS=off (the extra events; Download/Upgrade stay as in batch 6), ALTMOUNT_WATCH=off, STATUS_WAIT=off,
// JF_DIRECT_REFRESH=off (see catalog.ts).
import { createHash, timingSafeEqual } from 'node:crypto';
import { mountFs } from '../playback/mountio';
import type { ArrEndpoint } from './arrstatus';
import { arrCall } from './arrhttp';
import { envPathMap } from '../envparse';

const { open, readdirTypes, stat } = mountFs('background');

export type ArrEventType = 'Grab' | 'Download' | 'Upgrade' | 'SeriesAdd' | 'MovieAdded' | 'EpisodeFileDelete' | 'MovieFileDelete' | 'ManualInteractionRequired' | 'Health' | 'HealthRestored' | 'DownloadFailure' | 'Test';
const EVENTS = new Set<string>(['Grab', 'Download', 'Upgrade', 'SeriesAdd', 'MovieAdded', 'EpisodeFileDelete', 'MovieFileDelete', 'ManualInteractionRequired', 'Health', 'HealthRestored', 'DownloadFailure', 'Test']);

export interface ArrEventsConfig {
  /** ARR_EVENTS=off: only Download / Upgrade are handled (the batch 6 behaviour) */
  extra: boolean;
  /** ARR_HOOK_MAX_BYTES: the webhook body limit (default 65536; Sonarr bodies are a few KB) */
  maxBodyBytes: number;
  /** ALTMOUNT_WATCH=off turns the SAB history watcher off */
  watch: boolean;
  watchPollMs: number;
  /** how long a completed item's path may take to appear before the kick goes out anyway */
  pathWaitMs: number;
  /** STATUS_WAIT=off: /api/status/:id ignores ?wait */
  statusWait: boolean;
  /** JF_DIRECT_REFRESH=off: the import event only scans the library as in batch 6 */
  directRefresh: boolean;
  /** the targeted Jellyfin poll after an import event */
  targetedPollMs: number;
  targetedPollMaxMs: number;
}

export function arrEventsConfigFromEnv(env: NodeJS.ProcessEnv = process.env): ArrEventsConfig {
  const n = (v: string | undefined, d: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, Number.isFinite(Number(v)) && v !== undefined && v !== '' ? Number(v) : d));
  const off = (v: string | undefined) => (v ?? '').toLowerCase() === 'off' || v === '0' || (v ?? '').toLowerCase() === 'false';
  return {
    extra: !off(env.ARR_EVENTS),
    maxBodyBytes: n(env.ARR_HOOK_MAX_BYTES, 65_536, 4_096, 1_048_576),
    watch: !off(env.ALTMOUNT_WATCH),
    watchPollMs: n(env.ALTMOUNT_WATCH_POLL_MS, 400, 150, 5_000),
    pathWaitMs: n(env.ALTMOUNT_PATH_WAIT_MS, 6_000, 0, 30_000),
    statusWait: !off(env.STATUS_WAIT),
    directRefresh: !off(env.JF_DIRECT_REFRESH),
    targetedPollMs: n(env.JF_TARGETED_POLL_MS, 300, 100, 3_000),
    targetedPollMaxMs: n(env.JF_TARGETED_POLL_MAX_MS, 15_000, 1_000, 60_000),
  };
}

/** constant-time secret compare (hashing first, so length differences leak nothing either) */
export function hookTokenOk(given: unknown, expected: string): boolean {
  if (!expected) return false;
  const h = (v: string) => createHash('sha256').update(v).digest();
  return timingSafeEqual(h(typeof given === 'string' ? given : ''), h(expected));
}

export interface HookEvent {
  type: ArrEventType;
  app: 'radarr' | 'sonarr' | 'unknown';
  tmdbId?: number;
  tvdbId?: number;
  imdbId?: string;
  /** episodes named by the event (numbers only) */
  episodes: { id?: number; season?: number; episode?: number }[];
  downloadId?: string;
  /** Health events: level + type only (the message is never stored verbatim) */
  health?: { level: string; type: string };
}

const posInt = (v: unknown): number | undefined => (typeof v === 'number' && Number.isInteger(v) && v > 0 && v < 1e9 ? v : undefined);
const small = (v: unknown, max = 64): string | undefined => (typeof v === 'string' && v.length > 0 ? v.slice(0, max).replace(/[^\w .:/-]/g, '') : undefined);

/** a webhook body → the few facts we use; null for anything that is not a known event. Paths and titles are dropped on purpose. */
export function parseHook(body: unknown): HookEvent | null {
  if (!body || typeof body !== 'object') return null;
  const b = body as Record<string, unknown>;
  const type = typeof b.eventType === 'string' && EVENTS.has(b.eventType) ? (b.eventType as ArrEventType) : null;
  if (!type) return null;
  const movie = b.movie && typeof b.movie === 'object' ? (b.movie as Record<string, unknown>) : undefined;
  const series = b.series && typeof b.series === 'object' ? (b.series as Record<string, unknown>) : undefined;
  const app: HookEvent['app'] = movie ? 'radarr' : series ? 'sonarr' : typeof b.applicationUrl === 'string' || typeof b.instanceName === 'string' ? (/radarr/i.test(String(b.instanceName ?? '')) ? 'radarr' : /sonarr/i.test(String(b.instanceName ?? '')) ? 'sonarr' : 'unknown') : 'unknown';
  const eps = Array.isArray(b.episodes) ? (b.episodes as unknown[]).slice(0, 50) : [];
  const ev: HookEvent = {
    type,
    app,
    tmdbId: posInt((movie ?? series)?.tmdbId),
    tvdbId: posInt(series?.tvdbId),
    imdbId: small((movie ?? series)?.imdbId, 16),
    episodes: eps.map((e) => (e && typeof e === 'object' ? { id: posInt((e as Record<string, unknown>).id), season: typeof (e as Record<string, unknown>).seasonNumber === 'number' ? (e as { seasonNumber: number }).seasonNumber : undefined, episode: posInt((e as Record<string, unknown>).episodeNumber) } : {})),
    downloadId: small(b.downloadId, 80),
  };
  if (type === 'Health' || type === 'HealthRestored') ev.health = { level: small(b.level, 16) ?? '', type: small(b.type, 48) ?? '' };
  return ev;
}

// ---------- forward-only stages ----------
export type ItemStage = 'searching' | 'grabbed' | 'downloading' | 'importing' | 'library' | 'ready';
const ORDER: ItemStage[] = ['searching', 'grabbed', 'downloading', 'importing', 'library', 'ready'];

export class StageMachine {
  private m = new Map<string, { stage: ItemStage; at: number; attention?: string }>();
  constructor(private readonly ttlMs = 60 * 60_000, private readonly now: () => number = Date.now) {}
  /** moves forward only; returns whether it moved (false = a repeated or late event: nothing to do) */
  advance(key: string, stage: ItemStage): boolean {
    this.prune();
    const cur = this.m.get(key);
    if (cur && ORDER.indexOf(cur.stage) >= ORDER.indexOf(stage)) return false;
    this.m.set(key, { stage, at: this.now(), attention: cur?.attention });
    return true;
  }
  get(key: string): ItemStage | undefined {
    const e = this.m.get(key);
    return e && this.now() - e.at < this.ttlMs ? e.stage : undefined;
  }
  /** the file went away (EpisodeFileDelete) or the item was asked for again: start over */
  reset(key: string): void {
    this.m.delete(key);
  }
  /** a human is needed (ManualInteractionRequired / import blocked); cleared by the next forward move */
  flag(key: string, why: string): void {
    const cur = this.m.get(key);
    this.m.set(key, { stage: cur?.stage ?? 'searching', at: this.now(), attention: why.slice(0, 60) });
  }
  attention(key: string): string | undefined {
    return this.m.get(key)?.attention;
  }
  get size(): number {
    return this.m.size;
  }
  private prune(): void {
    if (this.m.size < 2000) return;
    const t = this.now();
    for (const [k, e] of this.m) if (t - e.at > this.ttlMs) this.m.delete(k);
    while (this.m.size >= 2000) this.m.delete(this.m.keys().next().value as string);
  }
}

// ---------- long-poll wake-ups ----------
export class StatusWaiters {
  private w = new Map<string, Set<() => void>>();
  private total = 0;
  /** when each item (and "everything") was last notified: a wake that lands while the status is being read is not lost */
  private last = new Map<string, number>();
  private lastAll = 0;
  constructor(private readonly cap = 300, private now: () => number = Date.now) {}
  /**
   * resolves true when notified, false on the timeout (or at once when too many are waiting). `since`: when the caller read the state
   * it is waiting to see change; a notify after that resolves at once (9 Dec: an import event that arrived during the first status read
   * was lost and the long-poll sat out its full 3 s)
   */
  wait(key: string, ms: number, since?: number): Promise<boolean> {
    if (since !== undefined && Math.max(this.last.get(key) ?? 0, this.lastAll) >= since) return Promise.resolve(true);
    if (this.total >= this.cap || ms <= 0) return Promise.resolve(false);
    return new Promise((resolve) => {
      let done = false;
      const set = this.w.get(key) ?? new Set();
      const fin = (v: boolean) => {
        if (done) return;
        done = true;
        clearTimeout(t);
        set.delete(wake);
        if (!set.size) this.w.delete(key);
        this.total--;
        resolve(v);
      };
      const wake = () => fin(true);
      const t = setTimeout(() => fin(false), ms);
      t.unref?.();
      set.add(wake);
      this.w.set(key, set);
      this.total++;
    });
  }
  /** wake the waiters of one item (`movie:123`, `tv:456`); no key wakes everyone (an event we cannot place) */
  notify(key?: string): void {
    const t = this.now();
    if (key) {
      this.last.delete(key);
      this.last.set(key, t);
      if (this.last.size > 500) this.last.delete(this.last.keys().next().value as string);
    } else this.lastAll = t;
    const sets = key ? [this.w.get(key)] : [...this.w.values()];
    for (const s of sets) if (s) for (const f of [...s]) f();
  }
  get waiting(): number {
    return this.total;
  }
}

// ---------- AltMount completion watcher ----------
export interface AltMountWatchConfig {
  url: string;
  apiKey: string;
  pathMap: [string, string][];
  timeoutMs: number;
  /**
   * after a kick, while the arr still lists the download as waiting to import, kick again after each of these delays
   * (ALTMOUNT_REKICK=off: one kick only). The arr's first import try often fails ("ffprobe exited 1", "path does not
   * exist": its view of the new folder lags by a few seconds) and its own monitor only retries once a minute.
   */
  rekickMs?: number[];
}

export interface WatchDeps {
  fetchImpl: typeof fetch;
  arrs: () => { sonarr?: ArrEndpoint; radarr?: ArrEndpoint };
  /** is the completed item visible on the BFF's filesystem (default: fs.stat) */
  exists?: (path: string) => Promise<boolean>;
  now?: () => number;
  /** an item finished and the arr was kicked */
  onKicked?: (info: { nzoId: string; category: string; kicked: ('sonarr' | 'radarr')[]; pathMs: number; visible: boolean }) => void;
  log?: (msg: string, d?: Record<string, unknown>) => void;
  /** the arr no longer lists the download: imported. `ms` = from AltMount's completion to that moment (a slow import shows in the audit) */
  onImported?: (info: { nzoId: string; arr: 'sonarr' | 'radarr'; ms: number }) => void;
  /**
   * read the finished video ahead of its readers, in two phases (see PrewarmPhase and prewarmPlan; the largest video file in the folder).
   * Jellyfin's first look at a new film (ffprobe) then reads warm cache instead of cold Usenet articles: Killers of the Flower Moon took
   * 8.5 s from Radarr's import to Jellyfin listing it (10 Dec), most of it the probe of a cold 4K file.
   */
  prewarm?: (dir: string, phase: PrewarmPhase) => Promise<void>;
  /** the 'full' prewarm waits for the arr's import (or this long after the kick, default 20 s) */
  fullPrewarmAfterMs?: number;
}

/**
 * 'import': only the bytes the arr's own import reads (Radarr/Sonarr ffprobe every NEW file, whatever "Analyse video files" says: about
 * the first 50 MB and the MKV's tail). 'full': the long head Jellyfin's probe reads, started once the arr has imported.
 *
 * Why two phases (Spirited Away, 11 Dec 2026): the file was complete on AltMount at 23:33:08 but Radarr only accepted it at 23:33:43. Its
 * ffprobe read of bytes 32-96 MB waited on one Usenet article that got no answer for 10 s, twice, while our own 768 MB head warm (six
 * readers at once) and AltMount's 907-article import health check ran on the same connections. Other films that day took 8-13 s for this
 * step. Nothing waits on the long head until the arr has imported, so it now starts after the import instead of racing it.
 */
export type PrewarmPhase = 'import' | 'full';

/**
 * how much to read in each phase. 'import': ALTMOUNT_PREWARM_IMPORT_MB (64: Radarr's ffprobe probes 50 MB) two pieces at a time plus the
 * tail; 'full': ALTMOUNT_PREWARM_MB (768) ALTMOUNT_PREWARM_PAR (6) at a time, no tail (phase 1 read it). While somebody streams, only a
 * 48 MB import read and no full phase (their stream comes first). null = nothing to read.
 */
export function prewarmPlan(phase: PrewarmPhase, streaming: boolean, env: NodeJS.ProcessEnv = process.env): { mb: number; tailMb: number; par: number } | null {
  const num = (v: string | undefined, d: number): number => {
    const n = Number(v);
    return v !== undefined && v.trim() !== '' && Number.isFinite(n) && n >= 0 ? n : d;
  };
  const tailMb = num(env.ALTMOUNT_PREWARM_TAIL_MB, 16);
  if (phase === 'import') return streaming ? { mb: 48, tailMb, par: 1 } : { mb: num(env.ALTMOUNT_PREWARM_IMPORT_MB, 64), tailMb, par: 2 };
  if (streaming) return null;
  const mb = num(env.ALTMOUNT_PREWARM_MB, 768);
  return mb > 0 ? { mb, tailMb: 0, par: num(env.ALTMOUNT_PREWARM_PAR, 6) } : null;
}

const VIDEO_EXT = /\.(mkv|mp4|m4v|ts|m2ts|avi|mov|webm)$/i;

/**
 * read the first `mb` MB and the last `tailMb` MB of the largest video file under `dir` (one level deep), head and tail at once, then
 * close it; errors are ignored. Returns the bytes read.
 *
 * Why so much head: Jellyfin's library ffprobe reads until it has seen a packet of every stream, and a Blu-ray's PGS subtitle tracks can
 * stay silent for minutes, so it reads hundreds of MB sequentially from the start (rclone held 0-821 MB of The Wild Robot and 0-390 MB of
 * Terrifier 3 after the scan; Jellyfin took 16 s and 4 s to list them, 10 Dec 2026). Read ahead of it in `par` parallel 32 MB pieces,
 * nearest the start first, the probe's sequential read lands on bytes rclone already holds. The bytes are the ones the probe reads anyway.
 * The tail matters too: Radarr's and Jellyfin's ffprobe read an MKV's Cues/Tags at the end.
 *
 * `stop`: asked before every 4 MB read; true ends the read at once. The home line is the limit (12 Dec 2026: about 10 MB/s, so a
 * 768 MB head takes over a minute), and a play that starts meanwhile needs every byte of it: Spider-Man: Brand New Day's full head
 * warm started when Radarr imported it at 23:43:19 and was still reading when Play's first segment took 14 s at 23:43:38.
 */
export async function prewarmHead(dir: string, mb: number, tailMb = 0, par = 1, stop?: () => boolean): Promise<number> {
  if (mb <= 0 && tailMb <= 0) return 0;
  let best: { path: string; size: number } | undefined;
  const look = async (d: string, depth: number): Promise<void> => {
    const ents = await readdirTypes(d).catch(() => []);
    for (const e of ents) {
      const p = `${d}/${e.name}`;
      if (e.isDirectory() && depth < 1) await look(p, depth + 1);
      else if (VIDEO_EXT.test(e.name)) {
        const st = await stat(p).catch(() => null);
        if (st && (!best || st.size > best.size)) best = { path: p, size: st.size };
      }
    }
  };
  const st = await stat(dir).catch(() => null);
  if (!st) return 0;
  if (st.isFile()) best = { path: dir, size: st.size };
  else await look(dir, 0);
  if (!best) return 0;
  const fh = await open(best.path, 'r').catch(() => null);
  if (!fh) return 0;
  const size = best.size;
  const span = async (from: number, to: number): Promise<number> => {
    const buf = Buffer.allocUnsafe(4 * 1024 * 1024);
    let pos = from;
    try {
      while (pos < to) {
        if (stop?.()) break;
        const { bytesRead } = await fh.read(buf, 0, Math.min(buf.length, to - pos), pos);
        if (!bytesRead) break;
        pos += bytesRead;
      }
    } catch { /* best effort */ }
    return pos - from;
  };
  try {
    const MB = 1024 * 1024;
    const headEnd = Math.min(size, Math.max(0, mb) * MB);
    const tailStart = Math.max(headEnd, size - Math.max(0, tailMb) * MB);
    // the head in 32 MB pieces, `par` at a time, in order from the start
    const piece = 32 * MB;
    let next = 0;
    let head = 0;
    const worker = async (): Promise<void> => {
      while (next < headEnd) {
        const from = next;
        next = Math.min(headEnd, next + piece);
        const n = await span(from, next);
        head += n;
        if (n < next - from) { next = headEnd; return; } // a short read: the file ends early or the mount gave up, stop reading
      }
    };
    const [, t] = await Promise.all([
      Promise.all(Array.from({ length: Math.max(1, Math.floor(par)) }, () => worker())),
      tailStart < size ? span(tailStart, size) : Promise.resolve(0),
    ]);
    return head + t;
  } finally {
    await fh.close().catch(() => undefined);
  }
}

interface SabSlot { nzo_id?: string; status?: string; storage?: string; path?: string; category?: string; name?: string; completed?: number | string }

export class AltMountWatcher {
  private active = new Map<string, number>();
  private seen = new Map<string, number>();
  private timer?: ReturnType<typeof setTimeout>;
  private running = false;
  private primed = false;
  readonly counters = { polls: 0, kicks: 0, pathTimeouts: 0, errors: 0, rekicks: 0, rekickImported: 0 };
  private following = new Set<string>();
  constructor(readonly cfg: AltMountWatchConfig & { pollMs: number; pathWaitMs: number }, private readonly deps: WatchDeps) {}

  /** a user request is active: poll fast for a while (the entry expires by itself after `forMs`; a shorter ask never cuts a longer one) */
  activate(key: string, forMs = 10 * 60_000): void {
    this.active.set(key, Math.max(this.active.get(key) ?? 0, (this.deps.now ?? Date.now)() + forMs));
    if (!this.timer && !this.running) this.schedule(0);
  }
  release(key: string): void {
    this.active.delete(key);
  }
  get activeCount(): number {
    this.expire();
    return this.active.size;
  }
  stop(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = undefined;
    this.active.clear();
  }
  private expire(): void {
    const t = (this.deps.now ?? Date.now)();
    for (const [k, until] of this.active) if (until < t) this.active.delete(k);
  }
  private schedule(ms: number): void {
    this.timer = setTimeout(() => {
      this.timer = undefined;
      void this.tick().finally(() => {
        if (this.activeCount > 0) this.schedule(this.cfg.pollMs);
        else this.primed = false;
      });
    }, ms);
    this.timer.unref?.();
  }
  private mapPath(p: string): string {
    for (const [from, to] of this.cfg.pathMap) if (p === from || p.startsWith(`${from}/`)) return to + p.slice(from.length);
    return p;
  }
  /** one history read; exported for the tests */
  async tick(): Promise<void> {
    if (this.running) return;
    this.running = true;
    try {
      this.counters.polls++;
      const now = (this.deps.now ?? Date.now)();
      const r = await this.deps.fetchImpl(`${this.cfg.url}/sabnzbd/api?mode=history&output=json&limit=20&apikey=${encodeURIComponent(this.cfg.apiKey)}`, { headers: { 'X-API-Key': this.cfg.apiKey, accept: 'application/json' }, signal: AbortSignal.timeout(this.cfg.timeoutMs) });
      if (!r.ok) throw new Error(`history HTTP ${r.status}`);
      const j = (await r.json()) as { history?: { slots?: SabSlot[] } };
      const slots = j.history?.slots ?? [];
      const first = !this.primed;
      this.primed = true;
      for (const sl of slots) {
        const id = sl.nzo_id;
        if (!id || this.seen.has(id) || !/^(completed|failed)$/i.test(String(sl.status ?? ''))) continue;
        this.seen.set(id, now);
        // what finished before we started looking (or long ago) is not news
        const doneAt = Number(sl.completed) * 1000;
        if (first && (!Number.isFinite(doneAt) || now - doneAt > 120_000)) continue;
        if (Number.isFinite(doneAt) && now - doneAt > 120_000) continue;
        // a copy AltMount gave up on: the arr hears it now, not on its once-a-minute look, so the next copy starts at once
        // (22 Dec, The Odyssey: 21 s between the two)
        if (/^failed$/i.test(String(sl.status))) await this.refresh(sl);
        else await this.kick(sl);
      }
      if (this.seen.size > 500) for (const k of [...this.seen.keys()].slice(0, 250)) this.seen.delete(k);
    } catch (e) {
      this.counters.errors++;
      this.deps.log?.('altmount-watch', { error: (e as Error).message });
    } finally {
      this.running = false;
    }
  }
  private async kick(sl: SabSlot): Promise<void> {
    const t0 = (this.deps.now ?? Date.now)();
    const raw = sl.storage || sl.path || '';
    const exists = this.deps.exists ?? (async (p: string) => stat(p).then(() => true, () => false));
    let visible = !raw;
    if (raw) {
      const p = this.mapPath(raw);
      // the import is done on AltMount's side; the arr can only import what its own mount shows: wait for the path (bounded)
      for (let waited = 0; ; waited += 200) {
        if (await exists(p)) { visible = true; break; }
        if (waited >= this.cfg.pathWaitMs) { this.counters.pathTimeouts++; break; }
        await new Promise((res) => setTimeout(res, 200));
      }
    }
    // warm what the arr's import reads now; the long head for Jellyfin's probe only once the arr has imported (see PrewarmPhase)
    if (raw && visible && this.deps.prewarm) this.prewarmPhased(this.mapPath(raw), sl.nzo_id);
    const { cat, kicked } = await this.refresh(sl);
    this.deps.onKicked?.({ nzoId: sl.nzo_id ?? '', category: cat, kicked, pathMs: (this.deps.now ?? Date.now)() - t0, visible });
    if (sl.nzo_id) for (const k of kicked) void this.follow(k, sl.nzo_id);
  }

  /** the arr of this item's category re-reads its downloads now */
  private async refresh(sl: SabSlot): Promise<{ cat: string; kicked: ('sonarr' | 'radarr')[] }> {
    const cat = String(sl.category ?? '').toLowerCase();
    const arrs = this.deps.arrs();
    const targets: ('sonarr' | 'radarr')[] = /tv|sonarr|series|show/.test(cat) ? ['sonarr'] : /movie|radarr|film/.test(cat) ? ['radarr'] : ['sonarr', 'radarr'];
    const kicked: ('sonarr' | 'radarr')[] = [];
    await Promise.all(targets.map(async (k) => {
      const e = arrs[k];
      if (!e) return;
      try {
        await arrCall(this.deps.fetchImpl, e, 'POST', '/api/v3/command', {}, { name: 'RefreshMonitoredDownloads' }, 8_000);
        kicked.push(k);
        this.counters.kicks++;
      } catch (err) {
        this.counters.errors++;
        this.deps.log?.('altmount-watch kick', { k, error: (err as Error).message });
      }
    }));
    return { cat, kicked };
  }

  private imported = new Map<string, () => void>();
  /** phase 'import' right away; phase 'full' after that AND the arr's import (or fullPrewarmAfterMs, when nothing reports the import) */
  private prewarmPhased(dir: string, nzoId?: string): void {
    const warm = this.deps.prewarm!;
    const first = warm(dir, 'import').catch(() => undefined);
    const key = (nzoId ?? '').toLowerCase();
    const waitMs = this.deps.fullPrewarmAfterMs ?? 20_000;
    const gate = new Promise<void>((res) => {
      let t: ReturnType<typeof setTimeout> | undefined;
      const done = (): void => {
        if (t) clearTimeout(t);
        if (key && this.imported.get(key) === done) this.imported.delete(key);
        res();
      };
      t = setTimeout(done, waitMs);
      (t as { unref?: () => void }).unref?.();
      if (key) this.imported.set(key, done);
    });
    void Promise.all([first, gate]).then(() => warm(dir, 'full')).catch(() => undefined);
  }
  /** the arr has imported this download (or dropped it): the full prewarm may start */
  private markImported(nzoId: string): void {
    this.imported.get(nzoId.toLowerCase())?.();
  }

  /**
   * Watch the arr's queue for this download until it is imported; while it still waits (importPending / importBlocked, i.e.
   * the first try failed), kick again on a short backoff instead of leaving it to the arr's once-a-minute monitor.
   * Measured 9 Dec: Oppenheimer, Inside Out 2 and The Bear each waited ~60 s here after a failed first try.
   */
  private async follow(k: 'sonarr' | 'radarr', nzoId: string): Promise<void> {
    const delays = this.cfg.rekickMs ?? DEFAULT_REKICK_MS;
    const key = `${k}:${nzoId}`;
    if (!delays.length || this.following.has(key)) return;
    this.following.add(key);
    const id = nzoId.toLowerCase();
    const t0 = (this.deps.now ?? Date.now)();
    try {
      for (const ms of delays) {
        await new Promise((res) => setTimeout(res, ms).unref?.());
        const e = this.deps.arrs()[k];
        if (!e) return;
        const q = await arrCall<{ records?: { downloadId?: string; status?: string; trackedDownloadState?: string }[] }>(
          this.deps.fetchImpl, e, 'GET', '/api/v3/queue', { page: 1, pageSize: 200, includeUnknownMovieItems: true, includeUnknownSeriesItems: true }, undefined, 8_000,
        ).catch(() => undefined);
        if (!q) continue;
        const rows = (q.records ?? []).filter((r) => String(r.downloadId ?? '').toLowerCase() === id);
        if (!rows.length) { // imported (or removed): done
          this.counters.rekickImported++;
          this.markImported(nzoId);
          this.deps.onImported?.({ nzoId, arr: k, ms: (this.deps.now ?? Date.now)() - t0 });
          return;
        }
        const waiting = rows.some((r) => /^import(pending|blocked)$/i.test(String(r.trackedDownloadState ?? '')));
        if (!waiting) continue; // still downloading on AltMount's side, or importing right now
        await arrCall(this.deps.fetchImpl, e, 'POST', '/api/v3/command', {}, { name: 'RefreshMonitoredDownloads' }, 8_000)
          .then(() => { this.counters.rekicks++; }, () => { this.counters.errors++; });
      }
    } finally {
      this.following.delete(key);
    }
  }
}

/** ~65 s of follow-up in all: dense first (the folder usually shows up within seconds), then the arr's own minute takes over */
// every second for the first 12 s: the rclone mount lists a new folder only when its directory cache runs out (Wonka, 10 Dec, a 10 s cache: Radarr's
// tries at +0.0/+0.3/+1.9/+3.9/+6.4 s all failed "No such file", +10.5 s worked), so the kick right after that is the one that imports.
// The cache is 1 s on every install since 26 Dec 2026 (--dir-cache-time, tests/unit/home-parity.test.ts); an older one still works, only later
const DEFAULT_REKICK_MS = [1_000, 1_000, 1_000, 1_000, 1_000, 1_000, 1_000, 1_000, 1_000, 1_000, 1_000, 1_000, 2_000, 4_000, 8_000, 12_000, 12_000];

export function altMountWatchConfigFromEnv(env: NodeJS.ProcessEnv = process.env): (AltMountWatchConfig & { pollMs: number; pathWaitMs: number }) | null {
  const c = arrEventsConfigFromEnv(env);
  const url = (env.ALTMOUNT_URL ?? '').trim().replace(/\/+$/, '');
  const apiKey = (env.ALTMOUNT_API_KEY ?? '').trim();
  if (!c.watch || !url || !apiKey) return null;
  return {
    url,
    apiKey,
    pathMap: envPathMap(env.ALTMOUNT_PATH_MAP),
    timeoutMs: Number(env.ALTMOUNT_TIMEOUT_SEC ?? 5) * 1000,
    pollMs: c.watchPollMs,
    pathWaitMs: c.pathWaitMs,
    ...((env.ALTMOUNT_REKICK ?? '').toLowerCase() === 'off' ? { rekickMs: [] } : {}),
  };
}

// ---------- the restart guard ----------
/**
 * Our own jobs must never restart Jellyfin or the mount while somebody is watching (a restart makes Jellyfin drop on-demand
 * items whose symlinks dangle for a moment). `streaming` is catalog.anyStreaming(); `lastReportAt` the newest playback report.
 */
export function restartGuard(o: { streams: number; lastReportAt: number; now?: number; windowMs?: number }): { allowed: boolean; reason?: string } {
  const now = o.now ?? Date.now();
  if (o.streams > 0) return { allowed: false, reason: `${o.streams} active stream(s)` };
  const w = o.windowMs ?? 15 * 60_000;
  if (o.lastReportAt && now - o.lastReportAt < w) return { allowed: false, reason: `playback report ${Math.round((now - o.lastReportAt) / 1000)} s ago` };
  return { allowed: true };
}

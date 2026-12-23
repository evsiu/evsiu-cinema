// Live TV start-up (time to first frame). Pure, dependency-injected pieces used by the live relay in app.ts:
//   - what the player will ask for first (the rendition hls.js starts on, the segment it starts at), so the server can have those
//     bytes in RAM before the player asks for them
//   - the per-channel memory of which stream last delivered (persisted), so a tune-in starts that stream at once
//   - the staggered race over a channel's candidate streams (fail-fast, quality-preferring, abortable)
//   - the prime cache (a channel resolved ahead of the press) and the warm limiter (prewarm never competes with playback)
// Nothing here lowers picture quality: the top-ranked stream keeps its head start, renditions are never filtered below the best.
import { parseMaster, usableVariants } from './streamrank';
import { looksLikePlaylist, playlistSegments } from './livehls';
import { pickTileRung, TILE_MAX_BW } from '../../../shared/live/previewDevice';

// ---------- what the player will ask for first ----------

/**
 * The rendition hls.js starts on. The player runs with abrEwmaDefaultEstimate 20 Mbit/s, so it takes the best level that fits
 * ~19 Mbit/s; it never plays HEVC-only on this path (live prefers H.264). Highest bandwidth wins, H.264 before HEVC.
 */
export function pickStartVariant(master: string, base: string, maxBw = 19_000_000): { url: string; bw: number } | undefined {
  // the relay serves the master without its dominated rungs (streamrank.ts pruneDominated), so the start pick never sees them either
  const vs = usableVariants(master, base);
  if (!vs.length) return undefined;
  // a tile preview (maxBw at or under the tile cap) uses the one rule the client shares: best H.264 up to the cap, a 480p-class rung preferred
  if (maxBw <= TILE_MAX_BW) {
    const i = pickTileRung(vs.map((v) => ({ bw: v.bw, height: v.height, hevc: v.hevc })), maxBw);
    return i >= 0 ? { url: vs[i]!.url, bw: vs[i]!.bw } : undefined;
  }
  const fits = (x: { bw: number }) => x.bw <= maxBw;
  const byBw = (a: { bw: number }, b: { bw: number }) => b.bw - a.bw;
  const best = vs.filter((v) => !v.hevc && fits(v)).sort(byBw)[0] ?? vs.filter(fits).sort(byBw)[0] ?? [...vs].sort((a, b) => a.bw - b.bw)[0];
  return best ? { url: best.url, bw: best.bw } : undefined;
}

/**
 * The segments hls.js loads first on a live media playlist: it starts `syncCount` target durations behind the live edge
 * (liveSyncDurationCount), so that is the segment to have ready; `take` of them from there, never the newest one (origins list it
 * while it is still being written). A window shorter than the sync distance starts at its first segment.
 */
export function startSegmentUrls(media: string, base: string, syncCount: number, take = 2): string[] {
  if (media.includes('#EXT-X-STREAM-INF')) return [];
  const segs = playlistSegments(media, base);
  if (!segs.length) return [];
  const td = Number(/#EXT-X-TARGETDURATION:(\d+(?:\.\d+)?)/.exec(media)?.[1] ?? 0) || Math.max(...segs.map((s) => s.dur), 1);
  const total = segs.reduce((a, s) => a + (s.dur || td), 0);
  const pos = Math.max(0, total - syncCount * td);
  let acc = 0;
  let i = 0;
  for (; i < segs.length; i++) {
    acc += segs[i]!.dur || td;
    if (acc > pos) break;
  }
  const last = segs.length > 3 ? segs.length - 2 : segs.length - 1; // the newest entry may still be written
  const from = Math.min(i, last);
  return segs.slice(from, Math.min(from + take, last + 1)).map((s) => s.url);
}

/** a live TILE preview starts on a rendition that fits a tile: the best H.264 up to ~5 Mbit/s, a 480p-class rung preferred, not the 19 Mbit/s one a full screen starts on */
export const PREVIEW_MAX_BW = TILE_MAX_BW;

// ---------- resolving one candidate: playlist -> start rendition -> start segment ----------

export interface FetchedText { text: string; url: string }
export interface ResolveDeps {
  /** GET a playlist; null on any failure (HTTP error, timeout, abort) */
  fetchText(url: string, ms: number, signal: AbortSignal): Promise<FetchedText | null>;
  /** make the segment's bytes available in the relay's RAM cache; true when the whole body arrived */
  fetchSegment(url: string, ms: number, signal: AbortSignal): Promise<boolean>;
  now(): number;
}
export interface Resolved {
  candidate: string;
  /** the channel's main playlist, as the origin sent it */
  raw: string;
  finalUrl: string;
  /** the rendition playlist the player will ask for first (master playlists only) */
  variant?: { url: string; raw: string; finalUrl: string };
  segUrl?: string;
  /** every step answered, the first segment is in RAM */
  full: boolean;
  ms: { playlist: number; variant: number; segment: number; total: number };
}
export interface ResolveOpts { deep: boolean; /** how many start segments to fetch (default 2: the first gates the picture, the second rides along); an ahead-of-time warm takes 1 */ take?: number; /** the highest bandwidth the start rendition may have (default 19 Mbit/s) */ maxBw?: number; playlistMs: number; variantMs?: number; segmentMs?: number; syncCount?: number; signal: AbortSignal; onPlaylist?: (r: Resolved) => void; /** the start rendition's address as it was last time (LiveHistory.hint): asked for beside the main playlist instead of after it */ hint?: string }

export async function resolveCandidate(candidate: string, deps: ResolveDeps, o: ResolveOpts): Promise<Resolved | null> {
  const t0 = deps.now();
  // A channel nobody opened for a minute costs a new connection per step (VPN tunnel, TLS), one step after the other. Most channels keep
  // their rendition's address, so it is asked for at the same moment, and its start segment as soon as it answers. The main playlist still
  // decides: when it names another rendition, the early answer is dropped and the steps run as before.
  const off = new AbortController();
  const early = o.deep && o.hint && o.hint !== candidate
    ? deps.fetchText(o.hint, o.variantMs ?? 6000, AbortSignal.any([o.signal, off.signal])).then((r) => {
      if (!r || off.signal.aborted || r.text.includes('#EXT-X-STREAM-INF') || !r.text.includes('#EXTINF')) return null;
      const s = startSegmentUrls(r.text, r.url, o.syncCount ?? 5, 1)[0];
      if (s) void deps.fetchSegment(s, o.segmentMs ?? 8000, o.signal).catch(() => false);
      return r;
    }).catch(() => null)
    : undefined;
  const p = await deps.fetchText(candidate, o.playlistMs, o.signal);
  if (!p || !looksLikePlaylist(null, p.text)) { off.abort(); return null; }
  const t1 = deps.now();
  const out: Resolved = { candidate, raw: p.text, finalUrl: p.url, full: !o.deep, ms: { playlist: t1 - t0, variant: 0, segment: 0, total: t1 - t0 } };
  if (!o.deep) return out;
  o.onPlaylist?.(out);
  let mediaText = p.text;
  let mediaUrl = p.url;
  if (p.text.includes('#EXT-X-STREAM-INF')) {
    const v = pickStartVariant(p.text, p.url, o.maxBw);
    if (!v || v.url !== o.hint) off.abort();
    if (!v) return out;
    const vr = (v.url === o.hint ? await early : null) ?? await deps.fetchText(v.url, o.variantMs ?? 6000, o.signal);
    out.ms.variant = deps.now() - t1;
    if (!vr || vr.text.includes('#EXT-X-STREAM-INF') || !vr.text.includes('#EXTINF')) return out;
    out.variant = { url: v.url, raw: vr.text, finalUrl: vr.url };
    mediaText = vr.text;
    mediaUrl = vr.url;
  } else { off.abort(); if (!p.text.includes('#EXTINF')) return out; }
  const segs = startSegmentUrls(mediaText, mediaUrl, o.syncCount ?? 5, o.take ?? 2);
  const t2 = deps.now();
  if (!segs.length) return out;
  out.segUrl = segs[0];
  // the first segment gates the picture; the second just rides along (fire and forget)
  const ok = await deps.fetchSegment(segs[0]!, o.segmentMs ?? 8000, o.signal);
  if (segs[1]) void deps.fetchSegment(segs[1], o.segmentMs ?? 8000, o.signal).catch(() => false);
  out.ms.segment = deps.now() - t2;
  out.ms.total = deps.now() - t0;
  out.full = ok;
  return out;
}

// ---------- the race ----------

export interface PlanItem { url: string; /** position in the channel's quality order (0 = best) */ rank: number; delayMs: number; timeoutMs: number }
export interface PlanOpts {
  /** the stream that delivered last time (still among the candidates) */
  winner?: string;
  /** how long it took to first segment then */
  winnerMs?: number;
  failedRecently?: (url: string) => boolean;
  /** a stream to play only when no other one does (iptvorg.ts isCardFeed): it never leads, whatever won last time */
  lastResort?: (url: string) => boolean;
  /** first stream's head start when nothing is known about the channel */
  defaultBudgetMs?: number;
  staggerMs?: number;
  /** playlist step timeouts: [not the last, the last, a lone candidate] */
  timeouts?: [number, number, number];
}

/** how long the stream we expect to deliver is left alone before the next candidate joins: it scales with what that stream took last time */
export function headStartMs(winnerMs: number | undefined, def = 2500): number {
  if (!winnerMs || winnerMs <= 0) return def;
  return Math.min(6500, Math.max(2500, Math.round(winnerMs * 1.25 + 500)));
}

/**
 * Who starts when. `order` is the quality order (best first). The remembered winner starts at once; if it is not the best stream,
 * the best starts at once too (a stream that did not fail recently keeps its chance, and the race prefers it, see raceCandidates).
 * Everyone else joins after the head start, one every `staggerMs`. Streams that failed recently go last. A last-resort stream starts when
 * the others have all failed, or after LAST_RESORT_MS when they are still silent, and ranks below them.
 */
const LAST_RESORT_MS = 5000;
export function planRace(order: string[], o: PlanOpts = {}): PlanItem[] {
  const all = order.filter((u, i, a) => a.indexOf(u) === i);
  const clean = all.filter((u) => !o.lastResort?.(u));
  // (with nothing but last-resort streams, they are the channel)
  const spare = clean.length ? all.filter((u) => !clean.includes(u)) : [];
  const uniq = clean.length ? clean : all;
  if (!uniq.length) return [];
  const failed = (u: string) => !!o.failedRecently?.(u);
  const rank = new Map([...uniq, ...spare].map((u, i) => [u, i]));
  const good = uniq.filter((u) => !failed(u));
  const bad = uniq.filter(failed);
  const w = o.winner && uniq.includes(o.winner) && !failed(o.winner) ? o.winner : undefined;
  const first: string[] = [];
  if (w) first.push(w);
  const top = good[0];
  if (top && !first.includes(top)) first.push(top);
  const rest = [...good, ...bad].filter((u) => !first.includes(u));
  const budget = w ? headStartMs(o.winnerMs, o.defaultBudgetMs) : headStartMs(undefined, o.defaultBudgetMs);
  const stagger = o.staggerMs ?? 2000;
  const [mid, lastT, lone] = o.timeouts ?? [6000, 10_000, 15_000];
  const seq = [...first, ...rest, ...spare];
  return seq.map((url, k) => ({
    url,
    rank: rank.get(url)!,
    delayMs: k < first.length ? 0 : Math.max(spare.includes(url) ? LAST_RESORT_MS : 0, budget + (k - first.length) * stagger),
    timeoutMs: seq.length === 1 ? lone : k === seq.length - 1 ? lastT : mid,
  }));
}

export interface RunResult<T> { value: T; /** a complete answer; false = a usable fallback (playlist answered, first segment did not yet) */ full: boolean; ms: number }
export interface RaceWin<T> { url: string; value: T; full: boolean; ms: number; rank: number }
export interface RaceOpts<T> {
  /** a better-ranked stream that is already running gets this long to finish after a worse one did */
  graceMs?: number;
  /** … and this long when its playlist has already answered (it is alive, only its first segment is on the way) */
  graceAnsweredMs?: number;
  /** a better-ranked stream that has said nothing at all for this long is not waited for */
  silentGiveUpMs?: number;
  /** after this the best answer so far (full, else fallback) is returned */
  deadlineMs?: number;
  onFail?: (url: string) => void;
  /** the candidate has a usable fallback answer already (its first segment is still on the way) */
  onPartial?: (url: string, value: T) => void;
  /** the race ended while this candidate was still running: how long it had run and whether its playlist had answered (a long silence = a hung stream) */
  onAbandon?: (url: string, runningMs: number, answered: boolean) => void;
}

/**
 * Staggered race: each plan item starts after its delay, OR at once when nothing is running any more (a dead stream that fails in
 * 80 ms costs 80 ms, not the stagger). The first full answer wins, except that a better-ranked stream already running is given
 * `graceMs` more to finish (best picture first). Losers are aborted. When the deadline passes, or everything has finished, the best
 * fallback answer is returned; undefined when nothing answered at all.
 */
export function raceCandidates<T>(
  plan: PlanItem[],
  run: (p: PlanItem, signal: AbortSignal, partial: (v: T) => void) => Promise<RunResult<T> | null | undefined>,
  o: RaceOpts<T> = {},
): Promise<RaceWin<T> | undefined> {
  return new Promise((resolve) => {
    const n = plan.length;
    if (!n) return resolve(undefined);
    const graceMs = o.graceMs ?? 1000;
    const graceAnsweredMs = o.graceAnsweredMs ?? 2000;
    const silentGiveUpMs = o.silentGiveUpMs ?? 1500;
    const state: ('wait' | 'run' | 'done')[] = plan.map(() => 'wait');
    const ctl: (AbortController | undefined)[] = plan.map(() => undefined);
    const startedAt: number[] = plan.map(() => 0);
    const answered: boolean[] = plan.map(() => false);
    const timers: ReturnType<typeof setTimeout>[] = [];
    let finished = false;
    let graceTimer: ReturnType<typeof setTimeout> | undefined;
    let full: RaceWin<T> | undefined;
    let fallback: RaceWin<T> | undefined;
    const better = (a: RaceWin<T>, b?: RaceWin<T>) => !b || a.rank < b.rank;
    const done = (w: RaceWin<T> | undefined) => {
      if (finished) return;
      finished = true;
      timers.forEach(clearTimeout);
      if (graceTimer) clearTimeout(graceTimer);
      ctl.forEach((c, i) => {
        if (state[i] !== 'run') return;
        o.onAbandon?.(plan[i]!.url, Date.now() - startedAt[i]!, answered[i]!);
        c?.abort();
      });
      resolve(w);
    };
    const running = () => state.some((s) => s === 'run');
    /** a better-ranked stream still running that is worth waiting for: it has answered, or is still young enough to be about to */
    const betterRunning = (rank: number) => plan.some((p, i) => state[i] === 'run' && p.rank < rank && (answered[i] || Date.now() - startedAt[i]! < silentGiveUpMs));
    const settleCheck = () => {
      if (finished) return;
      if (full && !betterRunning(full.rank)) return done(full);
      if (full && !graceTimer) {
        const alive = plan.some((p, i) => state[i] === 'run' && p.rank < full!.rank && answered[i]);
        graceTimer = setTimeout(() => done(full), alive ? graceAnsweredMs : graceMs);
      }
      if (!running() && !state.includes('wait')) return done(full ?? fallback);
    };
    const start = (i: number) => {
      if (finished || state[i] !== 'wait') return;
      state[i] = 'run';
      const p = plan[i]!;
      const c = new AbortController();
      ctl[i] = c;
      const t0 = Date.now();
      startedAt[i] = t0;
      let r: Promise<RunResult<T> | null | undefined>;
      try {
        r = run(p, c.signal, (v) => {
          if (finished) return;
          answered[i] = true;
          const w: RaceWin<T> = { url: p.url, value: v, full: false, ms: Date.now() - t0, rank: p.rank };
          if (better(w, fallback)) fallback = w;
          o.onPartial?.(p.url, v);
        });
      } catch {
        r = Promise.resolve(null);
      }
      void r.catch(() => null).then((res) => {
        if (finished) return;
        state[i] = 'done';
        if (res) {
          const w: RaceWin<T> = { url: p.url, value: res.value, full: res.full, ms: res.ms, rank: p.rank };
          if (res.full) { if (better(w, full)) full = w; } else if (better(w, fallback)) fallback = w;
        } else o.onFail?.(p.url);
        // nothing running and someone still waiting: start the next one now
        if (!running() && !(full ?? undefined)) {
          const next = state.indexOf('wait');
          if (next >= 0) start(next);
        }
        settleCheck();
      });
    };
    plan.forEach((p, i) => {
      if (p.delayMs <= 0) start(i);
      else timers.push(setTimeout(() => start(i), p.delayMs));
    });
    if (o.deadlineMs) timers.push(setTimeout(() => done(full ?? fallback), o.deadlineMs));
  });
}

// ---------- per-channel memory ----------

/** a first segment (of the best rendition) slower than this makes the player start on the lowest rendition and step up */
export const SLOW_START_MS = 2500;

export interface HistoryIo { read(): string | undefined; write(s: string): void }
interface Won { url: string; ms: number; at: number; /** time to the first segment of the start rendition */ seg?: number }

interface Hint { url: string; at: number; /** false: the address was another one the time before (a session token in it), so guessing it is a wasted request */ same: boolean }
/** how long a stream's rendition address is worth guessing */
const HINT_TTL_MS = 14 * 24 * 3600_000;

/** which stream last delivered for each channel (persisted), and which streams failed lately */
export class LiveHistory {
  private wins = new Map<string, Won>();
  private hints = new Map<string, Hint>();
  private fails = new Map<string, number>();
  private dirty = false;
  constructor(private io?: HistoryIo, private now: () => number = Date.now, private ttlMs = 12 * 3600_000, private failMs = 10 * 60_000) {
    try {
      const j = JSON.parse(io?.read() ?? 'null') as { wins?: [string, Won][]; fails?: [string, number][]; hints?: [string, Hint][] } | null;
      for (const [k, v] of j?.wins ?? []) if (v && typeof v.url === 'string') this.wins.set(k, v);
      for (const [k, v] of j?.fails ?? []) if (typeof v === 'number') this.fails.set(k, v);
      for (const [k, v] of j?.hints ?? []) if (v && typeof v.url === 'string') this.hints.set(k, v);
    } catch { /* first run / unreadable: start empty */ }
  }
  private key = (name: string) => name.trim().toLowerCase();
  winner(name: string): Won | undefined {
    const w = this.wins.get(this.key(name));
    return w && this.now() - w.at < this.ttlMs ? w : undefined;
  }
  noteWin(name: string, url: string, ms: number, segMs?: number): void {
    const k = this.key(name);
    if (!k) return;
    this.wins.delete(k);
    this.wins.set(k, { url, ms: Math.round(ms), at: this.now(), ...(segMs !== undefined ? { seg: Math.round(segMs) } : {}) });
    if (this.wins.size > 4000) this.wins.delete(this.wins.keys().next().value as string);
    this.fails.delete(url);
    this.dirty = true;
  }
  /** the address of the rendition this stream started on last time (per bandwidth cap: a tile starts on another one), when it is one that stays */
  hint(candidate: string, maxBw?: number): string | undefined {
    const h = this.hints.get(`${maxBw ?? ''}|${candidate}`);
    return h?.same && this.now() - h.at < HINT_TTL_MS ? h.url : undefined;
  }
  noteVariant(candidate: string, url: string, maxBw?: number): void {
    const k = `${maxBw ?? ''}|${candidate}`;
    const prev = this.hints.get(k);
    this.hints.delete(k);
    this.hints.set(k, { url, at: this.now(), same: !prev || prev.url === url });
    if (this.hints.size > 4000) this.hints.delete(this.hints.keys().next().value as string);
    this.dirty = true;
  }
  /** the best rendition's first segment was slow to arrive last time: start the player low and let it step up, instead of on a segment that takes seconds */
  startSafe(name: string, slowMs = SLOW_START_MS): boolean {
    const w = this.winner(name);
    return !!w && w.seg !== undefined && w.seg > slowMs;
  }
  noteFail(url: string): void {
    this.fails.delete(url);
    this.fails.set(url, this.now() + this.failMs);
    if (this.fails.size > 4000) this.fails.delete(this.fails.keys().next().value as string);
    this.dirty = true;
  }
  failedRecently = (url: string): boolean => (this.fails.get(url) ?? 0) > this.now();
  /** write to disk when something changed (the caller debounces) */
  flush(): void {
    if (!this.dirty || !this.io) return;
    this.dirty = false;
    const t = this.now();
    try {
      this.io.write(JSON.stringify({ wins: [...this.wins].filter(([, v]) => t - v.at < this.ttlMs), fails: [...this.fails].filter(([, v]) => v > t), hints: [...this.hints].filter(([, v]) => t - v.at < HINT_TTL_MS) }));
    } catch { /* best effort */ }
  }
}

// ---------- primed channels ----------

/** channels resolved ahead of the press (prewarm): the main playlist + start rendition playlist, short-lived, consumed once */
export class PrimeCache {
  private mains = new Map<string, { r: Resolved; at: number; ttl: number }>();
  private variants = new Map<string, { raw: string; finalUrl: string; at: number; ttl: number }>();
  constructor(private now: () => number = Date.now, private ttlMs = 10_000) {}
  /**
   * `ttlMs` lets one entry live longer than the cache default (a neighbour channel warmed while another one plays). Whatever the ttl, an
   * entry is never used past ~40 % of the time its playlist covers: its start segment has to still be in the origin's window, and the
   * player is handed that playlist.
   */
  put(r: Resolved, ttlMs?: number): void {
    if (!r.full) return;
    const ttl = this.ttlFor(r, ttlMs);
    this.mains.delete(r.candidate);
    this.mains.set(r.candidate, { r, at: this.now(), ttl });
    if (this.mains.size > 24) this.mains.delete(this.mains.keys().next().value as string);
    this.putVariant(r, ttl);
  }
  private ttlFor(r: Resolved, ttlMs = this.ttlMs): number {
    const media = r.variant?.raw ?? r.raw;
    let sec = 0;
    for (const m of media.matchAll(/#EXTINF:(\d+(?:\.\d+)?)/g)) sec += Number(m[1]);
    return sec > 0 ? Math.min(ttlMs, Math.max(6_000, Math.round(sec * 400))) : ttlMs;
  }
  putVariant(r: Resolved, ttl = this.ttlMs): void {
    if (!r.variant) return;
    const key = new URL(r.variant.url).toString();
    this.variants.delete(key);
    this.variants.set(key, { raw: r.variant.raw, finalUrl: r.variant.finalUrl, at: this.now(), ttl });
    if (this.variants.size > 48) this.variants.delete(this.variants.keys().next().value as string);
  }
  /** a fresh primed answer for this candidate (removed: a second tune-in resolves again) */
  takeMain(candidate: string): Resolved | undefined {
    const e = this.mains.get(candidate);
    this.mains.delete(candidate);
    return e && this.now() - e.at < e.ttl ? e.r : undefined;
  }
  hasMain(candidate: string): boolean {
    const e = this.mains.get(candidate);
    return !!e && this.now() - e.at < e.ttl;
  }
  /** the start rendition's playlist, once, if the relay already fetched it */
  takeVariant(url: string): { raw: string; finalUrl: string } | undefined {
    const e = this.variants.get(url);
    this.variants.delete(url);
    return e && this.now() - e.at < e.ttl * 1.5 ? e : undefined;
  }
}

// ---------- prewarm limits ----------

/** a hard cap on speculative work: one at a time, a minimum gap, a per-minute budget, one channel once per cooldown */
export class WarmLimiter {
  private stamps: number[] = [];
  private byName = new Map<string, number>();
  private active = 0;
  private lastAt = -Infinity;
  constructor(private o: { minGapMs: number; perMinute: number; maxConcurrent: number; cooldownMs: number }, private now: () => number = Date.now) {}
  /** 'ok' (a slot is taken: call release when finished) or why not */
  tryAcquire(name: string): 'ok' | 'busy' | 'gap' | 'budget' | 'cooldown' {
    const t = this.now();
    const k = name.trim().toLowerCase();
    const prev = this.byName.get(k);
    if (prev !== undefined && prev + this.o.cooldownMs > t) return 'cooldown';
    if (this.active >= this.o.maxConcurrent) return 'busy';
    if (t - this.lastAt < this.o.minGapMs) return 'gap';
    this.stamps = this.stamps.filter((s) => t - s < 60_000);
    if (this.stamps.length >= this.o.perMinute) return 'budget';
    this.active++;
    this.lastAt = t;
    this.stamps.push(t);
    this.byName.delete(k);
    this.byName.set(k, t);
    if (this.byName.size > 500) this.byName.delete(this.byName.keys().next().value as string);
    return 'ok';
  }
  release(): void { this.active = Math.max(0, this.active - 1); }
}

/**
 * A tile preview's master playlist cut down to the one tile rendition (the rung pickStartVariant picks): a player that cannot cap its
 * own level from script (Safari's native HLS on iPhone / iPad / Mac, Tizen, webOS) would otherwise start on, or adapt up to, the 1080p
 * rung and decode it inside a 300-px tile. Rendition groups (#EXT-X-MEDIA) stay, I-frame playlists go. Anything that is not a master
 * with at least two rungs comes back untouched.
 */
export function trimMasterToTile(master: string, base: string, maxBw = TILE_MAX_BW): string {
  if (!master.includes('#EXT-X-STREAM-INF')) return master;
  const vs = parseMaster(master, base);
  if (vs.length < 2) return master;
  const i = pickTileRung(vs.map((v) => ({ bw: v.bw, height: v.height, hevc: v.hevc })), maxBw);
  if (i < 0) return master;
  const lines = master.split(/\r?\n/);
  const out: string[] = [];
  // the nth STREAM-INF (parseMaster order) is the one kept: count them the same way
  let n = -1;
  for (let k = 0; k < lines.length; k++) {
    const l = lines[k]!;
    if (l.startsWith('#EXT-X-I-FRAME-STREAM-INF')) continue;
    if (l.startsWith('#EXT-X-STREAM-INF')) {
      const uriIdx = lines.findIndex((x, j) => j > k && x && !x.startsWith('#'));
      if (uriIdx < 0) continue;
      n++;
      if (n === i) out.push(l, lines[uriIdx]!);
      k = uriIdx;
      continue;
    }
    out.push(l);
  }
  return out.join('\n');
}

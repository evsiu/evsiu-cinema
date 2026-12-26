// Retry-before-blocklist. AltMount v0.3.2 marks a release broken on ANY STAT error or timeout during import ("fast-fail segment
// check failed: no regular files were successfully processed"). The arr then blocklists it for good, even when every article is
// still on the provider (Avatar S1E11: 0 of 40 sampled articles missing; the same release re-grabbed 28 minutes later imported
// fine). Blocklist poisoning is the main reason titles show as "unavailable".
//
// Every BLOCKLIST_RETRY_EVERY_MIN (and when a title is found with no release, nudge()) this lists each arr's blocklist and gives a
// release whose failure message looks TRANSIENT (fast-fail / validation / timeout) exactly one more chance:
//   · only after BLOCKLIST_RETRY_COOLDOWN_MIN since the failure (the NNTP pool settles),
//   · only for an episode / movie that is still wanted (monitored, no file),
//   · at most BLOCKLIST_RETRY_MAX times per release (key = indexer + release title; kept in the state DB). The second failure
//     stays blocklisted for good,
//   · at most BLOCKLIST_RETRY_PER_SWEEP un-blocklists per sweep, only failures younger than BLOCKLIST_RETRY_MAX_AGE_H,
//   · never "Manually marked as failed" (the healer's own verdict on a confirmed hard error) and never a message that names
//     missing articles — those are real.
// With an ArticleProber configured the release's NZB articles are sampled first: a release the provider has truly lost stays
// blocklisted (and is never asked again). No prober ships yet (interface only): without one the retry costs one grab.
// Then the existing re-search path runs (Researcher.movie / .episodes; the arr's own search command as the fallback).
// BLOCKLIST_RETRY=dry only audits what it would do; off ignores everything.
//
// WITH a prober (nntp-prober.ts; NNTP_HOST set) the policy is stronger — see docs/blocklist-policy.md: a release stays blocklisted ONLY
// when the provider itself proves it bad. EVERY entry whose cause is not an explicit hard fact is verified against its NZB articles:
//   alive   → un-blocklisted at once (no cooldown, no age limit) and searched again           (audit blocklist.verified-alive)
//   dead    → kept, marked verified-dead for BLOCKLIST_DEAD_TTL_DAYS (7) and not probed again (audit blocklist.verified-dead)
//   unknown → untouched, retried later with back-off; a probe error never decides anything
// Hard facts that are never overridden: the healer's own manual failures for corruption / malware / degraded files, and arr messages about
// passwords, viruses, executables, samples. A manual failure our healer made for a TIMEOUT is re-verifiable (heal notes, see HealNoteStore).
import { arrCall } from '../arr/arrhttp';
import { releasedMovieIds } from '../arr/home-release';
import { envMode, envNumber } from '../envparse';
import type { ArrEndpoint } from '../arr/arrstatus';
import { sharedIndexerBudget, type SharedIndexerBudget } from './indexer-budget';
import type { AuditSink } from '../state';
import { IMPORT_REPAIR_GEN } from '../usenet/rar-set';

export interface BlocklistArr {
  name: string;
  kind: 'radarr' | 'sonarr';
  e: ArrEndpoint;
}

export interface BlocklistRetryConfig {
  mode: 'off' | 'dry' | 'on';
  everyMin: number;
  cooldownMs: number;
  maxRetries: number;
  perSweep: number;
  maxAgeMs: number;
  pageSize: number;
  maxPages: number;
  /** a message matching this is a transient failure worth another try */
  transient: RegExp;
  /** a message matching this is never retried (checked first) */
  hard: RegExp;
  /** prober path: entries verified per sweep (each costs an NZB download + a STAT pass) */
  verifyPerSweep: number;
  /** prober path: a verified-dead release is not probed again for this long */
  deadTtlMs: number;
  /** prober path: first back-off after an inconclusive probe (doubles, capped at 6 h) */
  unknownBackoffMs: number;
  /** prober path: a release verified alive and un-blocklisted this often within 24 h and failing again is left for a human */
  maxAlive: number;
  /** prober path: also verify "Manually marked as failed" rows that carry no healer note (a human may have made them) */
  verifyUnnotedManual: boolean;
}

export const TRANSIENT_DEFAULT = /fast[- ]?fail|segment check|no regular files|validat|time(?:d)?[ -]?out|inconclusive|temporar|connection|nntp pool|eof|reset by peer/i;
export const HARD_DEFAULT = /manually marked as failed|missing (?:articles|segments)|article(?:s)? (?:not found|missing)|\b430\b|dmca|password|encrypted|passworded|virus|malware|executable|not a valid video|sample|unsupported extension|archive file/i;

export function blocklistRetryConfigFromEnv(env: NodeJS.ProcessEnv = process.env): BlocklistRetryConfig {
  const rx = (v: string | undefined, d: RegExp): RegExp => {
    if (!v) return d;
    try {
      return new RegExp(v, 'i');
    } catch {
      return d;
    }
  };
  return {
    mode: envMode(env.BLOCKLIST_RETRY, 'on'),
    everyMin: envNumber(env.BLOCKLIST_RETRY_EVERY_MIN, 10),
    cooldownMs: envNumber(env.BLOCKLIST_RETRY_COOLDOWN_MIN, 5) * 60_000,
    maxRetries: envNumber(env.BLOCKLIST_RETRY_MAX, 1),
    perSweep: envNumber(env.BLOCKLIST_RETRY_PER_SWEEP, 5),
    maxAgeMs: envNumber(env.BLOCKLIST_RETRY_MAX_AGE_H, 48) * 3_600_000,
    pageSize: 100,
    maxPages: envNumber(env.BLOCKLIST_RETRY_PAGES, 5),
    transient: rx(env.BLOCKLIST_RETRY_MATCH, TRANSIENT_DEFAULT),
    hard: rx(env.BLOCKLIST_RETRY_NEVER_MATCH, HARD_DEFAULT),
    verifyPerSweep: envNumber(env.BLOCKLIST_VERIFY_PER_SWEEP, 6),
    deadTtlMs: envNumber(env.BLOCKLIST_DEAD_TTL_DAYS, 7) * 86_400_000,
    unknownBackoffMs: envNumber(env.BLOCKLIST_UNKNOWN_BACKOFF_MIN, 30) * 60_000,
    maxAlive: envNumber(env.BLOCKLIST_MAX_ALIVE_UNBLOCKS, 3),
    verifyUnnotedManual: ['1', 'on', 'true'].includes((env.BLOCKLIST_VERIFY_MANUAL ?? '').toLowerCase()),
  };
}

/** one row of /api/v3/blocklist */
export interface BlocklistEntry {
  id: number;
  sourceTitle?: string;
  indexer?: string;
  message?: string;
  date?: string;
  movieId?: number;
  seriesId?: number;
  episodeIds?: number[];
  protocol?: string;
}

export interface RetryRecord {
  /** un-blocklists already done for this release */
  n: number;
  /** when the last one happened */
  at: number;
  /** true: the release is known gone / failed again; never retry */
  final?: boolean;
  reason?: string;
  /** prober path */
  verdict?: 'alive' | 'dead' | 'unknown';
  /** do not look at this release again before this time (dead TTL / unknown back-off / dry report) */
  until?: number;
  unknownN?: number;
  aliveN?: number;
  aliveAt?: number;
  /** lifetime count of "verified alive → un-blocklisted" for this release (the 24 h window above forgets; this does not) */
  aliveTotal?: number;
  /** verified alive by the provider, yet it failed AltMount's import again after being un-blocklisted twice: stays blocklisted for good, never probed again */
  unimportable?: boolean;
  /** IMPORT_REPAIR_GEN when it was judged unimportable: an older verdict gets one more chance (rar-set.ts) */
  gen?: number;
}

/** what OUR healer recorded when it marked a release failed (kv, keyed by release title) */
export interface HealNote {
  reason: string;
  /** `timeout`: the file was only slow / unverifiable — re-verifiable. `corrupt`: a hard fact (unreadable, degraded, malware, decode error) */
  kind: 'timeout' | 'corrupt';
  at: number;
}
export interface HealNoteStore {
  get(title: string): HealNote | undefined;
  put(title: string, note: HealNote): void;
}
export const noteKey = (title: string): string => title.trim().toLowerCase().slice(0, 300);
/**
 * A reason that says the MOUNT or the provider failed (errno-style, a missing symlink target, a stale FUSE mount) is no evidence about
 * the release: re-verifiable like a timeout, never a permanent hard-fact entry the prober would skip.
 */
export const MOUNT_FAULT_RX = /ENOTCONN|EIO\b|ENOENT|ETIMEDOUT|ECONNRESET|ECONNREFUSED|ESTALE|EHOSTDOWN|EHOSTUNREACH|ENOTDIR|EACCES|target missing|transport endpoint|\bstale\b|input\/output error|no such file|not connected|\bmount\b/i;
export const classifyHealReason = (reason: string): HealNote['kind'] => (/stuck[- ]import|time(?:d)?[ -]?out|\(x\d+\)|too slow/i.test(reason) || MOUNT_FAULT_RX.test(reason) ? 'timeout' : 'corrupt');
export class MemoryHealNotes implements HealNoteStore {
  readonly m = new Map<string, HealNote>();
  get(t: string): HealNote | undefined {
    return this.m.get(noteKey(t));
  }
  put(t: string, n: HealNote): void {
    this.m.set(noteKey(t), n);
  }
}
export function kvHealNotes(kv: { all(): { key: string; value: string }[]; put(key: string, value: string, at: number): void }): HealNoteStore {
  const m = new Map<string, HealNote>();
  for (const r of kv.all()) {
    try {
      m.set(r.key, JSON.parse(r.value) as HealNote);
    } catch {
      /* skip a damaged row */
    }
  }
  return {
    get: (t) => m.get(noteKey(t)),
    put: (t, n) => {
      m.set(noteKey(t), n);
      try {
        kv.put(noteKey(t), JSON.stringify(n), n.at);
      } catch {
        /* best effort */
      }
    },
  };
}

/** provider facts (the arr says articles are gone): a probe can confirm or refute them, so they are verified, not trusted */
export const FACT_RX = /missing (?:articles|segments)|article(?:s)? (?:not found|missing)|\b430\b|dmca/i;

export type EntryClass = { verify: boolean; why: string };
/** is this blocklist row's cause a hard fact (stays) or something the articles can settle (verify)? */
export function classifyEntry(e: Pick<BlocklistEntry, 'message' | 'sourceTitle'>, cfg: Pick<BlocklistRetryConfig, 'hard' | 'verifyUnnotedManual'>, notes?: HealNoteStore, includeManual = false): EntryClass {
  const msg = (e.message ?? '').trim();
  // the stuck-import watchdog (stuck-import.ts) removed it from the queue after ~4 min without progress: slow analysis, not a fact about the release
  if (/stuck[- ]import/i.test(msg)) return { verify: true, why: 'stuck-import (soft, re-verifiable)' };
  if (/manually marked as failed/i.test(msg)) {
    const n = e.sourceTitle ? notes?.get(e.sourceTitle) : undefined;
    if (n) return n.kind === 'timeout' ? { verify: true, why: `healer timeout heal (${n.reason})` } : { verify: false, why: `healer: ${n.reason}` };
    return includeManual || cfg.verifyUnnotedManual ? { verify: true, why: 'manual failure without healer note' } : { verify: false, why: 'manual failure (no healer note)' };
  }
  if (cfg.hard.test(msg)) return FACT_RX.test(msg) ? { verify: true, why: 'arr reports missing articles' } : { verify: false, why: `hard message: ${msg.slice(0, 80)}` };
  return { verify: true, why: msg ? 'transient or unrecognised message' : 'no message' };
}

/** durable per-release memory (state DB kv_cache in production, a Map in tests) */
export interface RetryStore {
  get(key: string): RetryRecord | undefined;
  put(key: string, rec: RetryRecord): void;
}

export class MemoryRetryStore implements RetryStore {
  readonly m = new Map<string, RetryRecord>();
  get(key: string): RetryRecord | undefined {
    return this.m.get(key);
  }
  put(key: string, rec: RetryRecord): void {
    this.m.set(key, rec);
  }
}

/** kv_cache-backed store: loaded once, written through */
export function kvRetryStore(kv: { all(): { key: string; value: string }[]; put(key: string, value: string, at: number): void }): RetryStore {
  const m = new Map<string, RetryRecord>();
  for (const r of kv.all()) {
    try {
      m.set(r.key, JSON.parse(r.value) as RetryRecord);
    } catch {
      /* skip a damaged row */
    }
  }
  return {
    get: (k) => m.get(k),
    put: (k, v) => {
      m.set(k, v);
      try {
        kv.put(k, JSON.stringify(v), v.at);
      } catch {
        /* best effort: the in-memory copy still holds until restart */
      }
    },
  };
}

/** what a prober found out about one release (NntpArticleProber, nntp-prober.ts) */
export interface ProbeResult {
  verdict: 'alive' | 'dead' | 'unknown';
  reason: string;
  /** main-file segments in the NZB / how many the provider said are missing (or proved corrupt) / probe errors */
  segments: number;
  missing: number;
  errors: number;
  par2: number;
  longestRun: number;
  bodyChecked: number;
  bodyBad: number;
  strategy?: string;
}

/**
 * Verifies a blocklisted release against the provider. `dead` only on the provider's own 430s / corrupt bodies, `alive` only when every
 * article answered, `unknown` for anything inconclusive (null = could not even start). Implementation: NntpArticleProber.
 */
export interface ArticleProber {
  probe(entry: BlocklistEntry, arr: BlocklistArr): Promise<ProbeResult | null>;
}

export type RetryOutcome = 'retried' | 'dry' | 'dead' | 'alive' | 'alive-loop' | 'alive-unimportable' | 'unknown' | 'not-wanted' | 'search-failed' | 'error';

export interface RetryResult {
  app: string;
  entryId: number;
  release: string;
  outcome: RetryOutcome;
  detail?: string;
}

export interface BlocklistSweep {
  at: number;
  listed: number;
  candidates: number;
  retried: number;
  results: RetryResult[];
  skipped?: string;
}

export interface BlocklistAuditDeps {
  /** true while a person waits on a Preparing screen (prepare-gate.ts): AltMount imports serially, so this job yields and runs on its next tick */
  busy?: () => boolean;
  /** why this blocklisted release must stay blocklisted for now (its release group is known dead: release-prefilter.ts); undefined = no objection */
  holdRetry?: (a: BlocklistArr, e: BlocklistEntry) => string | undefined;
  instances: BlocklistArr[];
  store: RetryStore;
  fetchImpl?: typeof fetch;
  prober?: ArticleProber;
  /** what our healer recorded for the manual failures it made (without it every manual failure counts as a human decision) */
  notes?: HealNoteStore;
  /** the existing re-search path (Researcher); its outcome string is recorded. Missing / throwing → the arr's own search command. */
  research?: {
    movie(tmdbId: number): Promise<string>;
    episodes(seriesId: number, episodeIds: number[]): Promise<string>;
  };
  /** the shared indexer budget (default: the process-wide one); the audit's own direct search fallback is paid from it */
  budget?: SharedIndexerBudget;
  audit?: AuditSink;
  log?: (msg: string, detail?: Record<string, unknown>) => void;
  now?: () => number;
}

export const releaseKey = (e: Pick<BlocklistEntry, 'indexer' | 'sourceTitle'>): string => `${(e.indexer ?? '').trim().toLowerCase()}|${(e.sourceTitle ?? '').trim().toLowerCase()}`.slice(0, 300);

export class BlocklistAuditor {
  private timer: ReturnType<typeof setTimeout> | null = null;
  private running = false;
  private lastNudge = 0;
  last: BlocklistSweep | null = null;
  /** lifetime counters (this process) */
  counters = { sweeps: 0, retried: 0, dead: 0, alive: 0, unknown: 0, notWanted: 0, errors: 0, unimportable: 0, held: 0, yielded: 0 };
  private now: () => number;
  private fetchImpl: typeof fetch;

  constructor(readonly cfg: BlocklistRetryConfig, private d: BlocklistAuditDeps) {
    this.now = d.now ?? Date.now;
    this.fetchImpl = d.fetchImpl ?? fetch;
  }

  get enabled(): boolean {
    return this.cfg.mode !== 'off' && this.d.instances.length > 0 && this.cfg.maxRetries > 0;
  }

  start(): void {
    if (!this.enabled) return;
    const tick = () => {
      void this.sweep().catch((e) => this.d.log?.('blocklist audit failed', { error: String(e) }));
      this.timer = setTimeout(tick, this.cfg.everyMin * 60_000);
      this.timer.unref?.();
    };
    this.timer = setTimeout(tick, 90_000);
    this.timer.unref?.();
  }

  stop(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }

  /** a title page found a title in the no-release state: look now (at most once a minute) */
  nudge(): void {
    if (!this.enabled || this.running || this.now() - this.lastNudge < 60_000) return;
    this.lastNudge = this.now();
    void this.sweep().catch((e) => this.d.log?.('blocklist nudge failed', { error: String(e) }));
  }

  /** does this blocklist row deserve one more try (message-wise)? */
  transientMessage(msg: string | undefined): boolean {
    const m = (msg ?? '').trim();
    if (!m) return false;
    if (this.cfg.hard.test(m)) return false;
    return this.cfg.transient.test(m);
  }

  private async listBlocklist(a: BlocklistArr, all = false): Promise<BlocklistEntry[]> {
    const out: BlocklistEntry[] = [];
    for (let page = 1; page <= this.cfg.maxPages; page++) {
      const r = await arrCall<{ records?: BlocklistEntry[]; totalRecords?: number }>(this.fetchImpl, a.e, 'GET', '/api/v3/blocklist', { page, pageSize: this.cfg.pageSize, sortKey: 'date', sortDirection: 'descending' });
      const rows = r.records ?? [];
      out.push(...rows);
      if (rows.length < this.cfg.pageSize || out.length >= (r.totalRecords ?? Infinity)) break;
      // newest first: once a whole page is older than the age limit nothing further is eligible
      const oldest = Date.parse(rows[rows.length - 1]?.date ?? '');
      if (!all && Number.isFinite(oldest) && this.now() - oldest > this.cfg.maxAgeMs) break;
    }
    return out;
  }

  /** is the episode / movie behind this row still wanted (monitored, no file)? */
  private async wanted(a: BlocklistArr, e: BlocklistEntry): Promise<{ ok: boolean; tmdbId?: number; seriesId?: number; ids: number[] }> {
    if (a.kind === 'radarr') {
      if (!e.movieId) return { ok: false, ids: [] };
      const m = await arrCall<{ id: number; monitored?: boolean; hasFile?: boolean; tmdbId?: number }>(this.fetchImpl, a.e, 'GET', `/api/v3/movie/${e.movieId}`);
      return { ok: !!m.monitored && !m.hasFile, tmdbId: m.tmdbId, ids: [e.movieId] };
    }
    const ids = (e.episodeIds ?? []).slice(0, 5);
    if (!ids.length || !e.seriesId) return { ok: false, ids: [] };
    const want: number[] = [];
    for (const id of ids) {
      const ep = await arrCall<{ id: number; monitored?: boolean; hasFile?: boolean }>(this.fetchImpl, a.e, 'GET', `/api/v3/episode/${id}`);
      if (ep.monitored && !ep.hasFile) want.push(id);
    }
    return { ok: want.length > 0, seriesId: e.seriesId, ids: want };
  }

  private async search(a: BlocklistArr, w: { tmdbId?: number; seriesId?: number; ids: number[] }): Promise<string> {
    let outcome = 'off';
    try {
      if (a.kind === 'radarr') outcome = this.d.research && w.tmdbId ? await this.d.research.movie(w.tmdbId) : 'off';
      else outcome = this.d.research && w.seriesId ? await this.d.research.episodes(w.seriesId, w.ids) : 'off';
    } catch {
      outcome = 'error';
    }
    // the Researcher spaces its own searches 10 minutes apart; one un-blocklist is already rate limited, so ask the arr directly when it declined
    if (outcome === 'off' || outcome === 'error' || outcome === 'rate-limited' || outcome === 'unknown') {
      if (a.kind === 'radarr' && !(w.ids = await releasedMovieIds(this.fetchImpl, a.e, w.ids)).length) return 'not-released';
      // this direct search bypasses the Researcher's own spacing, so it must be paid from the shared indexer budget
      const t = (this.d.budget ?? sharedIndexerBudget()).take('audit');
      if (!t.ok) {
        this.d.log?.('blocklist audit: search deferred, the indexer budget is spent', { reason: t.reason });
        return 'budget-deferred';
      }
      await arrCall(this.fetchImpl, a.e, 'POST', '/api/v3/command', {}, a.kind === 'radarr' ? { name: 'MoviesSearch', movieIds: w.ids } : { name: 'EpisodeSearch', episodeIds: w.ids });
      outcome = 'searched';
    }
    return outcome;
  }

  private record(a: BlocklistArr, e: BlocklistEntry, outcome: RetryOutcome, detail: Record<string, unknown> = {}, action = 'blocklist.retry'): RetryResult {
    const release = e.sourceTitle ?? `#${e.id}`;
    this.d.audit?.add({ actor: 'blocklist-audit', actorName: 'Blocklist audit', action, target: release, ok: outcome !== 'error' && outcome !== 'search-failed', detail: { app: a.name, entryId: e.id, outcome, indexer: e.indexer, message: e.message, ...detail } });
    return { app: a.name, entryId: e.id, release, outcome, ...(typeof detail.reason === 'string' ? { detail: detail.reason } : {}) };
  }

  private verifyKey = (e: BlocklistEntry): string => `v|${releaseKey(e)}`;
  private probesThisSweep = 0;

  /** the prober path: verify every entry whose cause is not a hard fact. alive → un-blocklist now; dead → keep, remember; unknown → later */
  private async verifyPass(a: BlocklistArr, rows: BlocklistEntry[], res: BlocklistSweep, prober: ArticleProber): Promise<void> {
    const t0 = this.now();
    const due = rows
      .filter((e) => {
        const t = Date.parse(e.date ?? '');
        if (!Number.isFinite(t) || t0 - t < this.cfg.cooldownMs) return false;
        if (!classifyEntry(e, this.cfg, this.d.notes).verify) return false;
        if (this.d.holdRetry?.(a, e)) { this.counters.held++; return false; }
        const rec = this.d.store.get(this.verifyKey(e));
        if (rec?.unimportable && (rec.gen ?? 0) < IMPORT_REPAIR_GEN) return true; // judged before the app could repair it: one more chance
        return !(rec?.unimportable || (rec?.until && rec.until > t0));
      })
      .sort((x, y) => Date.parse(y.date ?? '') - Date.parse(x.date ?? ''));
    for (const e of due) {
      if (this.probesThisSweep >= this.cfg.verifyPerSweep) break;
      const key = this.verifyKey(e);
      const rec = this.d.store.get(key);
      if (rec?.unimportable && (rec.gen ?? 0) < IMPORT_REPAIR_GEN) {
        // unimportable under an importer that could not read it (13 Dec 2026: complete KaKa / PHOBOS / MUxHD RAR sets with a misnamed first
        // volume): un-blocklisted once, with no search and no probe. The next Play goes through the app's checked pick, which hands the arr
        // the repaired NZB; failing again puts it straight back to unimportable under the current number (aliveTotal stays at 2)
        if (this.cfg.mode !== 'on') continue;
        try {
          await arrCall(this.fetchImpl, a.e, 'DELETE', `/api/v3/blocklist/${e.id}`);
          this.d.store.put(key, { ...rec, at: this.now(), unimportable: false, final: false, until: 0, aliveTotal: Math.max(2, rec.aliveTotal ?? 0), gen: IMPORT_REPAIR_GEN, reason: 'unimportable before a repair existed: one more chance' });
          res.results.push(this.record(a, e, 'alive', { reason: 'judged unimportable before the app could repair this copy shape: un-blocklisted once, no search', gen: IMPORT_REPAIR_GEN }, 'blocklist.repair-retry'));
        } catch (err) {
          this.counters.errors++;
          res.results.push(this.record(a, e, 'error', { reason: String(err) }));
        }
        continue;
      }
      if (rec?.unimportable) continue; // final: verified alive, still unimportable. Never probed again.
      if ((rec?.aliveTotal ?? 0) >= 2) {
        // verified alive and un-blocklisted twice, and it is back on the blocklist: the articles are fine but AltMount cannot import it.
        // A third grab buys nothing — keep it blocklisted for good, with no probe (no indexer request, no provider load)
        const now = this.now();
        this.d.store.put(key, { ...rec, n: rec?.n ?? 0, at: now, final: true, unimportable: true, verdict: 'alive', until: Number.MAX_SAFE_INTEGER, reason: 'verified-alive-but-unimportable', gen: IMPORT_REPAIR_GEN });
        this.counters.unimportable++;
        res.results.push(this.record(a, e, 'alive-unimportable', { reason: `verified alive ${rec?.aliveTotal} times, failed to import each time: kept blocklisted, never re-probed` }, 'blocklist.verified-alive-unimportable'));
        continue;
      }
      this.probesThisSweep++;
      res.candidates++;
      let p: ProbeResult | null = null;
      try {
        p = await prober.probe(e, a);
      } catch (err) {
        this.d.log?.('blocklist probe threw', { release: e.sourceTitle, error: String(err).slice(0, 160) });
      }
      const now = this.now();
      const facts = p ? { verdict: p.verdict, reason: p.reason, segments: p.segments, missing: p.missing, errors: p.errors, par2: p.par2, strategy: p.strategy } : { verdict: 'unknown', reason: 'probe failed' };
      try {
        if (!p || p.verdict === 'unknown') {
          const n = (rec?.unknownN ?? 0) + 1;
          this.d.store.put(key, { ...rec, n: rec?.n ?? 0, at: now, verdict: 'unknown', unknownN: n, until: now + Math.min(6 * 3_600_000, this.cfg.unknownBackoffMs * 2 ** (n - 1)), reason: p?.reason ?? 'probe failed' });
          this.counters.unknown++;
          if (n === 1) res.results.push(this.record(a, e, 'unknown', facts, 'blocklist.verify-unknown'));
          continue;
        }
        if (p.verdict === 'dead') {
          this.d.store.put(key, { n: rec?.n ?? 0, at: now, final: true, verdict: 'dead', until: now + this.cfg.deadTtlMs, reason: p.reason });
          this.counters.dead++;
          res.results.push(this.record(a, e, 'dead', facts, 'blocklist.verified-dead'));
          continue;
        }
        // alive
        if (rec?.aliveAt && now - rec.aliveAt < 86_400_000 && (rec.aliveN ?? 0) >= this.cfg.maxAlive) {
          this.d.store.put(key, { ...rec, at: now, until: now + 6 * 3_600_000, reason: 'alive but keeps failing in AltMount' });
          res.results.push(this.record(a, e, 'alive-loop', facts, 'blocklist.verified-alive'));
          continue;
        }
        if (this.cfg.mode === 'dry') {
          this.d.store.put(key, { ...rec, n: rec?.n ?? 0, at: now, verdict: 'alive', until: now + 6 * 3_600_000, reason: 'dry-run seen' });
          res.results.push(this.record(a, e, 'dry', { ...facts, dry: true }, 'blocklist.verified-alive'));
          continue;
        }
        await arrCall(this.fetchImpl, a.e, 'DELETE', `/api/v3/blocklist/${e.id}`);
        const fresh = rec?.aliveAt && now - rec.aliveAt < 86_400_000;
        this.d.store.put(key, { n: rec?.n ?? 0, at: now, verdict: 'alive', aliveN: (fresh ? (rec?.aliveN ?? 0) : 0) + 1, aliveAt: fresh ? rec?.aliveAt : now, aliveTotal: (rec?.aliveTotal ?? 0) + 1, reason: p.reason });
        this.counters.alive++;
        let searched = 'not-wanted';
        try {
          const w = await this.wanted(a, e);
          if (w.ok) {
            searched = await this.search(a, w);
            res.retried++;
            this.counters.retried++;
          } else this.counters.notWanted++;
        } catch (err) {
          searched = `search-failed: ${String(err).slice(0, 80)}`;
        }
        res.results.push(this.record(a, e, 'alive', { ...facts, search: searched }, 'blocklist.verified-alive'));
      } catch (err) {
        this.counters.errors++;
        res.results.push(this.record(a, e, 'error', { reason: String(err) }));
      }
    }
  }

  async sweep(): Promise<BlocklistSweep> {
    if (this.running) return this.last ?? { at: this.now(), listed: 0, candidates: 0, retried: 0, results: [], skipped: 'busy' };
    this.running = true;
    const res: BlocklistSweep = { at: this.now(), listed: 0, candidates: 0, retried: 0, results: [] };
    try {
      if (!this.enabled) {
        res.skipped = 'off';
        return (this.last = res);
      }
      if (this.d.busy?.()) {
        // a person is waiting on a Preparing screen: no probes, no un-blocklisting, no searches until they are done (next tick)
        this.counters.yielded++;
        res.skipped = 'user-prepare-active';
        return (this.last = res);
      }
      this.counters.sweeps++;
      this.probesThisSweep = 0;
      let budget = this.cfg.perSweep;
      for (const a of this.d.instances) {
        if (budget <= 0) break;
        let rows: BlocklistEntry[];
        try {
          rows = await this.listBlocklist(a, !!this.d.prober);
        } catch (err) {
          this.counters.errors++;
          this.d.log?.('blocklist audit: listing failed', { app: a.name, error: String(err) });
          continue;
        }
        res.listed += rows.length;
        if (this.d.prober) {
          await this.verifyPass(a, rows, res, this.d.prober);
          continue;
        }
        // oldest eligible first: the longest-waiting title gets its second chance before a fresh one
        const eligible = rows
          .filter((e) => {
            const t = Date.parse(e.date ?? '');
            if (!Number.isFinite(t)) return false;
            const age = this.now() - t;
            return age >= this.cfg.cooldownMs && age <= this.cfg.maxAgeMs && this.transientMessage(e.message) && !(this.d.holdRetry?.(a, e) && ++this.counters.held);
          })
          .sort((x, y) => Date.parse(x.date ?? '') - Date.parse(y.date ?? ''));
        for (const e of eligible) {
          if (budget <= 0) break;
          const key = releaseKey(e);
          const rec = this.d.store.get(key);
          if (rec && (rec.final || rec.n >= this.cfg.maxRetries)) continue; // already retried: this blocklist entry is permanent
          res.candidates++;
          try {
            const w = await this.wanted(a, e);
            if (!w.ok) {
              this.counters.notWanted++;
              continue; // not worth an audit row: the title has its file (or isn't wanted); it will be seen again next sweep, cheaply
            }
            if (this.cfg.mode === 'dry') {
              if (rec?.reason === 'dry-run seen') continue; // reported once
              res.results.push(this.record(a, e, 'dry', { dry: true }));
              this.d.store.put(key, { n: rec?.n ?? 0, at: this.now(), reason: 'dry-run seen' });
              continue;
            }
            // reserve the retry BEFORE touching the arr: a crash between the DELETE and the write must not give the release a third life
            this.d.store.put(key, { n: (rec?.n ?? 0) + 1, at: this.now() });
            budget--;
            try {
              await arrCall(this.fetchImpl, a.e, 'DELETE', `/api/v3/blocklist/${e.id}`);
            } catch (err) {
              // nothing was un-blocklisted: give the retry back
              if (rec) this.d.store.put(key, rec);
              else this.d.store.put(key, { n: 0, at: this.now(), reason: 'delete failed' });
              budget++;
              throw err;
            }
            let searched = 'error';
            try {
              searched = await this.search(a, w);
            } catch (err) {
              res.results.push(this.record(a, e, 'search-failed', { reason: String(err), n: (rec?.n ?? 0) + 1 }));
              continue;
            }
            res.retried++;
            this.counters.retried++;
            res.results.push(this.record(a, e, 'retried', { n: (rec?.n ?? 0) + 1, search: searched }));
          } catch (err) {
            this.counters.errors++;
            res.results.push(this.record(a, e, 'error', { reason: String(err) }));
          }
        }
      }
      this.d.log?.('blocklist audit', { listed: res.listed, candidates: res.candidates, retried: res.retried });
      return (this.last = res);
    } finally {
      this.running = false;
    }
  }
}

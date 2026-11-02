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
import { arrCall, envMode, envNumber } from './arrhttp';
import type { ArrEndpoint } from './arrstatus';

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

/**
 * Optional pre-check. Samples the release's Usenet articles (NNTP STAT) before it is un-blocklisted. NOT implemented in this repo:
 * a prober needs the provider credentials and the NZB (Prowlarr download URL). `missing` > 0 of `sampled` ⇒ the release is gone.
 * Return null when it cannot tell (no NZB, provider down): the retry then goes ahead.
 */
export interface ArticleProber {
  probe(entry: BlocklistEntry, arr: BlocklistArr): Promise<{ sampled: number; missing: number } | null>;
}

export type RetryOutcome = 'retried' | 'dry' | 'dead' | 'not-wanted' | 'search-failed' | 'error';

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
  instances: BlocklistArr[];
  store: RetryStore;
  fetchImpl?: typeof fetch;
  prober?: ArticleProber;
  /** the existing re-search path (Researcher); its outcome string is recorded. Missing / throwing → the arr's own search command. */
  research?: {
    movie(tmdbId: number): Promise<string>;
    episodes(seriesId: number, episodeIds: number[]): Promise<string>;
  };
  audit?: { add(e: { actor?: string; actorName?: string; action: string; target?: string; ok?: boolean; detail?: Record<string, unknown> }): void };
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
  counters = { sweeps: 0, retried: 0, dead: 0, notWanted: 0, errors: 0 };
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

  private async listBlocklist(a: BlocklistArr): Promise<BlocklistEntry[]> {
    const out: BlocklistEntry[] = [];
    for (let page = 1; page <= this.cfg.maxPages; page++) {
      const r = await arrCall<{ records?: BlocklistEntry[]; totalRecords?: number }>(this.fetchImpl, a.e, 'GET', '/api/v3/blocklist', { page, pageSize: this.cfg.pageSize, sortKey: 'date', sortDirection: 'descending' });
      const rows = r.records ?? [];
      out.push(...rows);
      if (rows.length < this.cfg.pageSize || out.length >= (r.totalRecords ?? Infinity)) break;
      // newest first: once a whole page is older than the age limit nothing further is eligible
      const oldest = Date.parse(rows[rows.length - 1]?.date ?? '');
      if (Number.isFinite(oldest) && this.now() - oldest > this.cfg.maxAgeMs) break;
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
      await arrCall(this.fetchImpl, a.e, 'POST', '/api/v3/command', {}, a.kind === 'radarr' ? { name: 'MoviesSearch', movieIds: w.ids } : { name: 'EpisodeSearch', episodeIds: w.ids });
      outcome = 'searched';
    }
    return outcome;
  }

  private record(a: BlocklistArr, e: BlocklistEntry, outcome: RetryOutcome, detail: Record<string, unknown> = {}): RetryResult {
    const release = e.sourceTitle ?? `#${e.id}`;
    this.d.audit?.add({ actor: 'blocklist-audit', actorName: 'Blocklist audit', action: 'blocklist.retry', target: release, ok: outcome !== 'error' && outcome !== 'search-failed', detail: { app: a.name, entryId: e.id, outcome, indexer: e.indexer, message: e.message, ...detail } });
    return { app: a.name, entryId: e.id, release, outcome, ...(typeof detail.reason === 'string' ? { detail: detail.reason } : {}) };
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
      this.counters.sweeps++;
      let budget = this.cfg.perSweep;
      for (const a of this.d.instances) {
        if (budget <= 0) break;
        let rows: BlocklistEntry[];
        try {
          rows = await this.listBlocklist(a);
        } catch (err) {
          this.counters.errors++;
          this.d.log?.('blocklist audit: listing failed', { app: a.name, error: String(err) });
          continue;
        }
        res.listed += rows.length;
        // oldest eligible first: the longest-waiting title gets its second chance before a fresh one
        const eligible = rows
          .filter((e) => {
            const t = Date.parse(e.date ?? '');
            if (!Number.isFinite(t)) return false;
            const age = this.now() - t;
            return age >= this.cfg.cooldownMs && age <= this.cfg.maxAgeMs && this.transientMessage(e.message);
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
            if (this.d.prober) {
              const p = await this.d.prober.probe(e, a).catch(() => null);
              if (p && p.sampled > 0 && p.missing > 0) {
                this.d.store.put(key, { n: rec?.n ?? 0, at: this.now(), final: true, reason: `${p.missing}/${p.sampled} articles missing` });
                this.counters.dead++;
                res.results.push(this.record(a, e, 'dead', { reason: `${p.missing}/${p.sampled} articles missing` }));
                continue;
              }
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

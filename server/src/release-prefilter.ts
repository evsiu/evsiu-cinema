// Dead release-group memory + release pre-filter (docs/prepare-pipeline-2026-11-05.md).
//
// The problem (4 Nov, Avatar S01E02/E03): Sonarr ranks a handful of NZBgeek releases above the good one, AltMount's fast-fail rejects
// each in 3-8 s, Sonarr blocklists them by release NAME only, so the next episode walks the same dead release groups again
// (45-49 s per episode). This module remembers, per series, which release GROUPS failed for at least PREFILTER_MIN_FAILS (2) distinct
// episodes in the last PREFILTER_TTL_H (24) hours, and when such groups are known it replaces Sonarr's automatic EpisodeSearch with:
//   1. GET /api/v3/release?episodeId=  (Sonarr's interactive search; the answer is already in Sonarr's own ranking, quality profile and
//      cutoff applied: a release the decision engine rejects stays rejected)
//   2. drop releases of dead groups (plus anything blocklisted, torrents, season packs, and anything already grabbed for this item)
//   3. POST /api/v3/release { guid, indexerId } for the first one left (the best by Sonarr's ranking)
//   4. anything unusual (no dead groups known, interactive search error / timeout, nothing left, the grab refused) → the normal
//      automatic search, exactly as before. RELEASE_PREFILTER=off disables all of it; =dry searches and audits the decision but grabs nothing.
// The record is rebuilt from Sonarr's blocklist (the source of truth, GET /api/v3/blocklist) and kept in the state DB (kv 'dead-releases'),
// bounded to 300 entries. Movies use the same code against Radarr (scope: all movies; PREFILTER_MIN_FAILS_MOVIES, default 3).
import { arrCall, envNumber } from './arrhttp';
import type { ArrEndpoint } from './arrstatus';
import { createHash } from 'node:crypto';
import { itemKeyOf, type LedgerHistoryRow, type ReleaseLedger } from './release-ledger';

export type PrefilterMode = 'off' | 'dry' | 'on';

export interface PrefilterConfig {
  mode: PrefilterMode;
  ttlMs: number;
  minFails: number;
  minFailsMovies: number;
  maxEntries: number;
  searchTimeoutMs: number;
  refreshMs: number;
  /** blocklist messages that count as an AltMount fast-fail / import failure */
  failMatch: RegExp;
}

export function prefilterConfigFromEnv(env: NodeJS.ProcessEnv = process.env): PrefilterConfig {
  const m = (env.RELEASE_PREFILTER ?? 'on').toLowerCase();
  let failMatch = /fast[- ]?fail|segment check|no regular files|validat|time(?:d)?[ -]?out|missing (?:articles|segments)|article(?:s)? (?:not found|missing)|\b430\b|import(?:ing)? (?:failed|blocked)|nntp pool|failed to (?:import|process)/i;
  if (env.PREFILTER_FAIL_MATCH) {
    try { failMatch = new RegExp(env.PREFILTER_FAIL_MATCH, 'i'); } catch { /* keep the default */ }
  }
  return {
    mode: m === 'off' || m === 'false' || m === '0' ? 'off' : m === 'dry' ? 'dry' : 'on',
    ttlMs: envNumber(env.PREFILTER_TTL_H, 24) * 3_600_000,
    minFails: Math.max(1, envNumber(env.PREFILTER_MIN_FAILS, 2)),
    minFailsMovies: Math.max(1, envNumber(env.PREFILTER_MIN_FAILS_MOVIES, 3)),
    maxEntries: 300,
    searchTimeoutMs: envNumber(env.PREFILTER_SEARCH_TIMEOUT_SEC, 30) * 1000,
    refreshMs: envNumber(env.PREFILTER_REFRESH_SEC, 60) * 1000,
    failMatch,
  };
}

// ---------------------------------------------------------------- release group

const NOT_GROUP = /^(?:web|webdl|web-dl|webrip|hdtv|bluray|dl|rip|x264|x265|h264|h265|hevc|avc|aac|ac3|dts|ddp?5?|multi|dual|internal|proper|repack|1080p|720p|2160p|480p|mkv|mp4)$/i;

/** the release group of a release title: Sonarr's own `releaseGroup` when it has one, else the text after the last "-" ("Show.S01E02.1080p.WEB-DL.DDP5.1.H.264-NTb") */
export function releaseGroupOf(title: string | null | undefined, releaseGroup?: string | null): string {
  const g = (releaseGroup ?? '').trim().toLowerCase();
  if (g) return g;
  let t = (title ?? '').trim().replace(/\.(?:mkv|mp4|avi|nzb)$/i, '').replace(/\[[^\]]*\]\s*$/, '').trim();
  t = t.replace(/[\s.]+$/, '');
  const m = t.match(/-([A-Za-z0-9][A-Za-z0-9_]{1,24})$/);
  if (m && !NOT_GROUP.test(m[1]!) && !/^\d+$/.test(m[1]!)) return m[1]!.toLowerCase();
  return '';
}

/** whole-word tokens of a release title, lower case ("AndreMor MULTI SKST" → andremor, multi, skst) */
export function releaseTokens(title: string | null | undefined): Set<string> {
  return new Set((title ?? '').toLowerCase().split(/[^a-z0-9]+/).filter((x) => x.length >= 3));
}

export const releaseSig = (r: { guid?: string; title?: string | null; size?: number }): string[] => {
  const out: string[] = [];
  if (r.guid) out.push(`g:${createHash('sha1').update(r.guid).digest('hex').slice(0, 16)}`);
  if (r.title) out.push(`t:${r.title.trim().toLowerCase()}|${r.size ?? 0}`);
  return out;
};

// ---------------------------------------------------------------- dead group memory

export interface DeadStore {
  load(): { key: string; value: string; at: number }[];
  save(key: string, value: string, at: number): void;
  remove?(key: string): void;
}

interface DeadRow {
  app: string;
  scope: string;
  group: string;
  /** distinct episode / movie ids this group failed for (capped) */
  ids: number[];
  samples: string[];
  firstAt: number;
  lastAt: number;
}

export interface DeadSummary {
  app: string;
  scope: string;
  group: string;
  fails: number;
  lastAt: number;
  samples: string[];
}

export class DeadReleaseMemory {
  private rows = new Map<string, DeadRow>();
  constructor(private cfg: Pick<PrefilterConfig, 'ttlMs' | 'minFails' | 'minFailsMovies' | 'maxEntries'>, private store?: DeadStore, private now: () => number = Date.now) {
    try {
      for (const r of store?.load() ?? []) {
        const v = JSON.parse(r.value) as DeadRow;
        if (v?.group && this.now() - v.lastAt <= cfg.ttlMs) this.rows.set(r.key, v);
      }
    } catch { /* a damaged row is simply forgotten */ }
  }

  private key = (app: string, scope: string, group: string) => `${app}|${scope}|${group}`;
  private need = (row: Pick<DeadRow, 'scope'>) => (row.scope === 'movies' ? this.cfg.minFailsMovies : this.cfg.minFails);

  /** one failed release for one episode / movie (idempotent for the same id) */
  note(app: string, scope: string, group: string, id: number, title: string, at: number): void {
    if (!group || this.now() - at > this.cfg.ttlMs) return;
    const k = this.key(app, scope, group);
    const row = this.rows.get(k) ?? { app, scope, group, ids: [], samples: [], firstAt: at, lastAt: at };
    if (!row.ids.includes(id)) row.ids.push(id);
    if (row.ids.length > 30) row.ids.shift();
    if (!row.samples.includes(title) && row.samples.length < 3) row.samples.push(title.slice(0, 120));
    row.firstAt = Math.min(row.firstAt, at);
    row.lastAt = Math.max(row.lastAt, at);
    const fresh = !this.rows.has(k);
    this.rows.set(k, row);
    if (fresh && this.rows.size > this.cfg.maxEntries) {
      const oldest = [...this.rows.entries()].sort((a, b) => a[1].lastAt - b[1].lastAt)[0];
      if (oldest) { this.rows.delete(oldest[0]); this.store?.remove?.(oldest[0]); }
    }
    try { this.store?.save(k, JSON.stringify(row), row.lastAt); } catch { /* best effort */ }
  }

  private live(row: DeadRow): boolean {
    return this.now() - row.lastAt <= this.cfg.ttlMs && row.ids.length >= this.need(row);
  }

  deadGroups(app: string, scope: string): Set<string> {
    const out = new Set<string>();
    for (const r of this.rows.values()) if (r.app === app && r.scope === scope && this.live(r)) out.add(r.group);
    return out;
  }

  hasDead(app: string, scope: string): boolean {
    return this.deadGroups(app, scope).size > 0;
  }

  /** the dead group this release belongs to (its own group, or a dead group named as a whole word in its title), or undefined */
  match(app: string, scope: string, title: string | null | undefined, releaseGroup?: string | null): string | undefined {
    const dead = this.deadGroups(app, scope);
    if (!dead.size) return undefined;
    const g = releaseGroupOf(title, releaseGroup);
    if (g && dead.has(g)) return g;
    const tokens = releaseTokens(title);
    for (const d of dead) if (tokens.has(d)) return d;
    return undefined;
  }

  summary(): DeadSummary[] {
    return [...this.rows.values()]
      .filter((r) => this.live(r))
      .map((r) => ({ app: r.app, scope: r.scope, group: r.group, fails: r.ids.length, lastAt: r.lastAt, samples: r.samples }))
      .sort((a, b) => b.lastAt - a.lastAt);
  }

  get size(): number {
    return this.rows.size;
  }
}

// ---------------------------------------------------------------- the pre-filter

/** the part of a /api/v3/release row this uses (no download URL: it can carry an indexer key and is never logged) */
export interface ArrRelease {
  guid: string;
  indexerId: number;
  indexer?: string | null;
  title?: string | null;
  size?: number;
  protocol?: string;
  approved?: boolean;
  rejected?: boolean;
  downloadAllowed?: boolean;
  rejections?: string[] | null;
  releaseGroup?: string | null;
  fullSeason?: boolean;
  qualityWeight?: number;
  customFormatScore?: number;
}

export interface BlocklistRow {
  id?: number;
  sourceTitle?: string | null;
  message?: string | null;
  date?: string;
  movieId?: number;
  seriesId?: number;
  episodeIds?: number[] | null;
}

export interface PrefilterRequest {
  kind: 'sonarr' | 'radarr';
  /** the arr instance name (memory is per app: "sonarr", "sonarr4k") */
  app: string;
  e: ArrEndpoint;
  /** Sonarr series id (the memory scope); unused for movies */
  seriesId?: number;
  /** Sonarr episode id / Radarr movie id */
  itemId: number;
  /** human label for the audit log ("Avatar S01E03") */
  label: string;
  /** the ledger scope: `tmdb:<id>` of the series / film (stable when the arr is wiped) */
  ledgerScope?: string;
  season?: number;
  episode?: number;
}

export type PrefilterOutcome = {
  /** true: a release was grabbed (or, in dry mode, would have been) and the caller must NOT start the automatic search */
  handled: boolean;
  action: 'grabbed' | 'dry' | 'skipped' | 'fallback';
  /** how the release was chosen: the ledger's remembered release (pushed or picked), series reputation, or the dead-group filter */
  via?: 'ledger-push' | 'ledger-pick' | 'reputation' | 'filter';
  reason: string;
  picked?: { title: string; group: string; indexer: string; sizeMb: number; rank: number };
  dropped?: { count: number; groups: string[] };
  considered?: number;
  searchMs?: number;
  grabMs?: number;
};

export interface PrefilterDeps {
  fetchImpl?: typeof fetch;
  memory: DeadReleaseMemory;
  /** known-good / known-bad releases (release-ledger.ts); unset or disabled = the 24 h dead-group filter only */
  ledger?: ReleaseLedger;
  audit?: { add(e: { actor?: string; actorName?: string; action: string; target?: string; ok?: boolean; detail?: Record<string, unknown> }): void };
  log?: (msg: string, detail?: Record<string, unknown>) => void;
  now?: () => number;
}

const LEDGER_MS = 15 * 60_000;

export class ReleasePrefilter {
  private fetchImpl: typeof fetch;
  private now: () => number;
  private refreshed = new Map<string, { at: number; titles: Set<string> }>();
  private ledger = new Map<string, { at: number; sigs: Set<string> }>();
  counters = { requests: 0, grabbed: 0, fallback: 0, skipped: 0, dropped: 0 };

  constructor(readonly cfg: PrefilterConfig, private d: PrefilterDeps) {
    this.fetchImpl = d.fetchImpl ?? fetch;
    this.now = d.now ?? Date.now;
  }

  get enabled(): boolean {
    return this.cfg.mode !== 'off';
  }

  get memory(): DeadReleaseMemory {
    return this.d.memory;
  }

  private audit(action: string, target: string, ok: boolean, detail: Record<string, unknown>): void {
    try { this.d.audit?.add({ actor: 'release-prefilter', actorName: 'Release prefilter', action, target, ok, detail }); } catch { /* the audit log is best effort */ }
  }

  private scopeOf = (r: Pick<PrefilterRequest, 'kind' | 'seriesId'>): string => (r.kind === 'radarr' ? 'movies' : `series:${r.seriesId}`);

  /** a release already grabbed for this item inside the window (never grabbed twice in one request) */
  grabbedBefore(itemKey: string, rel: { guid?: string; title?: string | null; size?: number }): boolean {
    const l = this.ledger.get(itemKey);
    if (!l || this.now() - l.at > LEDGER_MS) return false;
    return releaseSig(rel).some((s) => l.sigs.has(s));
  }

  noteGrab(itemKey: string, rel: { guid?: string; title?: string | null; size?: number }): void {
    const t = this.now();
    let l = this.ledger.get(itemKey);
    if (!l || t - l.at > LEDGER_MS) { l = { at: t, sigs: new Set() }; this.ledger.set(itemKey, l); }
    for (const s of releaseSig(rel)) l.sigs.add(s);
    if (this.ledger.size > 200) for (const [k, v] of this.ledger) if (t - v.at > LEDGER_MS) this.ledger.delete(k);
  }

  /**
   * Re-reads the arr's blocklist (cached refreshMs) into the dead-group memory; returns every blocklisted release title of the scope
   * (lower case) so a blocklisted release is never grabbed. Never throws: the memory just stays as it was.
   */
  async refresh(req: Pick<PrefilterRequest, 'kind' | 'app' | 'e' | 'seriesId'>, force = false): Promise<Set<string>> {
    const scope = this.scopeOf(req);
    const ck = `${req.app}|${scope}`;
    const hit = this.refreshed.get(ck);
    if (!force && hit && this.now() - hit.at < this.cfg.refreshMs) return hit.titles;
    const titles = new Set<string>(hit?.titles ?? []);
    try {
      for (let page = 1; page <= 3; page++) {
        const q = req.kind === 'sonarr'
          ? { page, pageSize: 100, sortKey: 'date', sortDirection: 'descending', seriesIds: req.seriesId }
          : { page, pageSize: 100, sortKey: 'date', sortDirection: 'descending' };
        const r = await arrCall<{ records?: BlocklistRow[] }>(this.fetchImpl, req.e, 'GET', '/api/v3/blocklist', q, undefined, 8000);
        const rows = r.records ?? [];
        for (const row of rows) {
          const title = row.sourceTitle ?? '';
          if (title) titles.add(title.trim().toLowerCase());
          const at = Date.parse(row.date ?? '');
          if (!Number.isFinite(at) || this.now() - at > this.cfg.ttlMs) continue;
          const msg = row.message ?? '';
          if (/manually marked|password|virus|malware|sample/i.test(msg) || !this.cfg.failMatch.test(msg)) continue;
          const g = releaseGroupOf(title);
          if (!g) continue;
          const ids = req.kind === 'sonarr' ? (row.episodeIds ?? []) : row.movieId ? [row.movieId] : [];
          for (const id of ids) this.d.memory.note(req.app, scope, g, id, title, at);
        }
        const oldest = Date.parse(rows[rows.length - 1]?.date ?? '');
        if (rows.length < 100 || (Number.isFinite(oldest) && this.now() - oldest > this.cfg.ttlMs)) break;
      }
      this.refreshed.set(ck, { at: this.now(), titles });
    } catch (err) {
      this.d.log?.('release prefilter: blocklist read failed', { app: req.app, error: String(err).slice(0, 120) });
      this.refreshed.set(ck, { at: this.now() - this.cfg.refreshMs + 10_000, titles });
    }
    return titles;
  }

  private ledgerSeen = new Map<string, number>();
  /** Sonarr / Radarr history → the ledger (imported = good, downloadFailed = bad); at most once per refresh interval per scope */
  private async ingestHistory(req: PrefilterRequest, ledger: ReleaseLedger, lscope: string): Promise<void> {
    const ck = `${req.app}|${lscope}|${req.kind === 'radarr' ? req.itemId : ''}`;
    if (this.now() - (this.ledgerSeen.get(ck) ?? 0) < this.cfg.refreshMs) return;
    this.ledgerSeen.set(ck, this.now());
    try {
      const rows = req.kind === 'sonarr'
        ? await arrCall<(LedgerHistoryRow & { episode?: { seasonNumber?: number; episodeNumber?: number } })[]>(this.fetchImpl, req.e, 'GET', '/api/v3/history/series', { seriesId: req.seriesId, includeEpisode: true }, undefined, 8000)
        : await arrCall<LedgerHistoryRow[]>(this.fetchImpl, req.e, 'GET', '/api/v3/history/movie', { movieId: req.itemId }, undefined, 8000);
      const list = Array.isArray(rows) ? rows : [];
      ledger.ingestHistory(req.app, lscope, list, (r) => {
        if (req.kind === 'radarr') return 'movie';
        const e = (r as { episode?: { seasonNumber?: number; episodeNumber?: number } }).episode;
        return e?.seasonNumber !== undefined && e.episodeNumber !== undefined ? itemKeyOf(e.seasonNumber, e.episodeNumber) : undefined;
      });
    } catch (err) {
      this.d.log?.('release ledger: history read failed', { app: req.app, error: String(err).slice(0, 100) });
    }
  }

  /**
   * Push a remembered release back to the arr WITHOUT a search: the arr's own history still holds the grab's download URL, and
   * POST /api/v3/release/push runs it through the normal decision engine (quality profile, cutoff, blocklist, monitored). False when the
   * history is gone, the arr rejects it, or anything fails: the caller then searches as usual.
   */
  private async pushKnown(req: PrefilterRequest, title: string): Promise<boolean> {
    try {
      const hist = req.kind === 'sonarr'
        ? await arrCall<{ records?: LedgerHistoryRow[] }>(this.fetchImpl, req.e, 'GET', '/api/v3/history', { page: 1, pageSize: 50, sortKey: 'date', sortDirection: 'descending', episodeId: req.itemId }, undefined, 8000).then((r) => r.records ?? [])
        : await arrCall<LedgerHistoryRow[]>(this.fetchImpl, req.e, 'GET', '/api/v3/history/movie', { movieId: req.itemId }, undefined, 8000);
      const g = (Array.isArray(hist) ? hist : []).find((h) => /^grabbed$/i.test(String(h.eventType)) && (h.sourceTitle ?? '').trim().toLowerCase() === title.toLowerCase() && h.data?.downloadUrl);
      if (!g?.data?.downloadUrl) return false;
      const res = await arrCall<(Partial<ArrRelease> & { rejected?: boolean })[]>(this.fetchImpl, req.e, 'POST', '/api/v3/release/push', {}, { title, downloadUrl: g.data.downloadUrl, protocol: 'usenet', publishDate: g.data.publishedDate ?? new Date().toISOString() }, 20_000);
      const first = Array.isArray(res) ? res[0] : undefined;
      return !!first && first.rejected !== true && first.approved !== false;
    } catch {
      return false;
    }
  }

  /** Should the blocklist auditor leave this blocklisted release alone (it would be un-blocklisted and walked again)? */
  holdsRetry(app: string, kind: 'radarr' | 'sonarr', row: Pick<BlocklistRow, 'sourceTitle' | 'seriesId'>): string | undefined {
    if (!this.enabled) return undefined;
    const scope = kind === 'radarr' ? 'movies' : `series:${row.seriesId}`;
    const g = this.d.memory.match(app, scope, row.sourceTitle);
    return g ? `release group "${g}" failed for ${this.cfg.minFails}+ items in the last ${Math.round(this.cfg.ttlMs / 3_600_000)} h` : undefined;
  }

  /**
   * The search for one item. `handled: true` → a release was grabbed (or would have been: dry) and the caller must not search;
   * `handled: false` → run the normal automatic search (reason says why).
   */
  async searchAndGrab(req: PrefilterRequest): Promise<PrefilterOutcome> {
    this.counters.requests++;
    const skip = (action: 'skipped' | 'fallback', reason: string, extra: Partial<PrefilterOutcome> = {}): PrefilterOutcome => {
      this.counters[action === 'skipped' ? 'skipped' : 'fallback']++;
      this.audit(action === 'skipped' ? 'release.prefilter.skip' : 'release.prefilter.fallback', req.label, action === 'skipped', { app: req.app, reason, ...extra });
      return { handled: false, action, reason, ...extra };
    };
    if (!this.enabled) return { handled: false, action: 'skipped', reason: 'RELEASE_PREFILTER=off' };
    try {
      const blocklisted = await this.refresh(req);
      const scope = this.scopeOf(req);
      const ledger = this.d.ledger?.enabled ? this.d.ledger : undefined;
      const lscope = req.ledgerScope;
      const item = itemKeyOf(req.season, req.episode);
      if (ledger && lscope) await this.ingestHistory(req, ledger, lscope);
      // (a) this exact item imported before and that release is not blocklisted: push it straight back, no search at all
      const known = ledger && lscope ? ledger.goodFor(req.app, lscope, item) : undefined;
      const itemKey0 = `${req.app}:${req.kind}:${req.itemId}`;
      if (known && !blocklisted.has(known.title.toLowerCase()) && !this.d.memory.match(req.app, scope, known.title) && !this.grabbedBefore(itemKey0, { title: known.title, size: known.size }) && this.cfg.mode === 'on') {
        const pushed = await this.pushKnown(req, known.title);
        if (pushed) {
          this.noteGrab(itemKey0, { guid: '', title: known.title, size: known.size });
          this.counters.grabbed++;
          this.audit('release.ledger.push', req.label, true, { app: req.app, title: known.title.slice(0, 140), group: known.group, verified: !!known.verified, ageDays: Math.round((this.now() - known.at) / 86_400_000) });
          return { handled: true, action: 'grabbed', via: 'ledger-push', reason: 'this item imported before: the same release was pushed back to the arr', picked: { title: known.title.slice(0, 140), group: known.group, indexer: known.indexer ?? '', sizeMb: Math.round((known.size ?? 0) / 1_048_576), rank: -1 } };
        }
      }
      const dead = new Set([...this.d.memory.deadGroups(req.app, scope), ...(ledger && lscope ? ledger.distrustedGroups(req.app, lscope) : [])]);
      const trusted = ledger && lscope ? ledger.trustedGroups(req.app, lscope) : new Map<string, number>();
      // nothing known to be dead, trusted or good: Sonarr's automatic search is exactly as good, and costs no second round trip
      if (!dead.size && !trusted.size && !known) return skip('skipped', 'no dead release groups known');

      const t0 = this.now();
      let list: ArrRelease[];
      try {
        const r = await arrCall<ArrRelease[]>(this.fetchImpl, req.e, 'GET', '/api/v3/release', req.kind === 'sonarr' ? { episodeId: req.itemId } : { movieId: req.itemId }, undefined, this.cfg.searchTimeoutMs);
        list = Array.isArray(r) ? r : [];
      } catch (err) {
        return skip('fallback', `interactive search failed: ${String(err).slice(0, 100)}`, { searchMs: this.now() - t0 });
      }
      const searchMs = this.now() - t0;
      const itemKey = `${req.app}:${req.kind}:${req.itemId}`;
      const dropped: string[] = [];
      let droppedN = 0;
      const candidates: { r: ArrRelease; rank: number }[] = [];
      list.forEach((r, rank) => {
        if (!r?.guid || typeof r.indexerId !== 'number') return;
        // the quality profile, cutoff, language and blocklist stay Sonarr's call: a release its decision engine rejects is never grabbed
        if (r.rejected === true || r.approved === false || r.downloadAllowed === false) return;
        if (String(r.protocol ?? '').toLowerCase() !== 'usenet') return;
        if (req.kind === 'sonarr' && r.fullSeason) return;
        const title = (r.title ?? '').trim();
        if (title && blocklisted.has(title.toLowerCase())) return;
        if (this.grabbedBefore(itemKey, r)) return;
        const g = this.d.memory.match(req.app, scope, title, r.releaseGroup) ?? (dead.has(releaseGroupOf(title, r.releaseGroup)) ? releaseGroupOf(title, r.releaseGroup) : undefined) ?? (ledger && lscope && ledger.isBad(req.app, lscope, title) ? 'known-bad-release' : undefined);
        if (g) {
          droppedN++;
          if (!dropped.includes(g)) dropped.push(g);
          return;
        }
        candidates.push({ r, rank });
      });
      // (b) series reputation: the release that imported for this item before, then groups that imported fine for other episodes of the series —
      // but only inside the best quality tier Sonarr itself ranked first, so a profile / cutoff is never traded for a favourite group
      let via: PrefilterOutcome['via'] = droppedN ? 'filter' : undefined;
      if (candidates.length > 1 && (known || trusted.size)) {
        const topQ = candidates[0]!.r.qualityWeight;
        const score = (c: { r: ArrRelease }): number => {
          if (known && (c.r.title ?? '').trim().toLowerCase() === known.title.toLowerCase()) return 2;
          if (topQ !== undefined && c.r.qualityWeight === topQ && trusted.has(releaseGroupOf(c.r.title, c.r.releaseGroup))) return 1;
          return 0;
        };
        const sorted = [...candidates].sort((a, b) => score(b) - score(a) || a.rank - b.rank);
        if (sorted[0] !== candidates[0]) {
          candidates.splice(0, candidates.length, ...sorted);
          via = score(candidates[0]!) === 2 ? 'ledger-pick' : 'reputation';
        }
      }
      this.counters.dropped += droppedN;
      const dropInfo = { count: droppedN, groups: dropped };
      if (!candidates.length) return skip('fallback', list.length ? 'no usable release left after the filter' : 'interactive search found nothing', { considered: list.length, dropped: dropInfo, searchMs });

      if (this.cfg.mode === 'dry') {
        const c = candidates[0]!;
        const picked = { title: (c.r.title ?? '').slice(0, 140), group: releaseGroupOf(c.r.title, c.r.releaseGroup), indexer: c.r.indexer ?? String(c.r.indexerId), sizeMb: Math.round((c.r.size ?? 0) / 1_048_576), rank: c.rank };
        this.audit('release.prefilter.dry', req.label, true, { app: req.app, picked, dropped: dropInfo, considered: list.length, searchMs });
        return { handled: false, action: 'dry', reason: 'dry run: the automatic search runs', picked, dropped: dropInfo, considered: list.length, searchMs };
      }

      // grab the best; if Sonarr no longer holds that release (its cache expired / indexer changed) try the next, at most 3
      let lastErr = '';
      for (const c of candidates.slice(0, 3)) {
        const g0 = this.now();
        try {
          await arrCall(this.fetchImpl, req.e, 'POST', '/api/v3/release', {}, { guid: c.r.guid, indexerId: c.r.indexerId }, 20_000);
        } catch (err) {
          lastErr = String(err).slice(0, 100);
          continue;
        }
        this.noteGrab(itemKey, c.r);
        this.counters.grabbed++;
        const picked = { title: (c.r.title ?? '').slice(0, 140), group: releaseGroupOf(c.r.title, c.r.releaseGroup), indexer: c.r.indexer ?? String(c.r.indexerId), sizeMb: Math.round((c.r.size ?? 0) / 1_048_576), rank: c.rank };
        const out: PrefilterOutcome = { handled: true, action: 'grabbed', reason: via === 'ledger-pick' ? 'the release that imported for this item before' : via === 'reputation' ? 'a release group that imported fine for other episodes of this series' : droppedN ? `skipped ${droppedN} release(s) of dead group(s) ${dropped.join(', ')}` : 'best release by Sonarr\'s ranking', ...(via ? { via } : {}), picked, dropped: dropInfo, considered: list.length, searchMs, grabMs: this.now() - g0 };
        this.audit('release.prefilter.grab', req.label, true, { app: req.app, via, picked, dropped: dropInfo, considered: list.length, searchMs, grabMs: out.grabMs });
        return out;
      }
      return skip('fallback', `grab refused: ${lastErr}`, { considered: list.length, dropped: dropInfo, searchMs });
    } catch (err) {
      return skip('fallback', `prefilter error: ${String(err).slice(0, 100)}`);
    }
  }
}

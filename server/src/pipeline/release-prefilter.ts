// Dead release-group memory + release pre-filter (docs/notes/prepare-pipeline-2026-11-05.md).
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
import { IMPORT_REPAIR_SINCE } from '../usenet/rar-set';
import { goodInstead, homeFirst, madeForElsewhere, resStep, type Market } from './release-market';
import { withOpenProfile } from './open-profile';
import { withoutPieces } from './specials';
import { bestAvailable, bothAudioFirst, dvOnlyRescue, isJapaneseAnime, langCode, hardcodedSubs, releaseRes, theatreCopy, theatricalFirst } from './release-rank';
import { arrCall } from '../arr/arrhttp';
import { envNumber, envOff } from '../envparse';
import type { ArrEndpoint } from '../arr/arrstatus';
import { createHash } from 'node:crypto';
import { itemKeyOf, type LedgerHistoryRow, type ReleaseLedger } from './release-ledger';
import { sharedIndexerBudget } from './indexer-budget';
import { titleRes, triageSig, type ReleaseTriage, type SelectResult, type TriageCandidate } from './release-triage';
import type { AuditSink } from '../state';
import type { ReleaseRanker } from './release-rank';

export type PrefilterMode = 'off' | 'dry' | 'on';

export interface PrefilterConfig {
  mode: PrefilterMode;
  ttlMs: number;
  minFails: number;
  minFailsMovies: number;
  maxEntries: number;
  searchTimeoutMs: number;
  /** how often the 25 s single-grab guard after a ledger push looks (tests shorten it) */
  oneGrabPollMs?: number;
  refreshMs: number;
  /** blocklist messages that count as an AltMount fast-fail / import failure */
  failMatch: RegExp;
  /** the takedown fallback: a Dolby Vision copy without HDR fallback is tried after every copy of its resolution (LADDER_DV_ONLY=off: never) */
  dvOnly?: boolean;
  /** how long Play waits for a resolve-ahead still running for the same item before searching itself (PREFILTER_RESOLVE_WAIT_SEC, 8) */
  resolveWaitMs?: number;
  /** how long a running resolve is waited for alone before the own search starts alongside it (PREFILTER_RESOLVE_HEADSTART_MS, 1500) */
  resolveHeadStartMs?: number;
  /**
   * the "played here before" shortcut (no search, the stored release pushed straight back) is only taken for a film whose stored copy has at
   * least this resolution (PREFILTER_KNOWN_MIN_RES, 2160; 0 = any); a lesser stored copy runs the normal 4K-first search instead
   */
  knownMinRes?: number;
  /** a stored release older than this is checked on the provider before it is pushed back (PREFILTER_KNOWN_RECHECK_H, 6; 0 = always) */
  knownRecheckMs?: number;
}

export function prefilterConfigFromEnv(env: NodeJS.ProcessEnv = process.env): PrefilterConfig {
  const m = (env.RELEASE_PREFILTER ?? 'on').toLowerCase();
  let failMatch = /fast[- ]?fail|segment check|no regular files|validat|time(?:d)?[ -]?out|missing (?:articles|segments)|article(?:s)? (?:not found|missing)|\b430\b|import(?:ing)? (?:failed|blocked)|nntp pool|failed to (?:import|process)/i;
  if (env.PREFILTER_FAIL_MATCH) {
    try { failMatch = new RegExp(env.PREFILTER_FAIL_MATCH, 'i'); } catch { /* keep the default */ }
  }
  return {
    mode: envOff(m) ? 'off' : m === 'dry' ? 'dry' : 'on',
    ttlMs: envNumber(env.PREFILTER_TTL_H, 24) * 3_600_000,
    minFails: Math.max(1, envNumber(env.PREFILTER_MIN_FAILS, 2)),
    minFailsMovies: Math.max(1, envNumber(env.PREFILTER_MIN_FAILS_MOVIES, 3)),
    maxEntries: 300,
    searchTimeoutMs: envNumber(env.PREFILTER_SEARCH_TIMEOUT_SEC, 30) * 1000,
    refreshMs: envNumber(env.PREFILTER_REFRESH_SEC, 60) * 1000,
    failMatch,
    dvOnly: (env.LADDER_DV_ONLY ?? 'on').toLowerCase() !== 'off',
    resolveWaitMs: envNumber(env.PREFILTER_RESOLVE_WAIT_SEC, 8, 0) * 1000,
    resolveHeadStartMs: envNumber(env.PREFILTER_RESOLVE_HEADSTART_MS, 1500, 0),
    knownMinRes: envNumber(env.PREFILTER_KNOWN_MIN_RES, 2160, 0),
    knownRecheckMs: envNumber(env.PREFILTER_KNOWN_RECHECK_H, 6, 0) * 3_600_000,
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
  // a re-post of the same upload (another guid, often another name) has the same size to the megabyte: once one copy was grabbed (and
  // failed), its re-posts are not grabbed again (13 Dec 2026, Night Tide: the second PHOBOS copy was the same broken upload)
  if (r.size && r.size > 300 * 1_048_576) out.push(`z:${Math.round(r.size / 1_048_576)}`);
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
        // marked dead by an importer that could not read copies the app now repairs (rar-set.ts): forgotten, triage checks them again
        if (v?.group && v.lastAt < IMPORT_REPAIR_SINCE) { store?.remove?.(r.key); continue; }
        if (v?.group && this.now() - v.lastAt <= cfg.ttlMs) this.rows.set(r.key, v);
      }
    } catch { /* a damaged row is simply forgotten */ }
  }

  private key = (app: string, scope: string, group: string) => `${app}|${scope}|${group}`;
  private need = (row: Pick<DeadRow, 'scope'>) => (row.scope === 'movies' ? this.cfg.minFailsMovies : this.cfg.minFails);

  /** one failed release for one episode / movie (idempotent for the same id) */
  note(app: string, scope: string, group: string, id: number, title: string, at: number): void {
    if (!group || this.now() - at > this.cfg.ttlMs || at < IMPORT_REPAIR_SINCE) return;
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
  /** where the NZB can be fetched (carries the indexer key: used for triage only, never logged, never stored on disk) */
  downloadUrl?: string;
  /** 'prowlarr': found by the hedged search / ladder, not by the arr (enters through release/push) */
  source?: 'prowlarr';
  publishDate?: string;
  age?: number;
  ageHours?: number;
  /** the arr's parse of it (GET /api/v3/release): read by the language preference (release-rank.ts) */
  quality?: { quality?: { id?: number; name?: string } };
  customFormats?: { id: number; name?: string }[] | null;
  languages?: { id?: number; name?: string }[] | null;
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
  /** the arr instance name (memory is per app, e.g. "sonarr") */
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
  /** the Preparing screen's key (titleId|lane|episodeId): where a not-found is recorded */
  noteKey?: string;
  /** the first search may return before the ladder is done (it finishes inside its deadline and calls onLadderDone) */
  background?: boolean;
  /** a scheduled retry, not a person's click */
  noRetryMark?: boolean;
  /** who pays for the triage's NZB fetches (default: the person waiting) */
  consumer?: 'user' | 'heal';
  /** `movie:603` / `tv:1396:1:2`: a release resolve-ahead already verified for this item is grabbed first, with no search */
  resolveKey?: string;
  /** the audio language the viewer wants (profile setting or this title's pick) and the title's original one: release-rank.ts preferLanguage; `yours`: the languages they watch in (release-market.ts) */
  lang?: { want?: string; original?: string; yours?: string[] };
  /** Japanese anime: a copy with Japanese + English audio goes first when it is as good as the best one (release-rank.ts preferBoth) */
  bothAudio?: boolean;
  /** ids the hedged search and the ladder query by (never by name first) */
  ids?: { tvdbId?: number; tmdbId?: number; imdbId?: string; title?: string; year?: number; alt?: string[]; anime?: boolean; absolute?: number };
  /**
   * "Get another copy" (copy-swap.ts): the title has a file, named `from`, and only a copy made for its viewers and at most one resolution
   * step lower may replace it. `beforeGrab` takes the old file out once such a copy is known to be there; false = grab nothing.
   */
  swap?: { from: string; beforeGrab: () => Promise<boolean> };
  /** asked right before a grab: false = the arr started its own download meanwhile (a film Seerr handed to Radarr), grab nothing */
  stillWanted?: () => Promise<boolean>;
  /** when this search began (set by searchAndGrab): a grab the arr itself made since then means it is already downloading */
  startedAt?: number;
  /** when a person (or a retry) asked: a cancel after this moment ends the search (cancel-book.ts); unset = when the search began */
  askedAt?: number;
  /** failover (grab-follow.ts): only a grab after this moment counts as the arr's own new download (the failed one is older) */
  grabbedAfter?: number;
}

/** what release-market.ts needs of a request: the title's language, and the languages its viewers read (one picked for the title counts, unless it is the original) */
export const marketOf = (req: { lang?: PrefilterRequest['lang'] }): Market | undefined => {
  const l = req.lang;
  if (!l?.original) return undefined;
  const yours = l.yours?.length ? l.yours : ['en'];
  return { original: l.original, yours: l.want && langCode(l.want) !== langCode(l.original) ? [...yours, l.want] : yours };
};

/** may this copy replace the one here (PrefilterRequest.swap)? */
const fitsSwap = (req: PrefilterRequest, title: string): boolean => {
  if (!req.swap) return true;
  const m = marketOf(req);
  return title.trim().toLowerCase() !== req.swap.from.trim().toLowerCase() && !(m && madeForElsewhere(title, m)) && goodInstead(title, req.swap.from);
};
/** "Get another copy" runs in the background, and an anime search through Sonarr can take over a minute */
const SWAP_SEARCH_MS = 120_000;
/** the arr's answer as it would be without the file that is about to go: "existing file ..." is no reason to refuse a copy (pure) */
const asIfNoFile = (r: ArrRelease): ArrRelease => {
  const rejections = r.rejections?.filter((x) => !/^existing file/i.test(String(x)));
  if (!r.rejections?.length || rejections!.length === r.rejections.length) return r;
  return { ...r, rejections, ...(rejections!.length ? {} : { rejected: false, approved: true }) };
};

export type PrefilterOutcome = {
  /** the title was cancelled while this search ran: nothing was grabbed, and nothing else may search for it either */
  cancelled?: boolean;
  /** true: a release was grabbed (or, in dry mode, would have been) and the caller must NOT start the automatic search */
  handled: boolean;
  action: 'grabbed' | 'dry' | 'skipped' | 'fallback' | 'not-found' | 'ladder-running';
  /** how the release was chosen: the ledger's remembered release (pushed or picked), series reputation, or the dead-group filter */
  via?: 'ledger-push' | 'ledger-pick' | 'reputation' | 'filter';
  reason: string;
  picked?: { title: string; group: string; indexer: string; sizeMb: number; rank: number };
  dropped?: { count: number; groups: string[] };
  considered?: number;
  searchMs?: number;
  grabMs?: number;
  /** the pre-grab NNTP triage (release-triage.ts) */
  triage?: { ms: number; triaged: number; dead: number; unknown: number; pickedRank?: number };
  /** the grab came from resolve-ahead (no search at all) */
  resolved?: boolean;
  /** the fallback-ladder rungs that ran (search-ladder.ts) */
  rungs?: string[];
  /** the release came from a soft-rejected tier (size window / retention): said honestly on the Preparing screen */
  lowerQuality?: boolean;
};

export interface PrefilterDeps {
  fetchImpl?: typeof fetch;
  memory: DeadReleaseMemory;
  /** known-good / known-bad releases (release-ledger.ts); unset or disabled = the 24 h dead-group filter only */
  ledger?: ReleaseLedger;
  audit?: AuditSink;
  log?: (msg: string, detail?: Record<string, unknown>) => void;
  now?: () => number;
  /** pre-grab NNTP triage of the top candidates (release-triage.ts); unset / mode off = the choice is the arr's order, as in batch 6 */
  triage?: ReleaseTriage;
  /** the fallback ladder (search-ladder.ts); unset = the arr's interactive search only */
  ladder?: SearchLadderHook;
  /** items the ladder gave up on (search-ladder.ts) */
  notFound?: { note(key: string, rungs: string[]): unknown; forget(key: string): void };
  /** Settings > Can't get (catalog/gaps.ts): told when a search ends with nothing usable, and when one later finds a copy */
  gaps?: { notFound(req: PrefilterRequest, why: { cause?: 'indexer' | 'provider' | 'lq-only'; detail?: string }): void; found(req: PrefilterRequest): void };
  /** resolve-ahead (resolve-ahead.ts): verified releases found before Play was pressed, consumed once */
  resolved?: { take(key: string): TriageCandidate[] | undefined; pending?(key: string): Promise<unknown> | undefined };
  /** releases AltMount imported before, served by the BFF itself (local-nzb.ts): the ledger push needs no indexer and no arr history */
  localNzb?: { urlFor(release: string): Promise<string | null>; freshUrlFor?(sig: string): string | null; xml?(release: string): Promise<string | null> };
  /**
   * Every usenet indexer is unreachable, rate-limited or disabled right now (hedged-search.ts indexersDown): their names, else null.
   * An empty search then means "could not ask", not "not found", and the status says so.
   */
  indexersDown?: () => Promise<string[] | null>;
  /** some usenet indexers are out right now while others answer (hedged-search.ts indexersPaused): their names, else null */
  indexersPaused?: () => Promise<string[] | null>;
  /** was this Preparing key cancelled at or after `at`, and not asked for again since? (cancel-book.ts) */
  cancelledSince?: (noteKey: string, at: number) => boolean;
  /** a background ladder finished */
  onLadderDone?: (req: PrefilterRequest, out: PrefilterOutcome) => void;
  /** the arr's ranking for Prowlarr hits + more audio languages at equal quality (release-rank.ts); unset = the order as found */
  ranker?: Pick<ReleaseRanker, 'enabled' | 'rank' | 'preferLanguages'> & Partial<Pick<ReleaseRanker, 'preferBoth' | 'theatricalFirst'>>;
  /** hedged per-indexer search (hedged-search.ts): gets the arr search as a function it may race; unset = the arr's interactive search */
  search?: (req: PrefilterRequest, arrSearch: () => Promise<ArrRelease[]>) => Promise<ArrRelease[] | { list: ArrRelease[]; late?: Promise<ArrRelease[]> }>;
}

/** the part of the fallback ladder the pre-filter calls when the arr's own list gives nothing usable (search-ladder.ts implements it) */
export interface SearchLadderHook {
  readonly enabled: boolean;
  /** extra candidates (never grabbed by it): called in order of rungs until `accept` takes one */
  run(req: PrefilterRequest, ctx: { list: ArrRelease[]; tried: Set<string>; accept: (cands: TriageCandidate[], rung: string) => Promise<boolean>; startedAt?: number; /** a copy made for another country's viewers waits for one of ours */ waiting?: () => boolean; /** copies from outside the arr that it refused for their quality alone */ pushRefused?: () => ArrRelease[] }): Promise<{ found: boolean; rungs: string[]; ms: number }>;
}

const rejectionTexts = (r: { rejections?: unknown[] | null }): string[] => (r.rejections ?? []).map((x) => String(typeof x === 'string' ? x : (x as { reason?: string })?.reason ?? JSON.stringify(x)).slice(0, 160)).slice(0, 5);

const LEDGER_MS = 15 * 60_000;
const CANCELLED = 'cancelled while it searched';
/** the rung a not-found record carries when every indexer was down during the search (status-notify.ts words it differently) */
export const INDEXERS_DOWN_RUNG = 'indexers-down';
/** the triage shelf's key for a request: `movie:<tmdb>` / `tv:<tmdb>:<s>:<e>` (the resolve-ahead key), undefined when the title has no TMDB id */
export function shelfKeyOf(req: Pick<PrefilterRequest, 'kind' | 'resolveKey' | 'ids' | 'season' | 'episode'>): string | undefined {
  if (req.resolveKey) return req.resolveKey;
  const tmdb = req.ids?.tmdbId;
  if (!tmdb) return undefined;
  if (req.kind === 'radarr') return `movie:${tmdb}`;
  return req.season !== undefined && req.episode !== undefined ? `tv:${tmdb}:${req.season}:${req.episode}` : undefined;
}

/** every copy that was looked at (the normal pass and the deep scan) is gone from the provider: a takedown, not a missing title */
export const TAKEN_DOWN_RUNG = 'taken-down';
/** some indexers were out (daily limit, disabled) during the search: what the others listed may be gone, but that is not "taken down" */
export const INDEXERS_PAUSED_RUNG = 'indexers-paused';
/** copies were found, but their indexer refuses to hand them out (its daily download limit): neither "not found" nor "taken down" */
export const DOWNLOADS_REFUSED_RUNG = 'downloads-refused';
/** noted by the ladder when the search also found copies from known low-quality groups (skipped on purpose, never fetched) */
export const LQ_SKIPPED_RUNG = 'lq-skipped';
/** a copy was found and grabbed but failed to download / unpack, and nothing else usable is left (13 Dec 2026, The Terror: its one copy is
 *  a broken RAR set and the person was told "not found") */
export const COPIES_BROKEN_RUNG = 'copies-broken';
function pubMs(c: { publishDate?: string }): number {
  const t = c.publishDate ? Date.parse(c.publishDate) : NaN;
  return Number.isFinite(t) ? t : 0;
}

/** how long an unused scope's blocklist titles stay in memory */
const REFRESHED_KEEP_MS = 24 * 3600_000;

export class ReleasePrefilter {
  private fetchImpl: typeof fetch;
  private now: () => number;
  private refreshed = new Map<string, { at: number; titles: Set<string> }>();
  private ledger = new Map<string, { at: number; sigs: Set<string> }>();
  counters = { requests: 0, grabbed: 0, fallback: 0, skipped: 0, dropped: 0, notFound: 0, shared: 0 };

  constructor(readonly cfg: PrefilterConfig, private d: PrefilterDeps) {
    this.fetchImpl = d.fetchImpl ?? fetch;
    this.now = d.now ?? Date.now;
  }

  get enabled(): boolean {
    return this.cfg.mode !== 'off';
  }

  /**
   * The release that played fine for this item before, when its NZB is still stored here: the title, else null. Such an item needs no
   * search at all (the ledger push hands it back from the stored NZB), so resolve-ahead skips it and spends no indexer query on it.
   */
  async knownLocal(app: string, scope: string, season?: number, episode?: number): Promise<string | null> {
    const g = this.d.ledger?.enabled && this.cfg.mode === 'on' ? this.d.ledger.goodFor(app, scope, itemKeyOf(season, episode)) : undefined;
    if (!g || !this.d.localNzb) return null;
    // a film's stored copy below the top resolution does not stand in for the search (knownUsable), so it does not stop resolve-ahead either
    const minRes = this.cfg.knownMinRes ?? 0;
    const res = app === 'radarr' && minRes > 0 ? releaseRes({ title: g.title } as Parameters<typeof releaseRes>[0]) : 0;
    if (res > 0 && res < minRes) return null;
    return (await this.d.localNzb.urlFor(g.title).catch(() => null)) ? g.title : null;
  }

  /** the later-built parts (app.ts builds the NNTP client after the catalog): triage, hedged search, fallback ladder */
  attach(parts: Partial<Pick<PrefilterDeps, 'triage' | 'ladder' | 'search' | 'notFound' | 'onLadderDone' | 'resolved' | 'localNzb' | 'indexersDown' | 'indexersPaused' | 'ranker' | 'gaps' | 'cancelledSince'>>): void {
    Object.assign(this.d, parts);
  }

  get triage(): ReleaseTriage | undefined {
    return this.d.triage;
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
    return releaseSig(rel).some((s) => {
      if (l.sigs.has(s)) return true;
      const z = /^z:(\d+)$/.exec(s);
      return !!z && (l.sigs.has(`z:${Number(z[1]) - 1}`) || l.sigs.has(`z:${Number(z[1]) + 1}`));
    });
  }

  private thrownAt = new Map<string, number>();
  /** our own cancel threw this item's copy away: that copy may be taken again, and no grab before now counts as one on its way */
  forgetGrabs(itemKey: string): void {
    this.ledger.delete(itemKey);
    this.thrownAt.set(itemKey, this.now());
    if (this.thrownAt.size > 200) this.thrownAt.delete(this.thrownAt.keys().next().value as string);
  }

  /** cancelled while it searched ("Get another copy" is not a fetch a cancel is about) */
  private cancelled(req: PrefilterRequest): boolean {
    return !!req.noteKey && !req.swap && !!this.d.cancelledSince?.(req.noteKey, req.askedAt ?? req.startedAt ?? this.now());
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
    // a scope nobody asked about for a day is read again when it comes back, as after a restart
    for (const [k, v] of this.refreshed) if (this.now() - v.at > REFRESHED_KEEP_MS) this.refreshed.delete(k);
    return titles;
  }

  private ledgerSeen = new Map<string, number>();
  /** Sonarr / Radarr history → the ledger (imported = good, downloadFailed = bad); at most once per refresh interval per scope */
  private async ingestHistory(req: PrefilterRequest, ledger: ReleaseLedger, lscope: string): Promise<void> {
    const ck = `${req.app}|${lscope}|${req.kind === 'radarr' ? req.itemId : ''}`;
    if (this.now() - (this.ledgerSeen.get(ck) ?? 0) < this.cfg.refreshMs) return;
    for (const [k, at] of this.ledgerSeen) if (this.now() - at >= this.cfg.refreshMs) this.ledgerSeen.delete(k);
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
  /** how the last pushKnown went: 'local' = the stored NZB (no indexer), 'history' = the arr's own grab link */
  /**
   * May the release that played here before go straight back, with no search? Avatar Aang (12 Dec 2026): the stored copy from 34 days ago was
   * 1080p (4K copies existed) and had since been taken down (AltMount: 8/8 sampled articles 430); the blind push cost 13 s before the
   * failover found the 4K copy. A film's stored copy must be top resolution, and one older than knownRecheckMs is checked on the provider
   * first from the stored NZB (no indexer query). A dead one goes on the ledger as bad; an unknown answer (provider trouble) still pushes.
   */
  private async knownUsable(req: PrefilterRequest, known: { title: string; at: number }, ledger: ReleaseLedger, lscope: string, item: string): Promise<boolean> {
    const minRes = this.cfg.knownMinRes ?? 0;
    if (req.kind === 'radarr' && minRes > 0) {
      const res = releaseRes({ title: known.title } as Parameters<typeof releaseRes>[0]);
      if (res > 0 && res < minRes) {
        this.audit('release.ledger.skip', req.label, true, { app: req.app, title: known.title.slice(0, 140), why: `stored copy is ${res}p: the ${minRes}p-first search runs` });
        return false;
      }
    }
    const tri = this.d.triage?.enabled ? this.d.triage : undefined;
    if (!tri || !this.d.localNzb?.xml || this.now() - known.at < (this.cfg.knownRecheckMs ?? 0)) return true;
    const xml = await this.d.localNzb.xml(known.title).catch(() => null);
    if (!xml) return true; // not stored here: the history push re-uses the indexer link (the arr's import is the check)
    const r = await tri.triageOne({ sig: `local:${createHash('sha1').update(known.title.toLowerCase()).digest('hex').slice(0, 16)}`, guid: '', indexerId: 0, title: known.title, rank: -1, xml }, 'user').catch(() => undefined);
    if (r?.verdict !== 'dead') return true;
    ledger.markBad(req.app, lscope, item, known.title, 'verify');
    this.audit('release.ledger.skip', req.label, true, { app: req.app, title: known.title.slice(0, 140), why: `stored copy is gone from the provider: ${r.reason}`.slice(0, 200) });
    return false;
  }

  private async pushKnown(req: PrefilterRequest, title: string): Promise<false | 'local' | 'history'> {
    const push = async (downloadUrl: string, publishDate?: string | null): Promise<boolean> => {
      const res = await arrCall<(Partial<ArrRelease> & { rejected?: boolean; rejections?: unknown[] })[]>(this.fetchImpl, req.e, 'POST', '/api/v3/release/push', {}, { title, downloadUrl, protocol: 'usenet', publishDate: publishDate ?? new Date().toISOString() }, 20_000);
      const first = Array.isArray(res) ? res[0] : undefined;
      const ok = !!first && first.rejected !== true && first.approved !== false;
      // a refused push is the arr's word on why the known-good release cannot come back: on the record (9 Dec, Frieren, "Series is not monitored")
      if (!ok) this.audit('release.ledger.push-refused', req.label, false, { app: req.app, title: title.slice(0, 140), local: !downloadUrl.startsWith('http') || downloadUrl.includes('/api/hooks/nzb/'), rejections: rejectionTexts(first ?? {}) });
      return ok;
    };
    // 1. the NZB AltMount kept from the first import: works with every indexer down and after the arr forgot the item (re-added = new id, no history)
    try {
      const local = await this.d.localNzb?.urlFor(title);
      if (local && (await push(local))) return 'local';
    } catch { /* the history link below */ }
    // 2. the indexer link from the arr's own grab history
    try {
      const hist = req.kind === 'sonarr'
        ? await arrCall<{ records?: LedgerHistoryRow[] }>(this.fetchImpl, req.e, 'GET', '/api/v3/history', { page: 1, pageSize: 50, sortKey: 'date', sortDirection: 'descending', episodeId: req.itemId }, undefined, 8000).then((r) => r.records ?? [])
        : await arrCall<LedgerHistoryRow[]>(this.fetchImpl, req.e, 'GET', '/api/v3/history/movie', { movieId: req.itemId }, undefined, 8000);
      const g = (Array.isArray(hist) ? hist : []).find((h) => /^grabbed$/i.test(String(h.eventType)) && (h.sourceTitle ?? '').trim().toLowerCase() === title.toLowerCase() && h.data?.downloadUrl);
      if (!g?.data?.downloadUrl) return false;
      return (await push(g.data.downloadUrl, g.data.publishedDate)) ? 'history' : false;
    } catch {
      return false;
    }
  }

  /**
   * A pushed film can still be grabbed a second time by Radarr's own search-on-add (Seerr's add starts it; Radarr's queue does not know the
   * push yet when that search decides). 9 Dec, Spider-Verse: pushed 16:48:32, grabbed again by Search 16:48:38, AltMount kept two copies.
   * For 25 s after the push: cancel a MoviesSearch for this film that has not started, and drop every queue row after the first one
   * (removed from AltMount, never blocklisted: it is the same good release).
   */
  private async oneGrabAfterPush(req: PrefilterRequest): Promise<void> {
    const until = this.now() + 25_000;
    const sleep = (ms: number) => new Promise((r) => { const t = setTimeout(r, ms); t.unref?.(); });
    let cancelled = 0;
    let dropped = 0;
    for (let i = 0; i < 25 && this.now() < until; i++) {
      const cmds = await arrCall<{ id: number; name?: string; status?: string; body?: { movieIds?: number[] } }[]>(this.fetchImpl, req.e, 'GET', '/api/v3/command', {}, undefined, 5000).catch(() => []);
      for (const c of Array.isArray(cmds) ? cmds : []) {
        if (c.name === 'MoviesSearch' && c.status === 'queued' && c.body?.movieIds?.includes(req.itemId)) await arrCall(this.fetchImpl, req.e, 'DELETE', `/api/v3/command/${c.id}`, {}, undefined, 5000).then(() => cancelled++, () => undefined);
      }
      const q = await arrCall<{ records?: { id: number; movieId?: number }[] }>(this.fetchImpl, req.e, 'GET', '/api/v3/queue', { page: 1, pageSize: 20, movieIds: req.itemId }, undefined, 5000).catch(() => ({ records: [] }));
      const rows = (q.records ?? []).filter((r) => r.movieId === undefined || r.movieId === req.itemId).sort((a, b) => a.id - b.id);
      for (const r of rows.slice(1)) await arrCall(this.fetchImpl, req.e, 'DELETE', `/api/v3/queue/${r.id}`, { removeFromClient: true, blocklist: false, skipRedownload: true }, undefined, 5000).then(() => dropped++, () => undefined);
      await sleep(this.cfg.oneGrabPollMs ?? 1000);
    }
    if (cancelled || dropped) this.audit('release.ledger.one-grab', req.label, true, { app: req.app, cancelledSearches: cancelled, droppedGrabs: dropped });
  }

  /** the arr's own automatic search for one item, unless it already grabbed something since the request (public: the app owns film searches) */
  async autoSearch(req: PrefilterRequest): Promise<void> {
    if (await this.arrGrabbedSince({ ...req, startedAt: req.startedAt ?? this.now() })) return;
    await this.arrAutoSearch(req);
  }

  /** the arr's own automatic search for this one item (it grabs by its profile when anything turns up) */
  private async arrAutoSearch(req: PrefilterRequest): Promise<void> {
    if (this.cancelled(req)) return;
    if (req.stillWanted && !(await req.stillWanted())) return;
    const body = req.kind === 'sonarr' ? { name: 'EpisodeSearch', episodeIds: [req.itemId] } : { name: 'MoviesSearch', movieIds: [req.itemId] };
    await arrCall<unknown>(this.fetchImpl, req.e, 'POST', '/api/v3/command', {}, body, 10_000);
    this.audit('release.prefilter.arr-search', req.label, true, { app: req.app, why: 'ladder found nothing in its window; the arr keeps searching' });
  }

  /**
   * Did the arr grab a release for this item itself since this search began (its own search-on-add racing ours)? Seen 7 and 8 Dec:
   * Seerr's add made Radarr search, ours grabbed the same release 3 s later, and AltMount (which never dedupes) kept both as _1/_2 copies.
   * The arr's queue lags its grab (the download client is polled), its history does not. A grab older than the search (the one a heal is
   * replacing) does not count. Any read error = "no" (the old behaviour).
   */
  async arrGrabbedSince(req: PrefilterRequest): Promise<boolean> {
    if (req.startedAt === undefined) return false;
    // a failover search: the copy that just failed was grabbed moments ago and must not count as "the arr is already downloading"
    const since = Math.max(req.grabbedAfter ?? req.startedAt - 30_000, this.thrownAt.get(`${req.app}:${req.kind}:${req.itemId}`) ?? 0);
    try {
      const hist = req.kind === 'sonarr'
        ? await arrCall<{ records?: LedgerHistoryRow[] }>(this.fetchImpl, req.e, 'GET', '/api/v3/history', { page: 1, pageSize: 20, sortKey: 'date', sortDirection: 'descending', episodeId: req.itemId, eventType: 1 }, undefined, 5000).then((r) => r.records ?? [])
        : await arrCall<LedgerHistoryRow[]>(this.fetchImpl, req.e, 'GET', '/api/v3/history/movie', { movieId: req.itemId, eventType: 1 }, undefined, 5000);
      return (Array.isArray(hist) ? hist : []).some((h) => /^grabbed$/i.test(String(h.eventType)) && Date.parse(h.date ?? '') >= since && !this.grabbedBefore(`${req.app}:${req.kind}:${req.itemId}`, { guid: h.data?.guid ?? undefined, title: h.sourceTitle ?? undefined }));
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

  private reqs = new Map<string, PrefilterRequest>();
  private retrying = new Set<string>();
  /** run the search + ladder again for an item that was not found (the retry schedule, search-ladder.ts NotFoundBook); false when it is unknown or already running */
  /** the request a Preparing key belongs to (for following its grab), if this process saw it */
  requestOf(noteKey: string): Pick<PrefilterRequest, 'kind' | 'e' | 'itemId' | 'label'> | undefined {
    return this.reqs.get(noteKey);
  }

  /** the full request a Preparing key belongs to (the Spotnet re-post watch matches new listings against its names) */
  requestFull(noteKey: string): PrefilterRequest | undefined {
    return this.reqs.get(noteKey);
  }

  /** know a request without searching for it (a copy is already on its way): a failure of that copy can then fail over (failover / retry) */
  remember(req: PrefilterRequest): void {
    if (!req.noteKey) return;
    this.reqs.set(req.noteKey, req);
    if (this.reqs.size > 200) this.reqs.delete(this.reqs.keys().next().value as string);
  }

  retry(noteKey: string): boolean {
    const req = this.reqs.get(noteKey);
    if (!req || this.retrying.has(noteKey)) return false;
    this.retrying.add(noteKey);
    void this.searchAndGrab({ ...req, background: true, noRetryMark: true, askedAt: this.now() }).then((o) => { if (o.action !== 'ladder-running') this.d.onLadderDone?.(req, o); }).catch(() => undefined).finally(() => this.retrying.delete(noteKey));
    return true;
  }

  /**
   * The copy just grabbed for this item failed (grab-follow.ts): search again now and grab the next live copy. The failed one is on the arr's
   * blocklist by then, which the search drops. Not background: the answer is final. Nothing usable → the arr's own automatic search runs
   * once (it may know a release the hedged search did not get in time) and its grab is waited for.
   */
  /** sleep, replaceable in tests */
  wait: (ms: number) => Promise<void> = (ms) => new Promise((r) => setTimeout(r, ms));

  /** every usenet indexer is unreachable / over its limit right now (the takedown watch waits for them before searching again) */
  /** some indexer is paused right now (the watch re-searches a paused-indexer not-found as soon as none is) */
  async indexersPausedNow(): Promise<boolean> {
    const p = await this.d.indexersPaused?.().catch(() => null);
    return !!p?.length;
  }

  async indexersDownNow(): Promise<boolean> {
    const down = await this.d.indexersDown?.().catch(() => null);
    return !!down?.length;
  }

  async failover(noteKey: string): Promise<{ grabbed: boolean; reason: string }> {
    const req = this.reqs.get(noteKey);
    if (!req) return { grabbed: false, reason: 'request unknown (restarted?)' };
    const at = this.now();
    const again = { ...req, askedAt: at };
    const o = await this.searchAndGrab({ ...again, background: false, noRetryMark: true, startedAt: undefined, grabbedAfter: at });
    if (o.cancelled) return { grabbed: false, reason: o.reason };
    if (o.action === 'grabbed' || (o.action === 'skipped' && o.handled)) return { grabbed: true, reason: o.reason };
    // after a takedown (every copy triage saw is gone) the arr's own search would only grab one of the dead copies again
    if ((o.action === 'fallback' || o.action === 'not-found') && this.cfg.mode === 'on' && !o.rungs?.includes(TAKEN_DOWN_RUNG) && !o.rungs?.includes(COPIES_BROKEN_RUNG)) {
      // the arr's own automatic search, once: it may hold a release our search did not get in time. Wait for its grab (at most ~60 s)
      await this.arrAutoSearch(again).catch(() => undefined);
      for (let i = 0; i < 30; i++) {
        await this.wait(2_000);
        if (this.cancelled(again)) return { grabbed: false, reason: CANCELLED };
        if (await this.arrGrabbedSince({ ...req, startedAt: at, grabbedAfter: at })) return { grabbed: true, reason: `the arr's own search found one (${o.reason})` };
      }
    }
    return { grabbed: false, reason: o.reason };
  }

  /** the arr's interactive search for one item (its own ranking, profile and rejections applied) */
  async arrSearch(req: Pick<PrefilterRequest, 'kind' | 'e' | 'itemId' | 'swap'>): Promise<ArrRelease[]> {
    const r = await arrCall<ArrRelease[]>(this.fetchImpl, req.e, 'GET', '/api/v3/release', req.kind === 'sonarr' ? { episodeId: req.itemId } : { movieId: req.itemId }, undefined, req.swap ? Math.max(this.cfg.searchTimeoutMs, SWAP_SEARCH_MS) : this.cfg.searchTimeoutMs);
    const list = Array.isArray(r) ? r : [];
    return req.swap ? list.map(asIfNoFile) : list;
  }

  /**
   * Grab one candidate. A release from the arr's own search is taken from its interactive cache (POST /release, valid ~25 min); one found
   * outside it (hedged search, ladder) or after the cache expired goes through POST /release/push with its download URL, where the arr's
   * decision engine (profile, cutoff, blocklist, monitored) still decides: 'rejected' means nothing was grabbed.
   */
  async grabCandidate(req: PrefilterRequest, c: TriageCandidate, searchedAt?: number, onRefused?: (row: Partial<ArrRelease>) => void): Promise<'ok' | 'rejected' | 'error'> {
    const push = async (downloadUrl: string, size?: number): Promise<Partial<ArrRelease> | undefined> => {
      const res = await arrCall<Partial<ArrRelease>[]>(this.fetchImpl, req.e, 'POST', '/api/v3/release/push', {}, { title: c.title, downloadUrl, protocol: 'usenet', publishDate: c.publishDate ?? new Date().toISOString(), ...(c.indexer ? { indexer: c.indexer } : {}), ...(size ? { size } : {}) }, 20_000);
      return Array.isArray(res) ? res[0] : undefined;
    };
    const refused = (r: Partial<ArrRelease> | undefined): boolean => !!r && (r.rejected === true || r.approved === false);
    // the last resort takes a copy refused for its quality alone (open-profile.ts)
    const pushAnyway = async (downloadUrl: string, row: Partial<ArrRelease>, size?: number): Promise<boolean> => {
      const parent = req.kind === 'sonarr' ? req.seriesId : req.itemId;
      if (!c.anyQuality || !parent || !bestAvailable({ ...row, guid: c.guid, indexerId: c.indexerId, title: c.title, rejected: true, protocol: 'usenet' }, true)) return false;
      const r = await withOpenProfile(this.fetchImpl, req.e, req.kind, parent, row, async () => (await push(downloadUrl, size)) ?? {}, (from) => this.audit('release.prefilter.profile-stuck', req.label, false, { app: req.app, profile: from })).catch(() => undefined);
      const ok = !!r && !refused(r);
      this.audit('release.prefilter.any-quality', req.label, ok, { app: req.app, title: c.title.slice(0, 140), quality: row.quality?.quality?.name, ...(ok ? {} : { rejections: r ? rejectionTexts(r) : ['no profile here allows it'] }) });
      return ok;
    };
    // the NZB triage just downloaded goes to the arr from here: no second indexer download (3-10 s, 10 Dec). Rejected or failed: the usual way.
    // a copy whose verdict came from the cache has no NZB held: fetch it now (the download the arr would make anyway), repaired
    if (this.d.localNzb?.freshUrlFor && this.d.triage && this.d.triage.freshNzb(c.sig) === undefined) await this.d.triage.holdForGrab(c).catch(() => false);
    const local = this.d.triage?.freshNzb(c.sig) !== undefined ? this.d.localNzb?.freshUrlFor?.(c.sig) : null;
    if (local) {
      try {
        const row = await push(local, c.size);
        if (!row || !refused(row) || (await pushAnyway(local, row, c.size))) {
          this.audit('release.prefilter.local-handoff', req.label, true, { app: req.app, title: c.title.slice(0, 140) });
          return 'ok';
        }
      } catch { /* the usual way below */ }
    }
    const fresh = c.source !== 'prowlarr' && (searchedAt === undefined || this.now() - searchedAt < 25 * 60_000);
    if (fresh && c.guid) {
      try {
        await arrCall(this.fetchImpl, req.e, 'POST', '/api/v3/release', {}, { guid: c.guid, indexerId: c.indexerId }, 20_000);
        return 'ok';
      } catch { /* the cache entry is gone: push it */ }
    }
    if (!c.downloadUrl) return 'error';
    try {
      const row = await push(c.downloadUrl);
      if (row && refused(row) && !(await pushAnyway(c.downloadUrl, row))) {
        onRefused?.(row);
        return 'rejected';
      }
      return 'ok';
    } catch {
      return 'error';
    }
  }

  private facts = new Map<string, { original?: string; anime: boolean }>();

  /**
   * The title's original language, when the caller did not say it (the healer's replacement, a retry): asked of the arr once. Fails open: an
   * arr that doesn't answer leaves the order as it is.
   */
  private async withTitleFacts(req: PrefilterRequest): Promise<PrefilterRequest> {
    if (req.lang?.original || !req.e) return req;
    const id = req.kind === 'sonarr' ? req.seriesId : req.itemId;
    if (!id) return req;
    const key = `${req.app}:${id}`;
    let f = this.facts.get(key);
    if (!f) {
      const r = await arrCall<{ originalLanguage?: { name?: string }; seriesType?: string; genres?: string[] }>(this.fetchImpl, req.e, 'GET', `/api/v3/${req.kind === 'sonarr' ? 'series' : 'movie'}/${id}`, {}, undefined, 3_000).catch(() => undefined);
      if (!r || typeof r !== 'object') return req;
      f = { ...(r.originalLanguage?.name ? { original: r.originalLanguage.name } : {}), anime: isJapaneseAnime(r) };
      this.facts.set(key, f);
      if (this.facts.size > 500) this.facts.delete(this.facts.keys().next().value as string);
    }
    return { ...req, bothAudio: req.bothAudio ?? f.anime, ...(f.original ? { lang: { ...req.lang, original: f.original } } : {}) };
  }

  /**
   * Triage the ranked candidates (when enabled) and grab the first one that is there; at most 3 grab attempts. `sel` tells what the triage saw.
   * Nothing healthy and nothing unknown (every candidate is gone from the provider) grabs nothing: the caller goes on to the ladder.
   * `hold`: when the turn comes to a copy made for another country's viewers it is not grabbed; the list comes back as `elsewhere` and the
   * caller looks for one of ours first.
   */
  async chooseAndGrab(req: PrefilterRequest, itemKey: string, cands: TriageCandidate[], hold = false): Promise<{ grabbed?: { c: TriageCandidate; grabMs: number }; sel?: SelectResult; elsewhere?: TriageCandidate[]; /** pushed and refused by the arr, with its own reading of each */ refused?: ArrRelease[]; lastErr: string }> {
    if (this.cancelled(req)) return { lastErr: CANCELLED };
    const tri = this.d.triage?.enabled ? this.d.triage : undefined;
    req = await this.withTitleFacts(req);
    let order = cands;
    let sel: SelectResult | undefined;
    const shelfKey = shelfKeyOf(req);
    if (tri && shelfKey) {
      // copies of this title checked healthy earlier (resolve-ahead, Can't get re-check, an earlier round) that this list lacks: the arr's
      // own search may not see their indexer at all (14 Dec 2026, Clayface). Each goes at the end of its own resolution, so the arr's
      // ranking still decides within a resolution and a known-live copy is never passed over for a lower resolution or an unchecked one
      const known = tri.shelved(shelfKey).filter((k) => !cands.some((c) => c.sig === k.sig) && !this.grabbedBefore(itemKey, { guid: k.guid, title: k.title, size: k.size }));
      if (known.length) {
        const merged = [...cands];
        for (const k of known) {
          const r = titleRes(k.title);
          const at = merged.findIndex((c) => titleRes(c.title) < r);
          const pos = at < 0 ? merged.length : at;
          const rank = (merged[pos]?.rank ?? (merged.length ? merged[merged.length - 1]!.rank + 1 : 0)) - 0.5;
          merged.splice(pos, 0, { ...k, rank, source: 'prowlarr' });
        }
        cands = merged;
        this.audit('release.prefilter.shelf', req.label, true, { app: req.app, added: known.length, titles: known.slice(0, 4).map((k) => k.title.slice(0, 100)) });
      }
    }
    if (req.swap) {
      cands = cands.filter((c) => c.source === 'arr' && fitsSwap(req, c.title));
      if (!cands.length) return { lastErr: 'no copy that suits these viewers better' };
    }
    // every way a copy gets here (search, late answer, ladder, resolve-ahead, replacing a bad file) goes through this one place
    if (req.kind === 'radarr') {
      const kept = cands.filter((c) => !theatreCopy({ title: c.title }));
      if (kept.length < cands.length) this.audit('release.prefilter.theatre-copy', req.label, true, { app: req.app, dropped: cands.length - kept.length });
      if (!kept.length) return { lastErr: 'only cinema recordings' };
      cands = kept;
    }
    if (req.bothAudio) cands = await bothAudioFirst(this.d.ranker, req.kind, cands, req.lang);
    if (req.kind === 'radarr') cands = await theatricalFirst(this.d.ranker, cands);
    // copies packed for another country's viewers go behind the ones that can stand in for them (a French anime copy: 26 Dec 2026)
    const market = marketOf(req);
    cands = homeFirst(cands, market);
    order = cands;
    const holds = (c: TriageCandidate | undefined): boolean => hold && !!c && !!market && madeForElsewhere(c.title, market);
    if (holds(cands[0])) return { elsewhere: cands, lastErr: 'made for other viewers' };
    if (tri) {
      // copies from an indexer that is refusing NZB downloads right now (its cap: Usenet-Crawler 429, 12 Dec 2026) go last: the window spends
      // its slots on copies the arr can actually fetch, in the same rank order otherwise
      if (cands.some((c) => tri.refuses(c))) cands = [...cands.filter((c) => !tri.refuses(c)), ...cands.filter((c) => tri.refuses(c))];
      tri.book.put(itemKey, cands.slice(0, 12));
      try { sel = await tri.select(cands, { itemKey: req.label, consumer: req.consumer ?? 'user', ...(shelfKey ? { shelfKey } : {}) }); } catch { sel = undefined; }
      // a takedown: every candidate the normal pass looked at is gone. Look further down the list, newest upload first (re-posts come after
      // the DMCA notices), before calling it not found (Dune: Part Two, 10 Dec 2026: the live copy was the 41st of 61).
      // Also when nothing was healthy, some copies were dead and the rest only unknown (an indexer answering 429, a parked indexer, timeouts):
      // the unknowns are probably gone too, so look for a live one before grabbing one blind (14 Dec 2026, Clayface: 4 dead + 5 unknown in
      // each round, the deep scan never ran, 4 unchecked copies grabbed one after another, all taken down)
      if (sel && tri.cfg.mode === 'on' && !sel.pick && sel.deadCount > 0 && tri.cfg.deepMax > 0) {
        const seen = sel.results;
        const rest = cands.filter((c) => !seen.has(c.sig)).sort((a, b) => pubMs(b) - pubMs(a)).slice(0, tri.cfg.deepMax)
          // within the scanned set, higher resolution first (newest first within one resolution): the window then waits for a live 2160p
          // instead of racing it against a live 1080p, so the result never depends on which NZB download answered first
          .map((c, i) => ({ c, i, res: releaseRes({ title: c.title }) })).sort((a, b) => b.res - a.res || a.i - b.i).map((x) => x.c);
        if (rest.length) {
          const deep = await tri.select(rest, { itemKey: req.label, consumer: req.consumer ?? 'user', deep: true, ...(shelfKey ? { shelfKey } : {}) }).catch(() => undefined);
          if (deep) {
            for (const [k, v] of deep.results) seen.set(k, v);
            // the best healthy one in the candidates' own order (quality first), not in the newest-first scan order
            const pos = new Map(cands.map((c, i) => [c.sig, i]));
            const healthy = rest.filter((c) => deep.results.get(c.sig)?.verdict === 'healthy').sort((a, b) => pos.get(a.sig)! - pos.get(b.sig)!);
            const pick = healthy[0] ?? deep.pick;
            // nothing live found: the normal pass's unknown copy (best ranked) stays the fallback, else the deep scan's
            const fb = pick ? undefined : sel.fallback ?? deep.fallback;
            const { fallback: _f, ...base } = sel;
            void _f;
            sel = { ...base, ...(pick ? { pick } : {}), ...(fb ? { fallback: fb } : {}), triaged: sel.triaged + deep.triaged, deadCount: sel.deadCount + deep.deadCount, unknownCount: sel.unknownCount + deep.unknownCount, ms: sel.ms + deep.ms, allDead: !pick && !fb, deep: { scanned: deep.triaged, dead: deep.deadCount } };
            this.audit('release.prefilter.deep-scan', req.label, !!(pick ?? deep.fallback), { app: req.app, scanned: deep.triaged, dead: deep.deadCount, ...(pick ? { picked: pick.title.slice(0, 140), rank: pick.rank } : {}) });
          }
        }
      }
      if (sel && tri.cfg.mode === 'on') {
        // dead, or from an indexer that refuses NZB downloads: the arr's grab of it would fail with no failed-download event to move on from
        const dead = (c: TriageCandidate) => sel!.results.get(c.sig)?.verdict === 'dead' || sel!.results.get(c.sig)?.refused === true || tri.refuses(c);
        const first = sel.pick ?? sel.fallback;
        if (!first && sel.allDead) return { sel, lastErr: 'every candidate is gone from the provider' };
        order = first ? [first, ...cands.filter((c) => c !== first && !dead(c))] : cands.filter((c) => !dead(c));
        if (!order.length) return { sel, lastErr: 'every copy left sits on an indexer that refuses NZB downloads right now' };
      }
    }
    // a file that plays is given up only for a copy that was seen on Usenet
    if (req.swap && !(tri?.cfg.mode === 'on' && sel?.pick)) return { ...(sel ? { sel } : {}), lastErr: 'no copy could be checked' };
    let lastErr = '';
    const refused: ArrRelease[] = [];
    if (req.stillWanted && !(await req.stillWanted().catch(() => true))) return { ...(sel ? { sel } : {}), lastErr: 'superseded' };
    if (await this.arrGrabbedSince(req)) return { ...(sel ? { sel } : {}), lastErr: 'superseded' };
    let tries = 0;
    for (const c of order) {
      // a copy refused for its quality alone does not use up one of the 3 tries: another source of the same episode may be allowed
      if (tries >= 3 || tries + refused.length >= 6) break;
      if (holds(c)) return { ...(sel ? { sel } : {}), ...(refused.length ? { refused } : {}), elsewhere: cands, lastErr: 'made for other viewers' };
      // a copy the check never looked at is checked before it is grabbed, never grabbed blind (10 Dec 2026, Gladiator II: the takedown scan
      // verified a 1080p, its grab was refused, and an unchecked 2160p that turned out empty went next, costing a 38 s failover)
      if (tri && tri.cfg.mode === 'on' && sel && !sel.results.has(c.sig)) {
        const one = await tri.select([c], { itemKey: req.label, consumer: req.consumer ?? 'user', ...(shelfKey ? { shelfKey } : {}) }).catch(() => undefined);
        const v = one?.results.get(c.sig);
        if (v) sel.results.set(c.sig, v);
        if (v?.verdict === 'dead') { lastErr = 'gone from the provider'; tries++; continue; }
        if (v?.refused) { lastErr = 'its indexer refuses NZB downloads right now'; tries++; continue; }
      }
      // the last moment: the checks above take up to 40 s, and the person may have left since (1 Jan 2027, Dexter)
      if (this.cancelled(req)) return { ...(sel ? { sel } : {}), lastErr: CANCELLED };
      if (req.swap && !(await req.swap.beforeGrab().catch(() => false))) return { ...(sel ? { sel } : {}), lastErr: 'the old file stays' };
      const g0 = this.now();
      const r = await this.grabCandidate(req, c, undefined, (row) => {
        const full: ArrRelease = { ...row, guid: c.guid, indexerId: c.indexerId, indexer: c.indexer, title: c.title, size: c.size, protocol: 'usenet', downloadUrl: c.downloadUrl, publishDate: c.publishDate, rejected: true, source: 'prowlarr' };
        this.audit('release.prefilter.push-refused', req.label, false, { app: req.app, title: c.title.slice(0, 140), rejections: rejectionTexts(row) });
        if (bestAvailable(full, true)) refused.push(full);
        else tries++;
      });
      if (r !== 'ok') {
        if (r === 'error') tries++;
        lastErr = r === 'rejected' ? 'the arr rejected it' : 'grab refused';
        continue;
      }
      this.noteGrab(itemKey, { guid: c.guid, title: c.title, size: c.size });
      this.counters.grabbed++;
      return { grabbed: { c, grabMs: this.now() - g0 }, ...(sel ? { sel } : {}), lastErr };
    }
    return { ...(sel ? { sel } : {}), ...(refused.length ? { refused } : {}), lastErr };
  }

  /** another copy from the last search is known, not tried yet and not dead: a file can be given up without losing the title */
  hasSpare(app: string, kind: 'radarr' | 'sonarr', itemId: number): boolean {
    const tri = this.d.triage?.enabled ? this.d.triage : undefined;
    const itemKey = `${app}:${kind}:${itemId}`;
    return !!tri && tri.book.get(itemKey).some((c) => !this.grabbedBefore(itemKey, { guid: c.guid, title: c.title, size: c.size }) && tri.verdictOf(c.sig)?.verdict !== 'dead');
  }

  /**
   * Replace a file that just proved bad (first-fault fast replace / the healer's re-search): the verified candidates of the earlier search are
   * still in the candidate book, so the next healthy one is grabbed with no search at all; only when none is left does the normal search
   * (hedged, triaged, ladder) run. The release that failed was blocklisted first, so the arr's decision engine refuses it by itself.
   */
  async replaceNext(req: PrefilterRequest): Promise<{ handled: boolean; via: 'book' | 'search' | 'none'; reason: string }> {
    if (!this.enabled || this.cfg.mode !== 'on') return { handled: false, via: 'none', reason: 'RELEASE_PREFILTER is not on' };
    const itemKey = `${req.app}:${req.kind}:${req.itemId}`;
    const tri = this.d.triage?.enabled ? this.d.triage : undefined;
    const r0 = { ...req, consumer: req.consumer ?? 'heal', noRetryMark: true } as PrefilterRequest;
    try {
      if (tri) {
        const blocklisted = await this.refresh(r0, true).catch(() => new Set<string>());
        const cands = tri.book.get(itemKey).filter((c) => !blocklisted.has(c.title.toLowerCase()) && !this.grabbedBefore(itemKey, { guid: c.guid, title: c.title, size: c.size }) && tri.verdictOf(c.sig)?.verdict !== 'dead');
        if (cands.length) {
          const r = await this.chooseAndGrab(r0, itemKey, cands, true);
          if (r.grabbed) {
            this.audit('release.prefilter.replace', req.label, true, { app: req.app, via: 'book', picked: { title: r.grabbed.c.title.slice(0, 140), rank: r.grabbed.c.rank }, grabMs: r.grabbed.grabMs });
            return { handled: true, via: 'book', reason: 'the next verified release from the earlier search' };
          }
        }
      }
      const out = await this.searchAndGrab(r0);
      return { handled: out.handled && out.action === 'grabbed', via: 'search', reason: out.reason };
    } catch (e) {
      return { handled: false, via: 'none', reason: String((e as Error).message).slice(0, 100) };
    }
  }

  /**
   * The search for one item. `handled: true` → a release was grabbed (or would have been: dry) and the caller must not search;
   * `handled: false` → run the normal automatic search (reason says why).
   */
  /** searches in flight per item: a second ask while one runs shares it (12 Dec 2026, stress test: two Play presses / Play + the Researcher
   *  at once each picked and grabbed a copy; live, Shoplifters ran twice and only Radarr's queue check kept the second from grabbing) */
  private inflight = new Map<string, Promise<PrefilterOutcome>>();

  searchAndGrab(req: PrefilterRequest): Promise<PrefilterOutcome> {
    const key = `${req.app}:${req.kind}:${req.seriesId ?? ''}:${req.itemId}:${req.season ?? ''}:${req.episode ?? ''}`;
    const running = this.inflight.get(key);
    if (running) {
      this.counters.shared++;
      // cancelled, then asked for again after that search had already stopped: it searches anew
      return running.then((o) => (o.cancelled && !this.cancelled({ ...req, askedAt: req.askedAt ?? this.now() }) ? this.searchAndGrab(req) : o));
    }
    const p = this.searchAndGrabNow(req).finally(() => { if (this.inflight.get(key) === p) this.inflight.delete(key); });
    this.inflight.set(key, p);
    return p;
  }

  private async searchAndGrabNow(req: PrefilterRequest): Promise<PrefilterOutcome> {
    this.counters.requests++;
    const askedAt = req.askedAt ?? req.startedAt ?? this.now();
    req = { ...(this.enabled ? await this.withTitleFacts(req) : req), startedAt: req.startedAt ?? this.now(), askedAt };
    const market = marketOf(req);
    const away = (title: string | null | undefined): boolean => !!market && madeForElsewhere(title, market);
    if (req.noteKey) {
      this.reqs.set(req.noteKey, req);
      if (this.reqs.size > 200) this.reqs.delete(this.reqs.keys().next().value as string);
    }
    const skip = (action: 'skipped' | 'fallback', reason: string, extra: Partial<PrefilterOutcome> = {}): PrefilterOutcome => {
      this.counters[action === 'skipped' ? 'skipped' : 'fallback']++;
      this.audit(action === 'skipped' ? 'release.prefilter.skip' : 'release.prefilter.fallback', req.label, action === 'skipped', { app: req.app, reason, ...extra });
      return { handled: false, action, reason, ...extra };
    };
    if (!this.enabled) return { handled: false, action: 'skipped', reason: 'RELEASE_PREFILTER=off' };
    // handled: the caller must not start the arr's own search for it instead
    const stopped = (): PrefilterOutcome => ({ ...skip('skipped', CANCELLED), handled: true, cancelled: true });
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
      // (a copy made for another country's viewers is not simply taken again: the search below looks for a better one first)
      if (known && !req.swap && !away(known.title) && !blocklisted.has(known.title.toLowerCase()) && !this.d.memory.match(req.app, scope, known.title) && !this.grabbedBefore(itemKey0, { title: known.title, size: known.size }) && this.cfg.mode === 'on' && !this.cancelled(req) && (await this.knownUsable(req, known, ledger!, lscope!, item)) && !(await this.arrGrabbedSince(req))) {
        const pushed = await this.pushKnown(req, known.title);
        if (pushed && req.kind === 'radarr') void this.oneGrabAfterPush(req).catch(() => undefined);
        if (pushed) {
          this.noteGrab(itemKey0, { guid: '', title: known.title, size: known.size });
          this.counters.grabbed++;
          this.audit('release.ledger.push', req.label, true, { app: req.app, title: known.title.slice(0, 140), group: known.group, verified: !!known.verified, ageDays: Math.round((this.now() - known.at) / 86_400_000), from: pushed });
          return { handled: true, action: 'grabbed', via: 'ledger-push', reason: pushed === 'local' ? 'this item imported before: its stored NZB was handed back to the arr (no indexer needed)' : 'this item imported before: the same release was pushed back to the arr', picked: { title: known.title.slice(0, 140), group: known.group, indexer: known.indexer ?? '', sizeMb: Math.round((known.size ?? 0) / 1_048_576), rank: -1 } };
        }
      }
      const dead = new Set([...this.d.memory.deadGroups(req.app, scope), ...(ledger && lscope ? ledger.distrustedGroups(req.app, lscope) : [])]);
      const trusted = ledger && lscope ? ledger.trustedGroups(req.app, lscope) : new Map<string, number>();
      const tri = this.d.triage?.enabled ? this.d.triage : undefined;
      const ladder = this.d.ladder?.enabled ? this.d.ladder : undefined;
      // nothing known to be dead, trusted or good, no triage, no ladder: the arr's automatic search is exactly as good, and costs no second round trip
      if (!dead.size && !trusted.size && !known && !tri && !ladder) return skip('skipped', 'no dead release groups known');

      const t0 = this.now();
      // the interactive search, started at most once: either after the resolve below answered, or alongside it once it has run
      // resolveHeadStartMs without an answer (Beetlejuice Beetlejuice, 10 Dec 2026: an 8 s dead wait for a resolve that then found nothing)
      let searchP: Promise<ArrRelease[] | { list: ArrRelease[]; late?: Promise<ArrRelease[]> }> | undefined;
      let searchT0 = 0;
      const startSearch = () => {
        if (!searchP) {
          searchT0 = this.now();
          // the interactive search spends indexer queries: counted for the shared budget, never refused (a person is waiting)
          const tk = sharedIndexerBudget().take(req.consumer ?? 'user');
          if (req.consumer === 'heal' && !tk.ok) searchP = Promise.reject(new Error('heal-budget'));
          // a swap reads the arr's own list only: its copies can always be grabbed, a pushed one may be refused after the old file is out
          else searchP = this.d.search && !req.swap ? this.d.search(req, () => this.arrSearch(req)) : this.arrSearch(req);
          searchP.catch(() => undefined);
        }
        return searchP;
      };
      // resolve-ahead found and verified a release before Play was pressed: grab it now (the arr's decision engine still decides); if that fails the normal search follows
      if (req.resolveKey && this.d.resolved && this.cfg.mode === 'on') {
        // a resolve started when Play was pressed (or the title opened) is still searching: wait for it instead of asking the same indexers
        // again; it is capped, and nothing found means the normal search below
        const running = this.d.resolved.pending?.(req.resolveKey);
        if (running) {
          const w0 = this.now();
          const sleep = (ms: number) => new Promise<void>((r) => { const t = setTimeout(r, ms); t.unref?.(); });
          const cap = this.cfg.resolveWaitMs ?? 8_000;
          const head = Math.min(cap, this.cfg.resolveHeadStartMs ?? 1_500);
          let answered = false;
          const ran = running.then(() => { answered = true; }, () => { answered = true; });
          await Promise.race([ran, sleep(head)]);
          if (!answered && cap > head) {
            // still searching: our own search starts now and the resolve keeps its chance until our list is in (or the cap)
            const own = startSearch().then(() => undefined, () => undefined);
            await Promise.race([ran, own, sleep(cap - head)]);
          }
          this.audit('release.prefilter.resolve-wait', req.label, true, { app: req.app, waitedMs: this.now() - w0, answered, ownSearch: !!searchP });
        }
        const pre = this.d.resolved.take(req.resolveKey);
        if (pre?.length && !pre.every((c) => away(c.title))) {
          const ik = `${req.app}:${req.kind}:${req.itemId}`;
          const r = await this.chooseAndGrab(req, ik, pre, !!ladder);
          if (r.grabbed) {
            this.d.notFound?.forget(req.noteKey ?? ik);
            const c = r.grabbed.c;
            this.audit('release.prefilter.grab', req.label, true, { app: req.app, via: 'resolved', picked: { title: c.title.slice(0, 140), rank: c.rank }, grabMs: r.grabbed.grabMs });
            return { handled: true, action: 'grabbed', via: 'filter', resolved: true, reason: 'the release was found and verified before Play was pressed', picked: { title: c.title.slice(0, 140), group: c.group ?? releaseGroupOf(c.title), indexer: c.indexer ?? String(c.indexerId), sizeMb: Math.round((c.size ?? 0) / 1_048_576), rank: c.rank }, considered: pre.length, searchMs: 0, grabMs: r.grabbed.grabMs };
          }
        }
      }
      if (this.cancelled(req)) return stopped();
      let list: ArrRelease[];
      let lateArr: Promise<ArrRelease[]> | undefined;
      try {
        const got = await startSearch();
        if (Array.isArray(got)) list = got;
        else { list = got.list; lateArr = got.late; }
      } catch (err) {
        if ((err as Error)?.message === 'heal-budget') return skip('fallback', 'the heal share of the indexer budget is spent');
        return skip('fallback', `interactive search failed: ${String(err).slice(0, 100)}`, { searchMs: this.now() - searchT0 });
      }
      const searchMs = this.now() - searchT0;
      // cinema recordings leave here, where the arr's own name for the source (CAM, TELESYNC) is still known: a title alone may not say it
      // and for a special, the pieces of it that were posted under its number (specials.ts)
      const usable = (rows: ArrRelease[]): ArrRelease[] => (req.kind === 'radarr' ? rows.filter((r) => !theatreCopy(r)) : req.season === 0 ? withoutPieces(rows) : rows);
      list = usable(list);
      lateArr = lateArr?.then(usable);
      // hits found through Prowlarr never saw the quality profile: put them in the arr's own order (release-rank.ts) before anything is chosen
      const ranker = this.d.ranker?.enabled ? this.d.ranker : undefined;
      let langPromoted: string | undefined;
      const fromProwlarr = list.length > 1 && list.every((r) => r.source === 'prowlarr');
      if (ranker && fromProwlarr) {
        const rr = await ranker.rank(req.kind, list, { anime: req.ids?.anime, lang: req.lang }).catch(() => undefined);
        if (rr) { list = rr.list; langPromoted = rr.promoted; }
      }
      const itemKey = `${req.app}:${req.kind}:${req.itemId}`;
      const dropped: string[] = [];
      let droppedN = 0;
      const filterList = (src: ArrRelease[]): { r: ArrRelease; rank: number }[] => {
        const out: { r: ArrRelease; rank: number }[] = [];
        src.forEach((r, rank) => {
          if (!r?.guid || typeof r.indexerId !== 'number') return;
          // the quality profile, cutoff, language and blocklist stay Sonarr's call: a release its decision engine rejects is never grabbed
          if ((r.rejected === true || r.approved === false || r.downloadAllowed === false)) return;
          if (String(r.protocol ?? '').toLowerCase() !== 'usenet') return;
          if (req.kind === 'sonarr' && r.fullSeason) return;
          const title = (r.title ?? '').trim();
          if (title && blocklisted.has(title.toLowerCase())) return;
          if (this.grabbedBefore(itemKey, r)) return;
          // subtitles burned into the picture are never wanted (Radarr refuses them by default; Sonarr does not look)
          if (hardcodedSubs(title)) {
            droppedN++;
            if (!dropped.includes('hardcoded-subs')) dropped.push('hardcoded-subs');
            return;
          }
          const g = this.d.memory.match(req.app, scope, title, r.releaseGroup) ?? (dead.has(releaseGroupOf(title, r.releaseGroup)) ? releaseGroupOf(title, r.releaseGroup) : undefined) ?? (ledger && lscope && ledger.isBad(req.app, lscope, title) ? 'known-bad-release' : undefined);
          if (g) {
            droppedN++;
            if (!dropped.includes(g)) dropped.push(g);
            return;
          }
          out.push({ r, rank });
        });
        return out;
      };
      // the takedown fallback (Edison, 10 Dec 2026): a Dolby Vision copy without HDR fallback, which the profile rejects only for that format,
      // goes right after the last copy of its resolution. It is grabbed only when every copy as good or better is gone (triage), and before
      // a lower resolution; TVs without Dolby Vision get the picture converted
      const withDvRescue = (cands: { r: ArrRelease; rank: number }[], src: ArrRelease[]): void => {
        if (this.cfg.dvOnly === false || !src.some((r) => r.rejected === true)) return;
        for (const [rank, r] of src.entries()) {
          if (!r.guid || typeof r.indexerId !== 'number' || !dvOnlyRescue(r, src)) continue;
          if (blocklisted.has((r.title ?? '').trim().toLowerCase()) || this.grabbedBefore(itemKey, r)) continue;
          const rx = releaseRes(r);
          const at = cands.findIndex((c) => releaseRes(c.r) < rx);
          cands.splice(at < 0 ? cands.length : at, 0, { r, rank });
        }
      };
      const candidates = filterList(list);
      // the arr's own list: its order stands, except that more audio languages go first when picture and sound are equal or better
      if (ranker && !fromProwlarr && candidates.length > 1) {
        const pr = await ranker.preferLanguages(req.kind, candidates.map((c) => c.r), { anime: req.ids?.anime, lang: req.lang }).catch(() => undefined);
        if (pr?.promoted) {
          const pos = new Map(pr.list.map((r, i) => [r, i]));
          candidates.sort((a, b) => pos.get(a.r)! - pos.get(b.r)!);
          langPromoted = pr.promoted;
        }
      }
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
      withDvRescue(candidates, list);
      this.counters.dropped += droppedN;
      const dropInfo = { count: droppedN, groups: dropped };
      const tried = new Set<string>();
      const pickedOf = (c: TriageCandidate) => ({ title: c.title.slice(0, 140), group: c.group ?? releaseGroupOf(c.title), indexer: c.indexer ?? String(c.indexerId), sizeMb: Math.round((c.size ?? 0) / 1_048_576), rank: c.rank });
      const toCand = (x: { r: ArrRelease; rank: number }): TriageCandidate => ({ sig: triageSig(x.r), guid: x.r.guid, indexerId: x.r.indexerId, title: (x.r.title ?? '').trim(), size: x.r.size, downloadUrl: x.r.downloadUrl, rank: x.rank, source: x.r.source === 'prowlarr' ? 'prowlarr' : 'arr', publishDate: x.r.publishDate, group: releaseGroupOf(x.r.title, x.r.releaseGroup), indexer: x.r.indexer ?? undefined });

      if (this.cfg.mode === 'dry') {
        const c = candidates[0];
        if (!c) return skip('fallback', list.length ? 'no usable release left after the filter' : 'interactive search found nothing', { considered: list.length, dropped: dropInfo, searchMs });
        const picked = pickedOf(toCand(c));
        this.audit('release.prefilter.dry', req.label, true, { app: req.app, picked, dropped: dropInfo, considered: list.length, searchMs });
        return { handled: false, action: 'dry', reason: 'dry run: the automatic search runs', picked, dropped: dropInfo, considered: list.length, searchMs };
      }

      let triInfo: PrefilterOutcome['triage'];
      let rungs: string[] | undefined;
      const st: { won?: { c: TriageCandidate; grabMs: number }; superseded?: boolean } = {};
      let broken = 0;
      // copies made for another country's viewers are kept back while the slower indexers and the ladder are asked for one of ours; they are
      // taken when there is none. Every list goes through here, the ladder's too (27 Dec 2026, Naruto Shippuden 74: a French copy that
      // one step found by name was taken before the later steps could offer another)
      let held: TriageCandidate[] = [];
      const heldRung = new Map<string, string>();
      const pushRefused: ArrRelease[] = [];
      /** the indexers that listed copies here and refused to hand them out */
      const refusing = new Set<string>();
      const keepBack = (cs: TriageCandidate[], rung?: string): void => {
        const have = new Set(held.map((c) => c.sig));
        const add = cs.filter((c) => !have.has(c.sig));
        held = [...held, ...add];
        if (rung) for (const c of add) heldRung.set(c.sig, rung);
      };
      const attempt = async (cands: TriageCandidate[], o: { rung?: string; last?: boolean } = {}): Promise<{ c: TriageCandidate; grabMs: number } | undefined> => {
        const hold = !!ladder && !o.last;
        const r = await this.chooseAndGrab(req, itemKey, cands, hold);
        // "dead" without missing articles (junk first volume, executable, a declared gap): the copy is damaged, not taken down
        if (r.sel) { const brokenNow = [...r.sel.results.values()].filter((x) => x.verdict === 'dead' && !/are missing/.test(x.reason)).length; broken += brokenNow; triInfo = { ms: (triInfo?.ms ?? 0) + r.sel.ms, triaged: (triInfo?.triaged ?? 0) + r.sel.triaged, dead: (triInfo?.dead ?? 0) + r.sel.deadCount, unknown: (triInfo?.unknown ?? 0) + r.sel.unknownCount, ...(r.sel.pick ? { pickedRank: r.sel.pick.rank } : {}) }; }
        for (const c of cands) tried.add(c.sig);
        if (r.sel) for (const c of cands) if (r.sel.results.get(c.sig)?.refused || (!r.sel.results.has(c.sig) && this.d.triage?.refuses(c))) refusing.add(c.indexer ?? String(c.indexerId));
        if (r.elsewhere) keepBack(r.elsewhere, o.rung);
        if (r.refused) pushRefused.push(...r.refused);
        if (r.grabbed) st.won = r.grabbed;
        if (r.lastErr === 'superseded' || r.lastErr === CANCELLED) st.superseded = true;
        return r.grabbed;
      };
      const waiting = (): boolean => held.some((h) => away(h.title));
      const standsIn = (title: string): boolean => !waiting() || (!away(title) && held.every((h) => !away(h.title) || goodInstead(title, h.title)));
      const first = candidates.map(toCand);
      const refused: ArrRelease[] = [];
      if (first.length) await attempt(first);
      // the arr's own answer arrived after the hedge's deadline: it is the fallback when the hedged hits gave nothing
      if (!st.won && lateArr && !st.superseded) {
        const more = await lateArr.catch(() => [] as ArrRelease[]);
        const left = more.filter((r) => !tried.has(triageSig(r)));
        const fresh = filterList(left);
        withDvRescue(fresh, left);
        const late = fresh.map(toCand);
        if (late.length) {
          // in with the ones held: chooseAndGrab puts them in order, ours first
          const all = [...held, ...late];
          held = [];
          await attempt(all);
        }
        // what the arr refused stays open for the ladder, which knows the reason (its last step takes a copy refused for its quality alone);
        // the same copy found by the indexers first was pushed and refused without one (Naruto Shippuden, 26 Dec 2026: "not found")
        for (const r of more) {
          if (r.rejected === true) { tried.delete(triageSig(r)); refused.push(r); } else tried.add(triageSig(r));
        }
      }
      let usedRung: string | undefined;
      const refusedSigs = new Set(refused.map(triageSig));
      const nfKey = req.noteKey ?? `${req.app}:${req.kind}:${req.itemId}`;
      const isTakenDown = (): boolean => !!triInfo && triInfo.dead > 0 && triInfo.unknown === 0;
      const notFoundOutcome = (lr: { rungs: string[]; ms: number }, down?: string[] | null, paused?: string[] | null): PrefilterOutcome => {
        this.counters.notFound++;
        // every indexer was down: nothing was really searched; the status tells the person that, not "not found" (9 Dec, Wildwood)
        // every copy triage looked at was gone (none unknown): a takedown. The status says so and the watch keeps looking for a re-post
        const takenDown = !down?.length && isTakenDown();
        // every dead copy was damaged rather than gone: "damaged", never "taken down" (13 Dec 2026, Burning's junk first volume)
        const allBroken = takenDown && broken >= (triInfo?.dead ?? 0);
        const base = down?.length ? [...lr.rungs, INDEXERS_DOWN_RUNG] : allBroken ? [...lr.rungs, COPIES_BROKEN_RUNG] : takenDown ? [...lr.rungs, TAKEN_DOWN_RUNG] : lr.rungs;
        // an indexer was out: the status says so (not "taken down") and the watch searches again as soon as it is back
        const withPaused = !down?.length && paused?.length ? [...base, INDEXERS_PAUSED_RUNG] : base;
        // copies are listed but could not be fetched: the status says that, and the watch asks again once the limit can have lifted
        // (30 Dec 2026: an account with a few free downloads a day said "Not found on your indexers" for a show with 18 listed copies)
        const rungsNoted = !down?.length && refusing.size ? [...withPaused, DOWNLOADS_REFUSED_RUNG] : withPaused;
        // (a title that has a file and only looked for a better one is not missing)
        if (!req.swap) this.d.notFound?.note(nfKey, rungsNoted);
        if (!down?.length && !req.swap) {
          // why, as far as this search can tell: nothing listed (indexer), every copy gone (provider), only low-quality groups left
          const lq = rungsNoted.includes(LQ_SKIPPED_RUNG);
          const why: { cause?: 'indexer' | 'provider' | 'lq-only'; detail?: string } = paused?.length ? {} : allBroken
            ? { cause: 'provider', detail: `${triInfo?.dead ?? 0} ${triInfo?.dead === 1 ? 'copy' : 'copies'} listed, all damaged` }
            : takenDown
            ? lq ? { cause: 'lq-only', detail: 'Every good copy was taken down; only low-quality copies are left' } : { cause: 'provider', detail: `${triInfo?.dead ?? 0} ${triInfo?.dead === 1 ? 'copy' : 'copies'} listed, all taken down` }
            : !list.length && !triInfo ? { cause: 'indexer', detail: 'No indexer lists a copy' } : lq && !triInfo ? { cause: 'lq-only', detail: 'Only low-quality copies are listed' } : {};
          try { this.d.gaps?.notFound(req, why); } catch { /* best effort */ }
        }
        this.audit('release.prefilter.not-found', req.label, false, { app: req.app, considered: list.length, rungs: rungsNoted, ladderMs: lr.ms, searchMs, afterMs: this.now() - t0, ...(down?.length ? { indexersDown: down } : {}), ...(paused?.length ? { indexersPaused: paused } : {}), ...(refusing.size ? { downloadsRefused: [...refusing] } : {}) });
        return { handled: true, action: 'not-found', reason: down?.length ? `every indexer is unreachable right now (${down.join(', ')})` : `nothing usable after ${lr.rungs.length} search step(s) in ${Math.round((this.now() - t0) / 100) / 10} s`, considered: list.length, dropped: dropInfo, searchMs, rungs: rungsNoted, ...(triInfo ? { triage: triInfo } : {}) };
      };
      const grabbedOutcome = (): PrefilterOutcome => {
        const won = st.won!;
        const picked = pickedOf(won.c);
        const viaTri = triInfo && triInfo.pickedRank !== undefined;
        this.d.notFound?.forget(nfKey);
        try { this.d.gaps?.found(req); } catch { /* best effort */ }
        const o: PrefilterOutcome = {
          handled: true,
          action: 'grabbed',
          reason: usedRung ? `found by the fallback ladder (${usedRung})` : viaTri && triInfo!.dead ? `skipped ${triInfo!.dead} release(s) the provider no longer has, picked a verified one` : via === 'ledger-pick' ? 'the release that imported for this item before' : via === 'reputation' ? 'a release group that imported fine for other episodes of this series' : droppedN ? `skipped ${droppedN} release(s) of dead group(s) ${dropped.join(', ')}` : viaTri ? 'best release by Sonarr\'s ranking, verified on the provider' : 'best release by Sonarr\'s ranking',
          ...(via ? { via } : {}),
          picked,
          dropped: dropInfo,
          considered: list.length,
          searchMs,
          grabMs: won.grabMs,
          ...(triInfo ? { triage: triInfo } : {}),
          ...(usedRung ? { rungs: [...(rungs ?? []), usedRung], lowerQuality: usedRung === 'soft-rejected' || usedRung === 'best-available' } : {}),
        };
        this.audit('release.prefilter.grab', req.label, true, { app: req.app, via, picked, dropped: dropInfo, considered: list.length, searchMs, grabMs: o.grabMs, triage: triInfo, rungs: o.rungs, ...(langPromoted ? { langPromoted, langWon: langPromoted === won.c.title.slice(0, 140) } : {}) });
        return o;
      };
      if (!st.won && ladder && !st.superseded) {
        const runLadder = async (): Promise<PrefilterOutcome> => {
          const lr = await ladder.run(req, {
            list: refused.length ? [...list.filter((r) => !refusedSigs.has(triageSig(r))), ...refused] : list,
            tried,
            startedAt: t0,
            waiting,
            pushRefused: () => pushRefused,
            accept: async (cands, rung) => {
              // the blocklist, dead groups and "already grabbed" apply to ladder finds too
              const usable = cands.filter((c) => !blocklisted.has(c.title.toLowerCase()) && !this.grabbedBefore(itemKey, { guid: c.guid, title: c.title, size: c.size }) && !this.d.memory.match(req.app, scope, c.title) && !(ledger && lscope && ledger.isBad(req.app, lscope, c.title)));
              // what cannot stand in for a copy that waits, waits with it: it is there when that one turns out to be gone
              const ok = usable.filter((c) => standsIn(c.title));
              keepBack(usable.filter((c) => !ok.includes(c)), rung);
              if (!ok.length) return false;
              const g = await attempt(ok.map((c, k) => ({ ...c, rank: k })), { rung });
              if (g) usedRung = rung;
              return !!g;
            },
          });
          rungs = lr.rungs;
          if (lr.found && st.won) return grabbedOutcome();
          if (held.length && !st.superseded) {
            // several steps added to it: the better picture first (1080p and 2160p keep the arr's order, an anime 2160p is often an upscale)
            const step = (c: TriageCandidate): number => Math.min(2, resStep(c.title));
            const all = [...held].sort((a, b) => step(b) - step(a));
            held = [];
            this.audit('release.prefilter.only-elsewhere', req.label, true, { app: req.app, copies: all.length, rungs: lr.rungs, titles: all.slice(0, 4).map((c) => c.title.slice(0, 100)) });
            const g = await attempt(all.map((c) => ({ ...c, anyQuality: true })), { last: true });
            if (g) { usedRung = heldRung.get(g.c.sig); return grabbedOutcome(); }
          }
          if (this.cancelled(req)) return stopped();
          const down = list.length ? null : await this.d.indexersDown?.().catch(() => null);
          // a background request already told its caller "handled", so nobody else will search: hand it to the arr's own automatic search.
          // Its interactive answer may simply have been too slow for our 30 s (an anime search through the arr took 75 s+ on 9 Dec, and found
          // three good Frieren releases a minute after our "not found"; nothing was grabbed). With every indexer down there is nothing to ask.
          // Not after a takedown: every copy triage saw is gone, and the arr's own search would only grab one of them again (Dune, 10 Dec 2026)
          if (req.background && !down?.length && !isTakenDown() && this.cfg.mode === 'on') void this.arrAutoSearch(req).catch(() => undefined);
          const paused = down?.length ? null : await this.d.indexersPaused?.().catch(() => null);
          return notFoundOutcome(lr, down, paused);
        };
        if (req.background) {
          // the person's request returns now; the ladder keeps going inside its 30 s and reports through onLadderDone (status shows "searching" until then)
          void runLadder().then((o) => this.d.onLadderDone?.(req, o), (err) => { this.d.onLadderDone?.(req, { handled: false, action: 'fallback', reason: `ladder error: ${String(err).slice(0, 100)}` }); });
          return { handled: true, action: 'ladder-running', reason: 'the first search found nothing usable; the fallback ladder is running', considered: list.length, dropped: dropInfo, searchMs, ...(triInfo ? { triage: triInfo } : {}) };
        }
        return runLadder();
      }
      const won = st.won;
      if (!won && this.cancelled(req)) return stopped();
      // the arr is already downloading it: handled, so the caller does not start one more search (a second grab = a second copy)
      if (!won && st.superseded) return { ...skip('skipped', 'the arr started its own download meanwhile'), handled: true };
      if (!won) return skip('fallback', candidates.length ? (triInfo && triInfo.dead >= triInfo.triaged ? 'every release checked is gone from the provider' : 'grab refused') : list.length ? 'no usable release left after the filter' : 'interactive search found nothing', { considered: list.length, dropped: dropInfo, searchMs, ...(triInfo ? { triage: triInfo } : {}) });
      return grabbedOutcome();
    } catch (err) {
      return skip('fallback', `prefilter error: ${String(err).slice(0, 100)}`);
    }
  }
}

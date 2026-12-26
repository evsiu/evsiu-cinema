// Resolve-ahead (pipeline phase 2, item 5). The slowest part of a first play is often finding a release that is really on the provider.
// This does that work BEFORE the person presses Play, for the title they opened or focused, the next episode, continue-watching and My list:
//
//   search (hedged per-indexer, by ID) -> pre-grab NNTP triage -> remember the verified release(s) in memory
//
// and NOTHING else: no grab, no Sonarr / Radarr / Seerr write, nothing stored on disk but the triage verdicts (health of a release, no
// download URL). Pressing Play then asks `take(key)` and grabs the already-verified release at once (release-prefilter.ts `resolveKey`).
//
// Guard rails: RESOLVE_AHEAD=off|dry|on (default on), the indexer budget's own `resolve` consumer (priority 3, capped at 15 % of the shared
// daily total, keeps a reserve), a per-profile rate limit, a per-item cooldown, at most 2 resolves in flight, kids only for titles they
// may request, an audit event per resolve. Everything fails open: no Prowlarr / no triage = nothing happens and Play works as before.
import { hedgeConfigFromEnv, type HedgedSearch, type HedgeQuery, type Hit } from './hedged-search';
import type { ReleaseTriage, TriageCandidate } from './release-triage';
import { triageSig } from './release-triage';
import { envNumber, envOff } from '../envparse';
import type { AuditSink } from '../state';
import { homeFirst } from './release-market';
import { marketOf } from './release-prefilter';
import { bothAudioFirst, theatricalFirst, hardcodedSubs, isUpscale, releaseRes, type ReleaseRanker } from './release-rank';

export type ResolveReason = 'title-open' | 'play-focus' | 'next-episode' | 'continue-watching' | 'my-list';
export const RESOLVE_REASONS: readonly ResolveReason[] = ['title-open', 'play-focus', 'next-episode', 'continue-watching', 'my-list'];

export interface ResolveConfig {
  mode: 'off' | 'dry' | 'on';
  perProfilePerMin: number;
  perProfilePerHour: number;
  /** a resolution is reused this long; a failed one (nothing healthy) is not retried for failCooldownMs */
  freshMs: number;
  /**
   * the same, for the background reasons (next episode, Continue Watching, My List): a Home screen left open re-asked for the same next
   * episode every 20 minutes all day (38 searches + NZB checks for one episode on 8 Dec), spending the indexer budget on nothing new
   */
  freshBgMs: number;
  failCooldownMs: number;
  /**
   * background reasons back off on repeated failures: failCooldownMs, then twice that, and so on up to this (RESOLVE_FAIL_BACKOFF_MAX_MIN,
   * default 360). A person opening the title keeps the flat failCooldownMs
   */
  failBackoffMaxMs: number;
  maxInflight: number;
  /** candidates kept per item */
  keep: number;
}

export function resolveConfigFromEnv(env: NodeJS.ProcessEnv = process.env): ResolveConfig {
  const m = (env.RESOLVE_AHEAD ?? 'on').toLowerCase();
  return {
    mode: envOff(m) ? 'off' : m === 'dry' ? 'dry' : 'on',
    perProfilePerMin: envNumber(env.RESOLVE_PER_PROFILE_MIN, 6, 0),
    perProfilePerHour: envNumber(env.RESOLVE_PER_PROFILE_HOUR, 60, 0),
    freshMs: envNumber(env.RESOLVE_FRESH_MIN, 20, 0) * 60_000,
    freshBgMs: envNumber(env.RESOLVE_FRESH_BG_MIN, 120, 0) * 60_000,
    failCooldownMs: envNumber(env.RESOLVE_FAIL_COOLDOWN_MIN, 10, 0) * 60_000,
    failBackoffMaxMs: envNumber(env.RESOLVE_FAIL_BACKOFF_MAX_MIN, 360, 0) * 60_000,
    maxInflight: envNumber(env.RESOLVE_MAX_INFLIGHT, 2, 0),
    keep: envNumber(env.RESOLVE_KEEP, 4, 0),
  };
}

export interface ResolveRequest {
  /** `movie:603` or `tv:1396:1:2` */
  key: string;
  profile: string;
  reason: ResolveReason;
  query: HedgeQuery;
  label: string;
  /** the viewer's audio language (release-rank.ts preferLanguage) */
  lang?: { want?: string; original?: string; yours?: string[] };
  /** the show is anime: ranked by the anime profile, the one its episodes are fetched with */
  anime?: boolean;
  /** Japanese anime: Japanese + English audio first at equal quality (release-rank.ts preferBoth) */
  bothAudio?: boolean;
  /** who pays the indexer queries: 'user' when a person already pressed Play and waits (the search would run anyway), else the resolve share */
  consumer?: 'user' | 'resolve';
}

export interface ResolveOutcome {
  action: 'resolved' | 'cached' | 'dry' | 'skipped' | 'none';
  why?: string;
  pick?: { title: string; group?: string; sizeMb: number; rank: number };
  ms?: number;
  candidates?: number;
}

interface Resolved {
  at: number;
  cands: TriageCandidate[];
  /** made for a background reason: usable (and not looked up again) for freshBgMs */
  bg?: boolean;
}

export class ResolveAhead {
  private done = new Map<string, Resolved>();
  private failed = new Map<string, number>();
  /** failures in a row per item (reset by a success): the background backoff */
  private failRun = new Map<string, number>();
  private inflight = new Map<string, Promise<ResolveOutcome>>();
  private perProfile = new Map<string, number[]>();
  counters = { requests: 0, resolved: 0, cached: 0, none: 0, rateLimited: 0, used: 0, skipped: 0, budgetDenied: 0 };

  constructor(
    readonly cfg: ResolveConfig,
    private d: {
      hedge?: HedgedSearch;
      triage?: ReleaseTriage;
      audit?: AuditSink;
      now?: () => number;
      /** the arr's ranking for the hits (release-rank.ts); unset = hedged-search.ts roughRank order */
      ranker?: Pick<ReleaseRanker, 'enabled' | 'rank'> & Partial<Pick<ReleaseRanker, 'preferBoth' | 'theatricalFirst'>>;
      /** everything a film's search returned, and the copy its Play would take (pipeline/cuts.ts reads the versions out of it) */
      onHits?: (tmdbId: number, hits: Hit[], best?: string) => void;
    },
  ) {}

  private now(): number {
    return (this.d.now ?? Date.now)();
  }

  get enabled(): boolean {
    return this.cfg.mode !== 'off' && !!this.d.hedge?.enabled && !!this.d.triage?.enabled;
  }

  private limited(profile: string): boolean {
    const t = this.now();
    const q = (this.perProfile.get(profile) ?? []).filter((x) => t - x < 3_600_000);
    const lastMin = q.filter((x) => t - x < 60_000).length;
    if (lastMin >= this.cfg.perProfilePerMin || q.length >= this.cfg.perProfilePerHour) {
      this.perProfile.set(profile, q);
      return true;
    }
    q.push(t);
    this.perProfile.set(profile, q);
    if (this.perProfile.size > 500) this.perProfile.delete(this.perProfile.keys().next().value as string);
    return false;
  }

  async resolve(req: ResolveRequest): Promise<ResolveOutcome> {
    this.counters.requests++;
    const skip = (why: string): ResolveOutcome => {
      this.counters.skipped++;
      return { action: 'skipped', why };
    };
    if (this.cfg.mode === 'off') return skip('RESOLVE_AHEAD=off');
    if (!this.d.hedge?.enabled) return skip('no Prowlarr search');
    if (!this.d.triage?.enabled) return skip('triage is off: nothing to verify with');
    const t = this.now();
    const have = this.done.get(req.key);
    // a background ask may lean on any answer up to freshBgMs old; a person opening the title wants one from the last freshMs
    if (have && t - have.at < (isBg(req.reason) ? this.ttl({ bg: true }) : this.cfg.freshMs)) { this.counters.cached++; return { action: 'cached', pick: pickOf(have.cands[0]!) }; }
    if (t - (this.failed.get(req.key) ?? 0) < this.cooldown(req)) return skip('looked recently, nothing healthy');
    const running = this.inflight.get(req.key);
    if (running) return running;
    if (this.inflight.size >= this.cfg.maxInflight) return skip('busy');
    if (req.consumer !== 'user' && this.limited(req.profile)) { this.counters.rateLimited++; return skip('rate limited'); }
    if (this.cfg.mode === 'dry') {
      this.d.audit?.add({ actor: req.profile, actorName: 'Resolve-ahead', action: 'resolve.ahead.dry', target: req.label, ok: true, detail: { reason: req.reason, key: req.key } });
      return { action: 'dry', why: 'dry run: nothing searched' };
    }
    const p = this.run(req).finally(() => this.inflight.delete(req.key));
    this.inflight.set(req.key, p);
    return p;
  }

  private async run(req: ResolveRequest): Promise<ResolveOutcome> {
    const t0 = this.now();
    try {
      const res = await this.d.hedge!.search(req.query, req.consumer ?? 'resolve');
      // never subtitles burned into the picture
      let hits = res.hits.filter((h) => !hardcodedSubs(h.title));
      const film = req.query.kind === 'movie' ? req.query.tmdbId : undefined;
      const tell = (best?: string) => { if (film && hits.length) this.d.onHits?.(film, hits, best); };
      // quality first (Edison: speed never costs picture quality). The fast indexers' answer can lack the profile's top resolution while a
      // slow indexer has it (10 Dec: NZBgeek still "pending" at the 2.5 s deadline): wait for the late ones before choosing
      const top = this.d.hedge!.cfg?.topRes ?? 2160;
      const bestRes = (xs: Hit[]): number => Math.max(0, ...xs.map((x) => isUpscale(x.title) ? 0 : releaseRes(x as Parameters<typeof releaseRes>[0])));
      if (bestRes(hits) < top && !res.complete) {
        const wait = this.d.hedge!.cfg?.topWaitMs ?? 20_000;
        const extra = await Promise.race([res.late.catch(() => [] as Hit[]), new Promise<Hit[]>((r) => { const t = setTimeout(() => r([]), wait); t.unref?.(); })]);
        const add = extra.filter((h) => !hardcodedSubs(h.title) && !hits.some((x) => x.guid === h.guid));
        // without the arr's ranking below, the late copies still go in resolution order (a late 4K before an early 1080p)
        if (add.length) hits = [...hits, ...add].map((h, i) => ({ h, i, r: releaseRes(h as Parameters<typeof releaseRes>[0]) })).sort((a, b) => b.r - a.r || a.i - b.i).map((x) => x.h);
      }
      // a film: one ID query can miss the 4K copies the arr's own fuller search finds (Coco, 10 Dec 2026: 15 hits all 1080p vs an approved
      // 2160p in Radarr). Without a top-resolution hit nothing is remembered, so Play runs the full search instead of grabbing a lesser copy
      if (req.query.kind === 'movie' && hits.length && bestRes(hits) < top) tell(hits[0]?.title ?? undefined);
      if (req.query.kind === 'movie' && hits.length && bestRes(hits) < top) return this.none(req, `no ${top}p copy in the ID search: Play runs the full search`, t0);
      // ranked like the arr ranks (quality first: 4K before 1080p; HDR / audio / tiers by the profile's scores); a picked audio language first
      if (this.d.ranker?.enabled && hits.length > 1) {
        const rr = await this.d.ranker.rank(req.query.kind === 'tv' ? 'sonarr' : 'radarr', hits, { anime: req.anime, lang: req.lang }).catch(() => undefined);
        if (rr) hits = rr.list;
      }
      // an indexer was not asked at all (a hold after someone's request, the day's allowance): that is no "not found", so nothing is remembered
      if (!hits.length && res.perIndexer.some((x) => x.status === 'budget')) { this.counters.budgetDenied++; return { action: 'skipped', why: 'indexer budget', ms: this.now() - t0 }; }
      let cands = hits.map((h, rank) => toCand(h, rank));
      if (req.bothAudio) cands = await bothAudioFirst(this.d.ranker, req.query.kind === 'tv' ? 'sonarr' : 'radarr', cands, req.lang);
      if (film) cands = await theatricalFirst(this.d.ranker, cands);
      cands = homeFirst(cands, marketOf(req));
      tell(cands[0]?.title);
      cands = cands.slice(0, 12);
      if (!cands.length) return this.none(req, 'nothing found by ID', t0);
      const sel = await this.d.triage!.select(cands, { itemKey: req.label, consumer: req.consumer ?? 'resolve', shelfKey: req.key });
      const dead = (c: TriageCandidate) => sel.results.get(c.sig)?.verdict === 'dead';
      const first = sel.pick;
      if (!first) return this.none(req, sel.allDead ? 'every candidate is gone from the provider' : 'nothing verified', t0);
      const keep = [first, ...cands.filter((c) => c !== first && !dead(c))].slice(0, this.cfg.keep);
      this.done.set(req.key, { at: this.now(), cands: keep, bg: isBg(req.reason) });
      this.failRun.delete(req.key);
      if (this.done.size > 200) this.done.delete(this.done.keys().next().value as string);
      this.counters.resolved++;
      const ms = this.now() - t0;
      this.d.audit?.add({ actor: req.profile, actorName: 'Resolve-ahead', action: 'resolve.ahead', target: req.label, ok: true, detail: { reason: req.reason, ms, candidates: cands.length, dead: sel.deadCount, pickedRank: first.rank } });
      return { action: 'resolved', pick: pickOf(first), ms, candidates: cands.length };
    } catch (e) {
      return this.none(req, `error: ${String((e as Error).message).slice(0, 80)}`, t0);
    }
  }

  /** how long after a failure the item is not looked up again: flat for a person's own ask, doubling per failure for background asks */
  private cooldown(req: ResolveRequest): number {
    const base = this.cfg.failCooldownMs;
    if (!isBg(req.reason)) return base;
    const n = Math.max(1, this.failRun.get(req.key) ?? 1);
    return Math.max(base, Math.min(this.cfg.failBackoffMaxMs ?? base, base * 2 ** Math.min(20, n - 1)));
  }

  private none(req: ResolveRequest, why: string, t0: number): ResolveOutcome {
    this.failed.set(req.key, this.now());
    this.failRun.set(req.key, (this.failRun.get(req.key) ?? 0) + 1);
    if (this.failRun.size > 500) this.failRun.delete(this.failRun.keys().next().value as string);
    if (this.failed.size > 500) this.failed.delete(this.failed.keys().next().value as string);
    this.counters.none++;
    this.d.audit?.add({ actor: req.profile, actorName: 'Resolve-ahead', action: 'resolve.ahead', target: req.label, ok: false, detail: { reason: req.reason, why } });
    return { action: 'none', why, ms: this.now() - t0 };
  }

  /** a resolve still running for this item (Play waits for it rather than searching the same indexers a second time) */
  pending(key: string): Promise<ResolveOutcome> | undefined {
    return this.inflight.get(key);
  }

  /** the verified release(s) for an item, once: Play uses them and the entry is gone (a failed grab goes on to the normal search) */
  take(key: string): TriageCandidate[] | undefined {
    const r = this.done.get(key);
    this.done.delete(key);
    if (!r || this.now() - r.at > this.ttl(r)) return undefined;
    this.counters.used++;
    return r.cands;
  }

  peek(key: string): boolean {
    const r = this.done.get(key);
    return !!r && this.now() - r.at < this.ttl(r);
  }

  /** how long a resolution stays usable: freshBgMs for one made for a background reason (Play may still use it), else freshMs */
  private ttl(r: { bg?: boolean }): number {
    return r.bg ? Math.max(this.cfg.freshMs, this.cfg.freshBgMs ?? 0) : this.cfg.freshMs;
  }

  summary(): Record<string, unknown> {
    return { mode: this.cfg.mode, enabled: this.enabled, held: this.done.size, inflight: this.inflight.size, counters: this.counters, hedgeDeadlineMs: hedgeConfigFromEnv().deadlineMs };
  }
}

const isBg = (r: ResolveReason) => r === 'next-episode' || r === 'continue-watching' || r === 'my-list';

function toCand(h: Hit, rank: number): TriageCandidate {
  return { sig: triageSig(h), guid: h.guid, indexerId: h.indexerId, title: (h.title ?? '').trim(), size: h.size, downloadUrl: h.downloadUrl, rank, source: 'prowlarr', publishDate: h.publishDate, indexer: h.indexer ?? undefined };
}

function pickOf(c: TriageCandidate): { title: string; group?: string; sizeMb: number; rank: number } {
  return { title: c.title.slice(0, 140), group: c.group, sizeMb: Math.round((c.size ?? 0) / 1_048_576), rank: c.rank };
}

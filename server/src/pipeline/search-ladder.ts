// Fallback ladder for hard-to-find titles (docs/notes/prepare-pipeline-phase2-2026-11-05.md, item 3).
//
// Before: a title whose first search missed sat for RESEARCH_MIN_SEC (10 minutes) until the Researcher asked the arr again, and the person saw
// "Searching" the whole time. Now, inside the first LADDER_DEADLINE_SEC (30) seconds of a request, when the arr's list (plus the hedged ID
// search) gives nothing that passes triage, these rungs run in order and stop at the first release triage accepts:
//   id-late       the hedged search's late indexers (answers that missed the 2.5 s deadline)
//   spotnet       Spotnet listings read from Usenet (spotnet.ts): no indexer query
//   alt-titles    the show's / film's alternate titles, by name + S01E03 (regional renames: "A Bug's Life" / "A.Bugs.Life")
//   year          title + year -1 / +1 (films whose year differs by one between TMDB and the indexers)
//   soft-rejected releases the arr rejected only for a SOFT reason (size window, retention): grabbed through the interactive path and flagged
//                 `lowerQuality`; a profile / quality rejection is not overridden here, 4K is never swapped for SD while a 4K / 1080p copy is alive
//   season-pack   a pack that contains the episode (LADDER_PACKS=off disables): one NZB, virtual files, the janitor clears it with the show
//   dv-only       a takedown left only a Dolby Vision copy without an HDR fallback, which the profile scores below its minimum: grabbed at full
//                 resolution (Edison, 10 Dec 2026, after Dune: Part Two); TVs without Dolby Vision get the picture converted. LADDER_DV_ONLY=off disables
//   best-available nothing the profile allows is alive (an old film only on DVD / in 720p): the best copy refused for its quality alone,
//                 highest resolution first, never a disc image, upscale or LQ group; flagged `lowerQuality` (LADDER_BEST_AVAILABLE=off disables)
//   anime         absolute numbering ("Title 023") for anime series; specials (season 0) never use absolute numbers
// Nothing is downloaded speculatively: a rung only SEARCHES and triages; the one accepted release is the one the person asked for.
// If every rung is empty the answer is honest: `not-found` at about 30 s (the Preparing screen says so and offers "notify me"), the item stays
// monitored and a retry schedule (2 min, 10 min, 1 h, then the Researcher's own 10 min gap) replaces the old single 10-minute wait.
import { sharedIndexerBudget } from './indexer-budget';
import { looksLikePack, queryOf, type HedgedSearch, type Hit, titleMatchesEpisode } from './hedged-search';
import { LQ_SKIPPED_RUNG, marketOf, type ArrRelease, type PrefilterRequest, type SearchLadderHook } from './release-prefilter';
import { triageSig, type TriageCandidate } from './release-triage';
import { envNumber, envOff } from '../envparse';
import { madeForElsewhere, marketOn } from './release-market';
import { bestAvailable, dvOnlyRescue, lqSkipped, readableX265, releaseRes } from './release-rank';

export interface LadderConfig {
  enabled: boolean;
  /** whole ladder, measured from the start of the request's search */
  deadlineMs: number;
  rungMs: number;
  packs: boolean;
  maxAltTitles: number;
  /** retry schedule after a not-found (ms since the last attempt), then the Researcher */
  retryMs: number[];
  /** the dv-only rung (a Dolby Vision copy without HDR fallback, when nothing else is alive) */
  dvOnly: boolean;
  /** the best-available rung: a copy the profile refuses for its quality alone (old film only on DVD / 720p), when nothing allowed is alive */
  bestAvailable?: boolean;
}


export function ladderConfigFromEnv(env: NodeJS.ProcessEnv = process.env): LadderConfig {
  const m = (env.SEARCH_LADDER ?? 'on').toLowerCase();
  return {
    enabled: !envOff(m),
    deadlineMs: envNumber(env.LADDER_DEADLINE_SEC, 30) * 1000,
    rungMs: envNumber(env.LADDER_RUNG_SEC, 4) * 1000,
    packs: (env.LADDER_PACKS ?? 'on').toLowerCase() !== 'off',
    maxAltTitles: Math.max(0, Math.floor(envNumber(env.LADDER_ALT_TITLES, 3))),
    dvOnly: (env.LADDER_DV_ONLY ?? 'on').toLowerCase() !== 'off',
    bestAvailable: (env.LADDER_BEST_AVAILABLE ?? 'on').toLowerCase() !== 'off',
    retryMs: (env.LADDER_RETRY_SEC ?? '120,600,3600').split(',').map((x) => Number(x) * 1000).filter((x) => Number.isFinite(x) && x > 0),
  };
}

const SOFT_REJECT = /size|retention|too old|older than|minimum age|not yet|propagat/i;
const HARD_REJECT = /quality|language|blocklist|blacklist|not wanted|cutoff|upgrade|unknown (series|movie)|custom format|score|already|year|episode|season|wrong|did not match|release group/i;

/** a rejection list that is only about size / retention / age (never quality, language or identity) */
export function softRejection(rejections: string[] | null | undefined): boolean {
  if (!rejections?.length) return false;
  return rejections.every((r) => SOFT_REJECT.test(r) && !HARD_REJECT.test(r));
}

const toCand = (h: Hit | ArrRelease, rank: number, extra: Partial<TriageCandidate> = {}): TriageCandidate => ({
  sig: triageSig(h),
  guid: h.guid,
  indexerId: h.indexerId,
  title: (h.title ?? '').trim(),
  size: h.size,
  downloadUrl: h.downloadUrl,
  rank,
  source: (h as Hit).source === 'prowlarr' ? 'prowlarr' : 'arr',
  publishDate: h.publishDate,
  indexer: h.indexer ?? undefined,
  ...extra,
});

export class SearchLadder implements SearchLadderHook {
  counters = { runs: 0, found: 0, notFound: 0, byRung: {} as Record<string, number> };
  /** wall time of finished runs */
  readonly durations: number[] = [];

  constructor(readonly cfg: LadderConfig, private d: { hedge?: HedgedSearch; now?: () => number; budgetOk?: () => boolean }) {}

  get enabled(): boolean {
    return this.cfg.enabled;
  }
  private now = (): number => (this.d.now ?? Date.now)();

  async run(req: PrefilterRequest, ctx: { list: ArrRelease[]; tried: Set<string>; accept: (c: TriageCandidate[], rung: string) => Promise<boolean>; startedAt?: number; waiting?: () => boolean; pushRefused?: () => ArrRelease[] }): Promise<{ found: boolean; rungs: string[]; ms: number }> {
    this.counters.runs++;
    const t0 = this.now();
    const deadline = (ctx.startedAt ?? t0) + this.cfg.deadlineMs;
    const rungs: string[] = [];
    const i = req.ids ?? {};
    const hedge = this.d.hedge?.enabled ? this.d.hedge : undefined;
    // a copy the arr refused would be refused again when an indexer's hit of it is pushed: only its own row, with the reason, can be taken
    const refused = new Set(ctx.list.filter((r) => r.rejected === true && (r as ArrRelease).source !== 'prowlarr').map((r) => triageSig(r)));
    const fresh = (hs: (Hit | ArrRelease)[]): (Hit | ArrRelease)[] => hs.filter((h) => !ctx.tried.has(triageSig(h)) && !((h as Hit).source === 'prowlarr' && refused.has(triageSig(h))));
    const rungAccept = async (name: string, hs: (Hit | ArrRelease)[], extra: Partial<TriageCandidate> = {}): Promise<boolean> => {
      const f = fresh(hs);
      rungs.push(f.length ? name : `${name}:empty`);
      if (!f.length) return false;
      const ok = await ctx.accept(f.map((h, k) => toCand(h, k, extra)), name);
      for (const h of f) ctx.tried.add(triageSig(h));
      if (ok) { this.counters.byRung[name] = (this.counters.byRung[name] ?? 0) + 1; }
      return ok;
    };
    const left = (): number => deadline - this.now();
    const finish = (found: boolean): { found: boolean; rungs: string[]; ms: number } => {
      const ms = this.now() - t0;
      this.durations.push(ms);
      if (this.durations.length > 200) this.durations.shift();
      this.counters[found ? 'found' : 'notFound']++;
      return { found, rungs, ms };
    };
    const query = async (q: Parameters<HedgedSearch['search']>[0]): Promise<Hit[]> => {
      if (!hedge || left() < 800) return [];
      if (!(this.d.budgetOk ? this.d.budgetOk() : sharedIndexerBudget().peek('user', 1).ok)) return [];
      const r = await hedge.search(q);
      return r.hits;
    };
    const episode = req.kind === 'sonarr';
    const season = req.season;
    const ep = req.episode;
    const tag = episode && season !== undefined && ep !== undefined ? `S${String(season).padStart(2, '0')}E${String(ep).padStart(2, '0')}` : '';
    const okTitle = (h: Hit): boolean => !episode || season === undefined || ep === undefined || titleMatchesEpisode(h.title ?? '', season, ep);

    // 1. the hedged search's late indexers
    if (hedge && left() > 0) {
      // (the very query the search asked: with its names and absolute number, or nothing is found under it)
      const q = queryOf(req);
      if (q && (await rungAccept('id-late', hedge.lateFor(q)))) return finish(true);
    }
    // 1b. Spotnet (spotnet.ts): listings read from Usenet itself, no indexer query. Re-posts of taken-down films often live only there
    // (15 Dec 2026, Clayface: every NZBgeek copy gone, a working 2160p KyoGo re-post listed on Spotnet)
    if (hedge?.hasExtras && left() > 0) {
      const q = queryOf(req);
      if (q && (await rungAccept('spotnet', (await hedge.extraSearch(q).catch(() => [] as Hit[])).filter(okTitle)))) return finish(true);
    }
    // 2. alternate titles (by name)
    if (left() > 800 && i.title) {
      const names = [...new Set([...(i.alt ?? [])].map((x) => x.trim()).filter((x) => x && x.toLowerCase() !== i.title!.toLowerCase()))].slice(0, this.cfg.maxAltTitles);
      for (const n of names) {
        if (left() < 800) break;
        const hs = (await query(episode ? { kind: 'tv', byName: true, title: `${n} ${tag}`.trim(), season, episode: ep } : { kind: 'movie', byName: true, title: n, year: i.year })).filter(okTitle);
        if (await rungAccept('alt-titles', hs)) return finish(true);
      }
    }
    // 3. year +/- 1 (films); for a show the year in the query helps a remake / same-name show
    if (left() > 800 && i.title && i.year) {
      for (const y of [i.year - 1, i.year + 1]) {
        if (left() < 800) break;
        const hs = (await query(episode ? { kind: 'tv', byName: true, title: `${i.title} ${y} ${tag}`.trim(), season, episode: ep } : { kind: 'movie', byName: true, title: i.title, year: y })).filter(okTitle);
        if (await rungAccept('year', hs)) return finish(true);
      }
    }
    // 4. releases the arr rejected for a soft reason only (size window, retention): taken through the interactive path, flagged lower quality
    {
      const soft = ctx.list.filter((r) => r.rejected === true && r.downloadAllowed !== false && String(r.protocol ?? 'usenet').toLowerCase() === 'usenet' && !(episode && r.fullSeason) && softRejection(r.rejections));
      if (await rungAccept('soft-rejected', soft)) return finish(true);
    }
    // 5. a season pack that contains the episode
    if (episode && this.cfg.packs) {
      const packs = ctx.list.filter((r) => (r.fullSeason || looksLikePack(r.title ?? '')) && r.approved !== false && String(r.protocol ?? 'usenet').toLowerCase() === 'usenet');
      if (await rungAccept('season-pack', packs)) return finish(true);
    }
    // 6. anime: absolute numbering (never for specials)
    if (episode && i.anime && i.absolute && season !== 0 && left() > 800 && i.title) {
      const abs = String(i.absolute).padStart(2, '0');
      const hs = (await query({ kind: 'tv', byName: true, title: `${i.title} ${abs}` })).filter((h) => new RegExp(`(?:^|[^0-9])0*${i.absolute}(?:[^0-9]|$)`).test((h.title ?? '').replace(/\b(1080|720|2160|480)p\b|x26[45]|h\.?26[45]/gi, '')));
      if (await rungAccept('anime-absolute', hs)) return finish(true);
    }
    // 7. a takedown left only a Dolby Vision copy without HDR fallback (best resolution, everything else gone)
    if (this.cfg.dvOnly) {
      const dv = ctx.list.filter((r) => dvOnlyRescue(r, ctx.list));
      if (dv.length && (await rungAccept('dv-only', dv))) return finish(true);
    }
    // 8. nothing the profile allows is alive (a really old film that only exists on DVD / in 720p): the best copy refused for its quality
    // alone, highest resolution first, checked live like every other (12 Dec 2026, Edison). Flagged lowerQuality
    if (this.cfg.bestAvailable !== false) {
      // an episode of an old show may exist only inside a season pack: single episodes first, then packs, each by resolution
      const pack = (r: ArrRelease): number => (episode && (r.fullSeason || looksLikePack(r.title ?? '')) ? 1 : 0);
      // the arr's own rows first; a copy it refused when it was pushed joins with the arr's reading of its quality
      const pushed = (ctx.pushRefused?.() ?? []).filter((r, k, a) => !refused.has(triageSig(r)) && a.findIndex((x) => triageSig(x) === triageSig(r)) === k);
      const rows = [...ctx.list, ...pushed];
      const low = rows.map((r, k) => ({ r, k })).filter(({ r }) => bestAvailable(r)).sort((a, b) => pack(a.r) - pack(b.r) || releaseRes(b.r) - releaseRes(a.r) || a.k - b.k).map((x) => x.r);
      // one made for another country's viewers is among them, or waits from an earlier step (the profile may allow it: a French web copy):
      // the x265 copies made for these viewers may stand in (chooseAndGrab decides)
      const m = marketOn() ? marketOf(req) : undefined;
      if (m && (ctx.waiting?.() || low.some((r) => madeForElsewhere(r.title, m)))) low.push(...readableX265(rows.filter((r) => !pack(r) && !madeForElsewhere(r.title, m))));
      for (const r of pushed) ctx.tried.delete(triageSig(r));
      if (low.length && (await rungAccept('best-available', low, { anyQuality: true }))) return finish(true);
    }
    // copies from known low-quality groups are never fetched; noted so the answer says they were skipped instead of claiming nothing is
    // left at all (12 Dec 2026, Clayface: the one live 4K copy was from a group on the LQ list)
    if (ctx.list.some(lqSkipped)) rungs.push(LQ_SKIPPED_RUNG);
    return finish(false);
  }
}

// ---------------------------------------------------------------- the honest answer: not found

export interface NotFoundRecord {
  key: string;
  since: number;
  lastTry: number;
  tries: number;
  rungs: string[];
}
export interface NotFoundStore {
  load(): { key: string; value: string; at: number }[];
  save(key: string, value: string, at: number): void;
  remove?(key: string): void;
}

/**
 * a takedown is watched for a re-post for 30 days, every 6 h after the first hour. A week was too short: Clayface's copies died within days of
 * the 8 Dec digital release and the working KyoGo re-post came on 13 Dec; Street Fighter (digital 1 Dec) still had no live copy on 15 Dec.
 * Spotnet listings are also checked against these titles as they arrive (spotnet.ts onNew), so a re-post there is grabbed within minutes.
 */
export const TAKEDOWN_WATCH_MS = 30 * 86_400_000;
export const TAKEDOWN_WATCH_GAP = 6 * 3_600_000;
/**
 * copies are listed but their indexer refuses to hand them out (a daily limit): asked again after 35 min (the refusal is remembered for 30),
 * then every 3 h for a week. Not on the 2 min / 10 min steps: each search uses up more of the same small daily allowance.
 */
export const REFUSED_FIRST_GAP = 35 * 60_000;
export const REFUSED_WATCH_GAP = 3 * 3_600_000;
export const REFUSED_WATCH_MS = 7 * 86_400_000;
const isRefused = (r: Pick<NotFoundRecord, 'rungs'>): boolean => !!r.rungs?.includes('downloads-refused');
const isTakedown = (r: Pick<NotFoundRecord, 'rungs'>): boolean => !!r.rungs?.includes('taken-down') || !!r.rungs?.includes('copies-broken');
const keepMs = (r: Pick<NotFoundRecord, 'rungs'>): number => (isTakedown(r) ? TAKEDOWN_WATCH_MS : 86_400_000);

/** items the ladder gave up on (24 h, persisted): the status says so honestly and the retry schedule decides when to look again */
export class NotFoundBook {
  private m = new Map<string, NotFoundRecord>();
  constructor(private cfg: Pick<LadderConfig, 'retryMs'>, private store?: NotFoundStore, private now: () => number = Date.now) {
    try {
      for (const r of store?.load() ?? []) {
        const v = JSON.parse(r.value) as NotFoundRecord;
        if (v?.key && this.now() - v.lastTry < keepMs(v)) this.m.set(v.key, v);
      }
    } catch { /* damaged rows are forgotten */ }
  }

  note(key: string, rungs: string[]): NotFoundRecord {
    const prev = this.m.get(key);
    // a retry that only saw part of the list (no arr interactive search: 12 Dec 2026, Clayface's second run) does not forget that copies from
    // known low-quality groups were skipped, while it is still a takedown
    if (prev?.rungs.includes(LQ_SKIPPED_RUNG) && (rungs.includes('taken-down') || rungs.includes('copies-broken')) && !rungs.includes(LQ_SKIPPED_RUNG)) rungs = [...rungs, LQ_SKIPPED_RUNG];
    const rec: NotFoundRecord = { key, since: prev?.since ?? this.now(), lastTry: this.now(), tries: (prev?.tries ?? 0) + 1, rungs };
    this.m.set(key, rec);
    if (this.m.size > 300) this.m.delete(this.m.keys().next().value as string);
    try { this.store?.save(key, JSON.stringify(rec), rec.lastTry); } catch { /* best effort */ }
    return rec;
  }

  get(key: string): NotFoundRecord | undefined {
    const r = this.m.get(key);
    if (!r) return undefined;
    if (this.now() - r.lastTry > keepMs(r)) {
      this.forget(key);
      return undefined;
    }
    return r;
  }

  forget(key: string): void {
    this.m.delete(key);
    try { this.store?.remove?.(key); } catch { /* best effort */ }
  }

  /** is another ladder run due? (after 2 min, then 10 min, then 1 h; then it is the Researcher's turn). A takedown keeps being watched for a
   *  re-post: every TAKEDOWN_WATCH_GAP (6 h) for TAKEDOWN_WATCH_MS (30 days) */
  retryDue(key: string): boolean {
    const r = this.m.get(key);
    if (!r) return false;
    if (isRefused(r)) return this.now() - r.since < REFUSED_WATCH_MS && this.now() - r.lastTry >= (r.tries <= 1 ? REFUSED_FIRST_GAP : REFUSED_WATCH_GAP);
    const gap = this.cfg.retryMs[r.tries - 1] ?? (isTakedown(r) && this.now() - r.since < TAKEDOWN_WATCH_MS ? TAKEDOWN_WATCH_GAP : undefined);
    return gap !== undefined && this.now() - r.lastTry >= gap;
  }

  /** the items being watched: taken down everywhere, searched while an indexer was down, or listed by an indexer that refuses downloads */
  watched(): NotFoundRecord[] {
    return [...this.m.values()].filter((r) => isTakedown(r) || isRefused(r) || r.rungs.includes('indexers-down') || r.rungs.includes('indexers-paused'));
  }

  /** the Researcher may search this item again (every retry step has run) */
  handedOver(key: string): boolean {
    const r = this.m.get(key);
    return !!r && r.tries > this.cfg.retryMs.length;
  }
}

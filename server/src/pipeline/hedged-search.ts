// Hedged per-indexer search (docs/notes/prepare-pipeline-phase2-2026-11-05.md, item 2).
//
// Prowlarr answers an interactive search only when ALL its indexers have answered (Task.WhenAll) and every indexer may take 15 s, so one slow
// or rate-limited indexer (Usenet-Crawler) sets the time of the whole search: 3-8 s on a normal day, 15 s on a bad one. This asks the
// usenet indexers ONE BY ONE (Prowlarr /api/v1/search?indexerIds=<id>), by ID (tvdbId / tmdbId / imdbId, never by name first), in parallel, and
// stops waiting at the deadline (HEDGE_DEADLINE_MS, default 2500): what arrived is used now, what arrives later is kept as the fallback
// (`late`). A 429 / 5xx / timeout parks that indexer for HEDGE_PENALTY_SEC (60). Every indexer query is charged to the shared indexer
// budget ('user'); an indexer the budget refuses is not asked. The arr's own interactive search still runs (it is the authority on profile,
// cutoff and rejections): the hedge only starts when that search has not answered after HEDGE_AFTER_MS (default 1200), and the first
// complete answer wins. Results from here enter the arr through POST /release/push, where the decision engine still decides.
import { sharedIndexerBudget, type SharedIndexerBudget } from './indexer-budget';
import type { ProwlarrEndpoint } from '../usenet/nzb-source';
import type { ArrRelease, PrefilterRequest } from './release-prefilter';
import { envNumber, envOff } from '../envparse';
import { releaseRes } from './release-rank';
import type { AuditSink } from '../state';
import { withoutCut } from '../../../shared/cuts';

export interface HedgeConfig {
  mode: 'off' | 'on';
  deadlineMs: number;
  afterMs: number;
  perIndexerMs: number;
  penaltyMs: number;
  indexerCacheMs: number;
  /** preferred resolution when ranking Prowlarr results (the arr's profile still decides on push) */
  prefer: string;
  /** the best resolution the profile wants (HEDGE_TOP_RES, 2160): hedge hits without one wait for the arr's fuller list */
  topRes?: number;
  /** how long they wait (HEDGE_TOP_WAIT_SEC, 20; 0 = never) */
  topWaitMs?: number;
  /** a film is also asked for by name + year next to the ID query (HEDGE_MOVIE_TEXT, on): NZBgeek's ID answer can be the plain recent feed */
  movieText?: boolean;
}


export function hedgeConfigFromEnv(env: NodeJS.ProcessEnv = process.env): HedgeConfig {
  const m = (env.HEDGED_SEARCH ?? 'on').toLowerCase();
  return {
    mode: envOff(m) ? 'off' : 'on',
    deadlineMs: envNumber(env.HEDGE_DEADLINE_MS, 2500),
    afterMs: envNumber(env.HEDGE_AFTER_MS, 1200),
    perIndexerMs: envNumber(env.HEDGE_INDEXER_MS, 12_000),
    penaltyMs: envNumber(env.HEDGE_PENALTY_SEC, 60) * 1000,
    indexerCacheMs: envNumber(env.HEDGE_INDEXER_CACHE_SEC, 600) * 1000,
    prefer: env.HEDGE_PREFER ?? '1080p',
    topRes: envNumber(env.HEDGE_TOP_RES, 2160),
    topWaitMs: envNumber(env.HEDGE_TOP_WAIT_SEC, 20) * 1000,
    movieText: (env.HEDGE_MOVIE_TEXT ?? 'on').toLowerCase() !== 'off',
  };
}

export interface HedgeIndexer {
  id: number;
  name: string;
  priority: number;
}

export interface HedgeQuery {
  kind: 'tv' | 'movie';
  tvdbId?: number;
  tmdbId?: number;
  imdbId?: string;
  season?: number;
  episode?: number;
  /** anime: the absolute episode number (titles numbered only that way match too) */
  absolute?: number;
  /** the name to search by (ladder "no ID" rungs, a film's name query) and, for a film, the names its releases must carry */
  title?: string;
  year?: number;
  /** a film's other names (original title, Radarr's alternative titles): a release named any of them is this film */
  alt?: string[];
  /** the ladder's "no ID" rungs set this */
  byName?: boolean;
  /**
   * the show's names (title, original title, the arr's alternate titles): an ID search for an episode must come back as a release of
   * this show. Some indexers ignore the ID and answer with any show's SxxEyy (9 Dec: Severance S01E01 resolved to "Zapheap.S01E01").
   */
  names?: string[];
}

export interface Hit extends ArrRelease {
  source: 'prowlarr';
}

export interface HedgeResult {
  hits: Hit[];
  /** every indexer answered (or failed) before the deadline */
  complete: boolean;
  perIndexer: { id: number; name: string; ms: number; status: 'ok' | 'timeout' | 'error' | 'rate-limited' | 'parked' | 'budget' | 'pending'; count: number }[];
  ms: number;
  /** the hits of the indexers that were still running at the deadline (resolves when they are all done) */
  late: Promise<Hit[]>;
}

interface ProwlarrRow {
  guid?: string;
  indexerId?: number;
  indexer?: string;
  title?: string;
  size?: number;
  protocol?: string;
  downloadUrl?: string;
  publishDate?: string;
  age?: number;
  ageHours?: number;
  categories?: { id?: number }[];
}

const SE_RX = /\bS(\d{1,2})[ ._-]?E(\d{1,3})(?:[ ._-]?E?(\d{1,3}))?\b|\b(\d{1,2})x(\d{2,3})\b/i;
const PACK_RX = /\bS\d{1,2}\b(?![ ._-]?E\d)|\bSeason[ ._]\d+|\bComplete[ ._]Series\b/i;

/** does this title belong to that episode? (episodes: S01E02 / 1x02 / S01E02E03 multi-episode; a season pack is not an episode) */
export function titleMatchesEpisode(title: string, season: number, episode: number): boolean {
  const m = SE_RX.exec(title);
  if (!m) return false;
  const s = Number(m[1] ?? m[4]);
  const e1 = Number(m[2] ?? m[5]);
  const e2 = m[3] !== undefined ? Number(m[3]) : e1;
  return s === season && episode >= Math.min(e1, e2) && episode <= Math.max(e1, e2);
}
/**
 * anime releases are often numbered by absolute episode only ("Show - 01 [1080p]", "Show E01", "Show EP01v2"): with an S/E query those were all
 * dropped and only mislabelled S01E01 posts of other shows were left (9 Dec, Frieren). A title carrying an S/E tag must match by S/E instead.
 */
export function titleMatchesAbsolute(title: string, absolute: number): boolean {
  if (SE_RX.test(title)) return false;
  return new RegExp(`(?:\\s-\\s|[ ._\\[(]E|[ ._\\[(]EP|#)0*${Math.floor(absolute)}(?:v\\d)?(?=$|[ ._\\])\\[(-])`, 'i').test(title);
}
const fold = (x: string): string => x.normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/&/g, 'and').replace(/[^a-z0-9]+/g, '');
const dropThe = (x: string): string => (x.startsWith('the') && x.length > 6 ? x.slice(3) : x);
const COUNTRY_RX = /^(us|uk|au|nz|ca)$/i;

/**
 * Is this episode release (one with an SxxEyy / 1x02 tag) a release of the show with one of these names? The name is what comes before
 * the tag, minus a leading [group], a trailing year or country (Shogun.2024, The.Office.US) and either side of an AKA. Titles without an
 * episode tag (anime numbered only by absolute episode) and an empty name list are not judged here.
 */
export function seriesNameMatches(title: string, names: readonly string[]): boolean {
  const want = new Set(names.map((n) => dropThe(fold(n.replace(/\([^)]*\)/g, ' ')))).filter((n) => n.length > 0));
  if (!want.size) return true;
  // the show's own country tags ("The Office (US)"): a release tagged with ANOTHER country is another show (The.Office.UK)
  const ours = new Set(names.flatMap((n) => [...n.matchAll(/\((us|uk|au|nz|ca)\)/gi)].map((x) => x[1].toLowerCase())));
  const m = SE_RX.exec(title);
  if (!m) return true;
  const lead = title.slice(0, m.index).replace(/^\s*\[[^\]]*\]\s*/, '');
  const parts = lead.split(/[ ._-]+aka[ ._-]+/i);
  for (const part of parts) {
    const toks = part.split(/[ ._-]+/).filter(Boolean);
    // every reading of the name: as posted, then without a trailing year / country tag (a "Us" that ends "The Last of Us" is a word, not a tag)
    const reads: { toks: string[]; country?: string }[] = [{ toks: [...toks] }];
    let country: string | undefined;
    for (let k = 0; k < 2 && toks.length > 1; k++) {
      const last = toks[toks.length - 1];
      if (/^\(?(19|20)\d\d\)?$/.test(last)) toks.pop();
      else if (COUNTRY_RX.test(last)) country = toks.pop()!.toLowerCase();
      else break;
      reads.push({ toks: [...toks], country });
    }
    for (const r of reads) {
      const got = dropThe(fold(r.toks.join(' ')));
      if (!got) return true; // a bare "S01E01..." title: nothing to compare
      if (!want.has(got)) continue;
      if (r.country && ours.size && !ours.has(r.country)) continue;
      return true;
    }
  }
  return false;
}

export const looksLikePack = (title: string): boolean => PACK_RX.test(title) && !SE_RX.test(title);
/** a TV release (episode or season pack): never the answer to a movie query (9 Dec live: an indexer returned "Reactions.2022.S08E08" for Wicked's ID) */
export const looksLikeTv = (title: string): boolean => SE_RX.test(title) || PACK_RX.test(title);

const NUM_WORDS: Record<string, string> = { one: '1', two: '2', three: '3', four: '4', five: '5', six: '6', seven: '7', eight: '8', nine: '9', ten: '10', eleven: '11', twelve: '12', thirteen: '13' };
const ROMAN: Record<string, string> = { ii: '2', iii: '3', iv: '4', v: '5', vi: '6', vii: '7', viii: '8', ix: '9', x: '10', xi: '11', xii: '12' };
const normName = (x: string): string =>
  x.replace(/&amp;/gi, '&').normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/&/g, ' and ').replace(/['\u2019`]/g, '').replace(/[^a-z0-9]+/g, ' ').trim().replace(/^the /, '');
/**
 * the comparison form of a name (both sides): sequel numbers as digits whatever the spelling (Part Two / Part 2 / Part II, Gladiator II /
 * Gladiator 2, Ocean's Eleven / Oceans 11; "part i" = part 1, a bare "i" stays a word), and no "and" (Deadpool & Wolverine is posted as
 * Deadpool.Wolverine too). Applied to both sides, so a title is never confused with one that differs in more than these spellings.
 */
const canon = (x: string): string =>
  ` ${x} `.replace(/ part i(?= )/g, ' part 1').replace(/ ([a-z]+)(?= )/g, (m, w: string) => (NUM_WORDS[w] ? ` ${NUM_WORDS[w]}` : ROMAN[w] ? ` ${ROMAN[w]}` : m)).replace(/ and(?= )/g, '').replace(/\s+/g, ' ').trim();
/**
 * does this release name belong to that film? The words before the release's year must be one of the film's names, and that year within one of
 * the film's. 10 Dec 2026: NZBgeek answered Deadpool & Wolverine's ID query with the plain feed of recent posts (other films, Brazilian TV), so an
 * ID answer is no proof. Without a year the name must be followed by a resolution / source tag.
 */
export function movieTitleMatches(release: string, names: string[], year?: number): boolean {
  const t = ` ${normName(release)} `;
  const full = names.map(normName).filter(Boolean);
  const want = [...new Set(full.map(canon))];
  if (!want.length) return true;
  // the part before a colon ("Furiosa: A Mad Max Saga" is posted as Furiosa.2024): only with the film's exact year, and never a bare
  // franchise word that names an earlier film of another year (Dune: Part Two's "Dune" needs 2024; Dune 2021 is dropped by the year)
  const short = [...new Set(names.map((n) => (/[:\u2013\u2014]| - /.test(n) ? canon(normName(n.split(/[:\u2013\u2014]| - /)[0])) : '')).filter((n) => n.length >= 3))];
  const years = [...t.matchAll(/ ((?:19|20)\d{2})(?= )/g)];
  for (const m of years) {
    const y = Number(m[1]);
    if (year && Math.abs(y - year) > 1) continue;
    const head = canon(t.slice(0, m.index).trim().replace(/^the /, ''));
    if (want.includes(head)) return true;
    // a version named before the year ("Kingdom.of.Heaven.Directors.Cut.2005", "Blade.Runner.The.Final.Cut.1982")
    if (year && want.includes(withoutCut(head))) return true;
    if (year && y === year && short.includes(head)) return true;
    // the first film of a two-part story posted with its part number (Wicked.Part.I.2024): only with its exact year
    if (year && y === year && / part 1$/.test(head) && want.includes(head.replace(/ part 1$/, ''))) return true;
  }
  if (!years.length || !year) {
    const tag = / (2160p|1080p|720p|480p|4k|uhd|web ?dl|webrip|bluray|bdrip|remux|hdtv|dvdrip)\b/.exec(t);
    if (tag && want.includes(canon(t.slice(0, tag.index).trim().replace(/^the /, '')))) return true;
  }
  return false;
}

/** a rough preference order for results that never saw the arr's profile: wanted resolution first, web/bluray over the rest, then size; very fresh (< 1 h) posts last (not yet propagated) */
export function roughRank(h: { title?: string | null; size?: number; ageHours?: number }, prefer = '1080p'): number {
  const t = (h.title ?? '').toLowerCase();
  let score = 0;
  if (t.includes(prefer)) score += 100;
  else if (/2160p|4k|uhd/.test(t)) score += 40;
  else if (/1080p/.test(t)) score += 60;
  else if (/720p/.test(t)) score += 30;
  if (/web[-. ]?dl|webrip|bluray|blu-ray|remux/.test(t)) score += 20;
  if (/\b(cam|hdcam|ts|telesync|hdts)\b/.test(t)) score -= 200;
  if (h.ageHours !== undefined && h.ageHours < 1) score -= 15;
  score += Math.min(10, (h.size ?? 0) / 1_000_000_000);
  return score;
}

/** the ID query for a prefilter request (undefined = no usable id: the arr's own search only) */
export function queryOf(req: Pick<PrefilterRequest, 'kind' | 'ids' | 'season' | 'episode'>): HedgeQuery | undefined {
  const i = req.ids;
  if (!i) return undefined;
  if (req.kind === 'sonarr') {
    const names = [i.title, ...(i.alt ?? [])].filter((x): x is string => !!x);
    return i.tvdbId || i.imdbId ? { kind: 'tv', tvdbId: i.tvdbId, imdbId: i.imdbId, season: req.season, episode: req.episode, ...(i.anime && i.absolute ? { absolute: i.absolute } : {}), ...(names.length ? { names } : {}) } : undefined;
  }
  return i.tmdbId || i.imdbId ? { kind: 'movie', tmdbId: i.tmdbId, imdbId: i.imdbId, ...(i.title ? { title: i.title } : {}), ...(i.year ? { year: i.year } : {}), ...(i.alt?.length ? { alt: i.alt } : {}) } : undefined;
}

/** a copy source outside Prowlarr (spotnet.ts): asked next to the indexers, never parked, no indexer budget */
export interface ExtraSource {
  name: string;
  /** negative: never a Prowlarr indexer id */
  id: number;
  search(q: HedgeQuery): Promise<Hit[]>;
}

export class HedgedSearch {
  private extras: ExtraSource[] = [];
  private idx: { at: number; list: HedgeIndexer[] } | null = null;
  private parked = new Map<number, number>();
  readonly lateStore = new Map<string, { at: number; hits: Hit[] }>();
  counters = { searches: 0, hedged: 0, queries: 0, budgetDenied: 0, parked: 0, lateHits: 0, usedHedge: 0 };
  /** search durations (ms until the deadline or completion) */
  readonly durations: number[] = [];
  private now: () => number;

  constructor(readonly cfg: HedgeConfig, private d: { prowlarr: ProwlarrEndpoint; fetchImpl?: typeof fetch; budget?: SharedIndexerBudget; now?: () => number; audit?: AuditSink }) {
    this.now = d.now ?? Date.now;
  }

  get enabled(): boolean {
    return this.cfg.mode === 'on';
  }

  get hasExtras(): boolean {
    return this.extras.length > 0;
  }

  addSource(src: ExtraSource): void {
    this.extras.push(src);
  }

  /** the extra sources' hits alone, filtered and ranked like the rest (the ladder's own rung; costs no indexer query) */
  async extraSearch(q: HedgeQuery): Promise<Hit[]> {
    if (!this.extras.length) return [];
    const got = await Promise.all(this.extras.map((x) => x.search(q).catch(() => [] as Hit[])));
    return this.shape(q, got.flat());
  }

  private get f(): typeof fetch {
    return this.d.fetchImpl ?? fetch;
  }
  private headers = () => ({ 'X-Api-Key': this.d.prowlarr.apiKey, accept: 'application/json' });

  /** enabled usenet indexers (cached 10 min) */
  async indexers(): Promise<HedgeIndexer[]> {
    if (this.idx && this.now() - this.idx.at < this.cfg.indexerCacheMs) return this.idx.list;
    try {
      const r = await this.f(`${this.d.prowlarr.url}/api/v1/indexer`, { headers: this.headers(), signal: AbortSignal.timeout(5000) });
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      const rows = (await r.json()) as { id?: number; name?: string; enable?: boolean; protocol?: string; priority?: number }[];
      const list = (Array.isArray(rows) ? rows : []).filter((x) => typeof x.id === 'number' && x.enable !== false && String(x.protocol ?? 'usenet') === 'usenet').map((x) => ({ id: x.id!, name: x.name ?? String(x.id), priority: x.priority ?? 25 })).sort((a, b) => a.priority - b.priority || a.id - b.id);
      this.idx = { at: this.now(), list };
      return list;
    } catch {
      return this.idx?.list ?? [];
    }
  }

  /**
   * Is every usenet indexer out right now? Prowlarr's own status (an indexer it disabled after failures, e.g. "Request Limit reached" or
   * "Unable to connect") or parked here after an error / rate limit. Returns their names when ALL are out (none configured counts too),
   * null when at least one can answer or the status cannot be read (fail open: then it is an honest "not found").
   */
  async indexersDown(): Promise<string[] | null> {
    const o = await this.indexersOut();
    return o && o.out.length === o.all ? o.out : null;
  }

  /**
   * Some usenet indexers are out right now (disabled by Prowlarr, e.g. its daily API limit, or parked here) while at least one answers: their
   * names, else null. A search then only saw part of what exists, so "every copy was taken down" is not known (14 Dec 2026, Clayface: the live
   * re-posts sat on Usenet-Crawler, out for its daily limit, while every NZBgeek copy was gone).
   */
  async indexersPaused(): Promise<string[] | null> {
    const o = await this.indexersOut();
    return o && o.out.length && o.out.length < o.all ? o.out : null;
  }

  private async indexersOut(): Promise<{ out: string[]; all: number } | null> {
    try {
      const all = await this.indexers();
      const r = await this.f(`${this.d.prowlarr.url}/api/v1/indexerstatus`, { headers: this.headers(), signal: AbortSignal.timeout(5000) });
      if (!r.ok) return null;
      const rows = (await r.json()) as { indexerId?: number; disabledTill?: string }[];
      const now = this.now();
      const disabled = new Set((Array.isArray(rows) ? rows : []).filter((x) => typeof x.indexerId === 'number' && Date.parse(x.disabledTill ?? '') > now).map((x) => x.indexerId!));
      return { out: all.filter((ix) => disabled.has(ix.id) || (this.parked.get(ix.id) ?? 0) > now).map((ix) => ix.name), all: all.length };
    } catch {
      return null;
    }
  }

  /** the indexers answer again: ask them at the next search */
  unpark(): void {
    this.parked.clear();
  }

  park(id: number): void {
    this.parked.set(id, this.now() + this.cfg.penaltyMs);
    this.counters.parked++;
  }

  private toHit(row: ProwlarrRow, ix: HedgeIndexer): Hit | null {
    if (!row.guid || !row.title || !row.downloadUrl) return null;
    if (row.protocol && row.protocol !== 'usenet') return null;
    return { guid: row.guid, indexerId: row.indexerId ?? ix.id, indexer: row.indexer ?? ix.name, title: row.title, size: row.size, protocol: 'usenet', downloadUrl: row.downloadUrl, publishDate: row.publishDate, ageHours: row.ageHours ?? (row.age !== undefined ? row.age * 24 : undefined), source: 'prowlarr' };
  }

  /**
   * Prowlarr's /api/v1/search takes IDs only as tokens inside `query` ({ImdbId:tt…}, {TvdbId:…}{Season:…}{Episode:…}): plain tmdbId= /
   * imdbId= / tvdbId= / season= / ep= parameters are ignored, so until 10 Dec 2026 every hedge "ID query" was an empty search that returned
   * the indexer's recent feed (live probe on NZBgeek: The Wild Robot, old params 100 unrelated posts; {ImdbId:tt29623480} 100 hits, 36 in
   * 2160p, in 0.75 s; Severance S01E02 via {TvdbId:371980}{Season:1}{Episode:2} 52 hits in 0.7 s). NZBgeek answers {TmdbId:} with nothing,
   * so a film goes by its IMDb id when it has one.
   */
  private params(q: HedgeQuery, id: number): URLSearchParams {
    const p = new URLSearchParams({ indexerIds: String(id), limit: '100' });
    if (q.kind === 'tv') {
      p.set('type', 'tvsearch');
      const se = `${q.season !== undefined ? `{Season:${q.season}}` : ''}${q.episode !== undefined ? `{Episode:${q.episode}}` : ''}`;
      if (q.byName && q.title) p.set('query', `${q.title}${se}`);
      else if (q.tvdbId) p.set('query', `{TvdbId:${q.tvdbId}}${se}`);
      else if (q.imdbId) p.set('query', `{ImdbId:${q.imdbId}}${se}`);
    } else {
      p.set('type', 'movie');
      if (q.byName && q.title) p.set('query', q.year ? `${q.title} ${q.year}` : q.title);
      else if (q.imdbId) p.set('query', `{ImdbId:${q.imdbId}}`);
      else if (q.tmdbId) p.set('query', `{TmdbId:${q.tmdbId}}`);
    }
    return p;
  }

  /** the results, filtered to the item asked for and ranked roughly; an ID query that returns nothing is a legitimate empty answer */
  private shape(q: HedgeQuery, hits: Hit[]): Hit[] {
    const names = q.kind === 'movie' && q.title ? [q.title, ...(q.alt ?? [])] : [];
    const keep = hits.filter((h) => (q.kind === 'tv' && q.season !== undefined && q.episode !== undefined ? (titleMatchesEpisode(h.title ?? '', q.season, q.episode) || (q.absolute !== undefined && titleMatchesAbsolute(h.title ?? '', q.absolute))) && (q.byName || !q.names?.length || seriesNameMatches(h.title ?? '', q.names)) : q.kind === 'movie' ? !looksLikeTv(h.title ?? '') && (!names.length || movieTitleMatches(h.title ?? '', names, q.year)) : true));
    const seen = new Set<string>();
    const out: Hit[] = [];
    for (const h of keep.sort((a, b) => roughRank(b, this.cfg.prefer) - roughRank(a, this.cfg.prefer))) {
      const k = `${(h.title ?? '').toLowerCase()}|${h.size ?? 0}`;
      if (seen.has(k)) continue;
      seen.add(k);
      out.push(h);
    }
    return out;
  }

  /** ask every usenet indexer, in parallel, by ID; settle at the deadline with what arrived */
  async search(q: HedgeQuery, consumer: 'user' | 'resolve' | 'canary' | 'gaps' = 'user'): Promise<HedgeResult> {
    this.counters.searches++;
    const t0 = this.now();
    const all = await this.indexers();
    const budget = this.d.budget ?? sharedIndexerBudget();
    const per: HedgeResult['perIndexer'] = [];
    const hitsBy: Hit[][] = [];
    const jobs: Promise<void>[] = [];
    // a film is asked for by ID AND by name + year, side by side. The ID query is the fast one (0.7 s, every 2160p copy of an established
    // film), but an indexer has not tagged a brand-new film yet: Clayface (digital 8 Dec 2026) had 0 hits for {ImdbId:} on 11 Dec and 61
    // for "Clayface 2026". NZBgeek also answers {TmdbId:} with nothing. Both answers are kept to the film's own names (shape)
    const variants: { q: HedgeQuery; tag: string }[] = [{ q, tag: '' }];
    if (q.kind === 'movie' && q.title && !q.byName && this.cfg.movieText !== false) variants.push({ q: { ...q, byName: true }, tag: ' (name)' });
    for (const ix of all) for (const v of variants) {
      const rec: HedgeResult['perIndexer'][number] = { id: ix.id, name: ix.name + v.tag, ms: 0, status: 'pending', count: 0 };
      per.push(rec);
      if ((this.parked.get(ix.id) ?? 0) > this.now()) { rec.status = 'parked'; continue; }
      if (!budget.take(consumer).ok) { rec.status = 'budget'; this.counters.budgetDenied++; continue; }
      this.counters.queries++;
      jobs.push((async () => {
        const s = this.now();
        try {
          const r = await this.f(`${this.d.prowlarr.url}/api/v1/search?${this.params(v.q, ix.id)}`, { headers: this.headers(), signal: AbortSignal.timeout(this.cfg.perIndexerMs) });
          rec.ms = this.now() - s;
          if (r.status === 429 || r.status === 503) { rec.status = 'rate-limited'; this.park(ix.id); return; }
          if (!r.ok) { rec.status = 'error'; this.park(ix.id); return; }
          const rows = (await r.json()) as ProwlarrRow[];
          const hs = (Array.isArray(rows) ? rows : []).map((x) => this.toHit(x, ix)).filter((x): x is Hit => !!x);
          rec.status = 'ok';
          rec.count = hs.length;
          hitsBy.push(hs);
        } catch (e) {
          rec.ms = this.now() - s;
          rec.status = /timeout|abort/i.test(String((e as Error)?.name) + String((e as Error)?.message)) ? 'timeout' : 'error';
          this.park(ix.id);
        }
      })());
    }
    // sources outside Prowlarr (Spotnet): asked once with the full query (they match names themselves), no budget, never parked
    for (const x of this.extras) {
      const rec: HedgeResult['perIndexer'][number] = { id: x.id, name: x.name, ms: 0, status: 'pending', count: 0 };
      per.push(rec);
      jobs.push((async () => {
        const s = this.now();
        try {
          const hs = await x.search(q);
          rec.status = 'ok';
          rec.count = hs.length;
          hitsBy.push(hs);
        } catch {
          rec.status = 'error';
        }
        rec.ms = this.now() - s;
      })());
    }
    let timer: NodeJS.Timeout | undefined;
    const deadline = new Promise<'deadline'>((res) => { timer = setTimeout(() => res('deadline'), this.cfg.deadlineMs); timer.unref?.(); });
    const all$ = Promise.allSettled(jobs).then(() => 'all' as const);
    const first = await Promise.race([all$, deadline]);
    if (timer) clearTimeout(timer);
    const complete = first === 'all';
    const hits = this.shape(q, hitsBy.flat());
    const snapshotN = hitsBy.length;
    const late = all$.then(() => {
      const extra = this.shape(q, hitsBy.slice(snapshotN).flat()).filter((h) => !hits.some((x) => x.guid === h.guid));
      this.counters.lateHits += extra.length;
      if (extra.length) {
        this.keepLate(q, extra);
      }
      return extra;
    });
    const ms = this.now() - t0;
    this.durations.push(ms);
    if (this.durations.length > 200) this.durations.shift();
    return { hits, complete, perIndexer: per, ms, late };
  }

  private keepLate(q: HedgeQuery, hits: Hit[]): void {
    this.lateStore.set(JSON.stringify(q), { at: this.now(), hits });
    if (this.lateStore.size > 50) this.lateStore.delete(this.lateStore.keys().next().value as string);
  }

  /** results the deadline missed, kept for the fallback (e.g. the ladder asks again for the same query) */
  lateFor(q: HedgeQuery): Hit[] {
    const e = this.lateStore.get(JSON.stringify(q));
    return e && this.now() - e.at < 10 * 60_000 ? e.hits : [];
  }

  /**
   * The ReleasePrefilter `search` hook: race the arr's interactive search with the hedge. The hedge starts only when the arr has not answered
   * after afterMs; if it has not answered by the deadline either, the hedge's hits are used (pushed through the arr's decision engine) and the
   * arr's late answer stays available as the fallback.
   */
  hook(): (req: PrefilterRequest, arrSearch: () => Promise<ArrRelease[]>) => Promise<ArrRelease[] | { list: ArrRelease[]; late?: Promise<ArrRelease[]> }> {
    return async (req, arrSearch) => {
      const q = this.enabled ? queryOf(req) : undefined;
      const arrP = arrSearch();
      if (!q) return arrP;
      arrP.catch(() => undefined);
      const t0 = this.now();
      const quick = await Promise.race([arrP.then((l) => ({ l }), (e) => ({ e })), new Promise<'slow'>((r) => { const t = setTimeout(() => r('slow'), this.cfg.afterMs); t.unref?.(); })]);
      if (quick !== 'slow') {
        if ('e' in quick) throw quick.e;
        return quick.l;
      }
      this.counters.hedged++;
      const hedgeP = this.search(q);
      const remaining = Math.max(0, this.cfg.deadlineMs - (this.now() - t0));
      const win = await Promise.race([
        arrP.then((l) => ({ kind: 'arr' as const, l }), () => ({ kind: 'arrfail' as const })),
        hedgeP.then((h) => ({ kind: 'hedge' as const, h })),
        new Promise<{ kind: 'deadline' }>((r) => { const t = setTimeout(() => r({ kind: 'deadline' }), remaining + 50); t.unref?.(); }),
      ]);
      if (win.kind === 'arr') return win.l;
      const h = await hedgeP;
      const rank = (x: Hit) => x;
      this.d.audit?.add({ actor: 'hedged-search', actorName: 'Hedged search', action: 'search.hedge', target: req.label, ok: h.hits.length > 0, detail: { ms: h.ms, hits: h.hits.length, complete: h.complete, indexers: h.perIndexer.map((p) => `${p.name}:${p.status}:${p.count}:${p.ms}ms`), arrSlow: true } });
      if (!h.hits.length) {
        // nothing by the deadline: the arr's answer or the hedge's late indexers, whichever brings releases first. An anime search through the
        // arr can take 75 s+ (several titles, page by page, ~2 s apart) and time out, while the same indexer answers the ID query in < 1 s
        // just after the hedge's 2.5 s deadline (9 Dec, Frieren: NZBgeek "pending" at the deadline, the arr search then timed out at 30 s)
        if (h.complete) return arrP;
        const lateFirst = h.late.then((x) => (x.length ? x : new Promise<Hit[]>(() => undefined)));
        const first = await Promise.race([arrP.then((l) => ({ kind: 'arr' as const, l }), (e: unknown) => ({ kind: 'arrfail' as const, e })), lateFirst.then((x) => ({ kind: 'late' as const, x }))]);
        if (first.kind === 'arr') return first.l;
        if (first.kind === 'late') {
          this.counters.usedHedge++;
          return { list: first.x, late: arrP.then((l) => l, () => [] as ArrRelease[]) };
        }
        const x = await h.late;
        if (x.length) { this.counters.usedHedge++; return { list: x }; }
        throw first.e;
      }
      // the hedge is one ID query; the arr's own search asks more ways and pages (Coco, 10 Dec 2026: 15 hedge hits, all 1080p, vs 102 in
      // Radarr with an approved 2160p). Without a hit at the profile's top resolution, the arr's fuller list is waited for (a few seconds)
      // so speed never costs picture quality
      const topWait = this.cfg.topWaitMs ?? 0;
      const best = Math.max(0, ...h.hits.map((x) => releaseRes(x as ArrRelease)));
      if (topWait > 0 && best < (this.cfg.topRes ?? 2160)) {
        const w0 = this.now();
        const full = await Promise.race([
          arrP.then((l) => l, () => null),
          new Promise<null>((r) => { const t = setTimeout(() => r(null), Math.max(0, topWait - (this.now() - t0))); t.unref?.(); }),
        ]);
        this.d.audit?.add({ actor: 'hedged-search', actorName: 'Hedged search', action: 'search.hedge.wait-arr', target: req.label, ok: !!full?.length, detail: { bestHedgeRes: best, waitedMs: this.now() - w0, arrHits: full?.length ?? null } });
        if (full?.length) {
          // the arr's list decides, but it may ask under other numbers than ours (Sonarr asks for Naruto Shippuden S04E03 as S01E74): our own
          // hits stay for the ladder's first step (27 Dec 2026: nine English ones were dropped here and a French copy was fetched)
          this.keepLate(q, h.hits);
          void h.late.then((x) => { if (x.length) this.keepLate(q, [...h.hits, ...x]); }, () => undefined);
          return full;
        }
      }
      this.counters.usedHedge++;
      const late = arrP.then((l) => l, () => [] as ArrRelease[]);
      const merged = h.hits.map(rank);
      return { list: merged, late };
    };
  }
}

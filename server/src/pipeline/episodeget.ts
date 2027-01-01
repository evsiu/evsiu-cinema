// Round 9 · "Get" one episode — and only that episode — through Sonarr directly (Edison: no automatic downloads; a
// Seerr TV request always asks Sonarr for whole seasons, and opening a show once grabbed 4+ episodes by torrent).
//
//   1. the series in Sonarr (GET /api/v3/series?tvdbId=); missing → GET /api/v3/series/lookup?term=tvdb:<id> and
//      POST /api/v3/series with monitored: true, monitorNewItems: 'none' and addOptions { monitor: 'none',
//      searchForMissingEpisodes: false, searchForCutoffUnmetEpisodes: false } — so adding it monitors and searches
//      nothing by itself;
//   2. that episode's id (GET /api/v3/episode?seriesId=&seasonNumber=; a just-added series fills its episode list
//      asynchronously, so this is retried for a few seconds);
//   3. PUT /api/v3/episode/monitor { episodeIds: [id], monitored: true } — no other episode is touched;
//   4. POST /api/v3/command { name: 'EpisodeSearch', episodeIds: [id] }.
// Every path, query parameter and body is checked against contracts/sonarr-openapi.json (tests/contract/episode.test.ts).
// Per-episode state for the title page / Prepare: hasFile → importing; monitored without a file → being fetched;
// not monitored → "Get".
import type { ArrEndpoint } from '../arr/arrstatus';
import { arrCall, type ArrQuery } from '../arr/arrhttp';
import { airsLaterToday } from '../../../shared/release-gate';
import { sharedReleaseBook } from '../arr/release-book';
import type { PrefilterOutcome, ReleasePrefilter } from './release-prefilter';
import type { TmdbPlace } from './episode-order';
import { isJapaneseAnime } from './release-rank';
import { ThrownGrabs } from './cancel-book';

export interface SonarrEpisode {
  id: number;
  seriesId: number;
  seasonNumber: number;
  episodeNumber: number;
  monitored?: boolean;
  hasFile?: boolean;
  /** the calendar day it airs; a day ahead means no indexer can have it yet (shared/release-gate.ts) */
  airDate?: string | null;
  /** that day plus the series' usual air time: a guess, not when this episode really drops */
  airDateUtc?: string | null;
  title?: string | null;
  /** anime: Sonarr's absolute number (TVDB order), null/absent for other series */
  absoluteEpisodeNumber?: number | null;
}

interface SonarrSeries {
  id?: number;
  title?: string | null;
  /** 'standard' | 'daily' | 'anime' */
  seriesType?: string;
  tvdbId?: number;
  tmdbId?: number;
  monitored?: boolean;
  [k: string]: unknown;
}

export interface EpisodeGetConfig {
  now?: ArrEndpoint;
  /** SONARR_QUALITY_PROFILE_ID / SONARR_ROOT_FOLDER (else Sonarr's first profile / root folder) */
  qualityProfileId?: number;
  rootFolderPath?: string;
  /** tags put on series this adds (the pre-warm tag, so Maintainerr can evict) */
  tags?: number[];
}

/**
 * Sonarr numbers episodes in TVDB order, the UI sends TMDB's. For a standard series the two agree (that is the
 * assumption this file has always made) and the (season, episode) match is the only one. For an anime series TMDB often
 * splits or merges seasons differently, so when the exact pair is missing the absolute number (the count of earlier
 * TMDB episodes + this one, supplied by the caller) picks the episode. Specials (season 0) never match by absolute.
 * When TMDB's numbers run on across seasons (episode-order.ts: Naruto Shippuden S4 is E72-E88) the exact pair is never right, whatever the
 * show's type: the running number is the absolute one, and without absolute numbers the episode's place in the season decides.
 */
export function resolveEpisode(eps: SonarrEpisode[], season: number, episode: number, anime: boolean, place?: TmdbPlace): SonarrEpisode | undefined {
  const absolute = place?.absolute;
  if (place?.running) {
    const at = eps.filter((x) => x.seasonNumber > 0 && x.absoluteEpisodeNumber === absolute);
    if (at.length) return at.length === 1 ? at[0] : undefined;
    return eps.find((x) => x.seasonNumber === season && x.episodeNumber === place.inSeason);
  }
  const exact = eps.find((x) => x.seasonNumber === season && x.episodeNumber === episode);
  if (exact || !anime || !absolute || absolute < 1 || season === 0) return exact;
  const hits = eps.filter((x) => x.seasonNumber > 0 && x.absoluteEpisodeNumber === absolute);
  return hits.length === 1 ? hits[0] : undefined;
}

/** what a whole-show / season cancel did (server/src/pipeline/episodeget.ts cancelSeries) */
export interface SeriesCancelResult {
  found: boolean;
  /** episodes of the request that were stopped (un-monitored, or had a search / queue row / imported file) */
  episodes: number;
  unmonitored: boolean;
  queueRemoved: number;
  commandsCancelled: number;
  filesDeleted: number;
  /** episodes the library already had: left exactly as they are */
  keptInLibrary: number;
  /** the download client's ids (AltMount nzo_id) of the removed / just-grabbed items, for a direct clean-up of its queue */
  downloadIds: string[];
}

export type EpisodeState = 'get' | 'searching' | 'importing';

export class EpisodeGetter {
  /** the dead-release-group pre-filter (release-prefilter.ts); set by the catalog. Unset = the arr's automatic search, as always */
  prefilter?: ReleasePrefilter;
  /** copies our own cancel threw away: not on their way any more, and free to be taken again */
  readonly thrown = new ThrownGrabs((id) => this.prefilter?.forgetGrabs(`sonarr:sonarr:${id}`));
  constructor(private cfg: EpisodeGetConfig, private fetchImpl: typeof fetch = fetch, private sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))) {}

  get enabled(): boolean {
    return !!this.cfg.now;
  }

  private ep(): ArrEndpoint | undefined {
    return this.cfg.now;
  }

  private call<T>(e: ArrEndpoint, method: 'GET' | 'POST' | 'PUT' | 'DELETE', path: string, query: ArrQuery = {}, body?: unknown): Promise<T> {
    return arrCall<T>(this.fetchImpl, e, method, path, query, body, 15_000, 'Sonarr');
  }

  /** the series in Sonarr, or undefined */
  async series(tvdbId: number): Promise<SonarrSeries | undefined> {
    const e = this.ep();
    if (!e) return undefined;
    return (await this.call<SonarrSeries[]>(e, 'GET', '/api/v3/series', { tvdbId })).find((s) => s.tvdbId === tvdbId);
  }

  /** episodes of a season with monitored / hasFile, keyed "s:e" ({} when Sonarr doesn't know the series) */
  async episodeStates(tvdbId: number): Promise<Map<string, { state: EpisodeState; ep: SonarrEpisode }>> {
    const out = new Map<string, { state: EpisodeState; ep: SonarrEpisode }>();
    const e = this.ep();
    const s = e ? await this.series(tvdbId) : undefined;
    if (!e || !s?.id) return out;
    for (const ep of await this.call<SonarrEpisode[]>(e, 'GET', '/api/v3/episode', { seriesId: s.id })) {
      const v = { ep, state: ep.hasFile ? 'importing' : ep.monitored ? 'searching' : ('get' as EpisodeState) };
      out.set(`${ep.seasonNumber}:${ep.episodeNumber}`, v);
      // anime: also addressable by absolute number ("abs:N"), for TMDB numbering that differs from TVDB's
      if (s.seriesType === 'anime' && ep.seasonNumber > 0 && ep.absoluteEpisodeNumber) out.set(`abs:${ep.absoluteEpisodeNumber}`, v);
    }
    return out;
  }

  private async defaults(e: ArrEndpoint, anime = false): Promise<{ qualityProfileId: number; rootFolderPath: string }> {
    const [qp, rf] = await Promise.all([
      this.cfg.qualityProfileId ? Promise.resolve(this.cfg.qualityProfileId) : this.call<{ id: number; name?: string }[]>(e, 'GET', '/api/v3/qualityprofile').then((x) => pickQualityProfile(x, anime)?.id),
      this.cfg.rootFolderPath ? Promise.resolve(this.cfg.rootFolderPath) : this.call<{ path: string }[]>(e, 'GET', '/api/v3/rootfolder').then((x) => x[0]?.path),
    ]);
    if (!qp || !rf) throw new Error('Sonarr has no quality profile or root folder to add the series with');
    return { qualityProfileId: qp, rootFolderPath: rf };
  }

  /** a queue row or a grab of the last 2 minutes (the queue lags a fresh grab by seconds) for this episode */
  private async inFlight(e: ArrEndpoint, seriesId: number, episodeId: number): Promise<boolean> {
    const q = await this.call<{ records?: { episodeId?: number; seriesId?: number; status?: string; trackedDownloadState?: string }[] }>(e, 'GET', '/api/v3/queue', { page: 1, pageSize: 200, seriesIds: seriesId });
    // a failed / failed-pending row is the arr about to move on: that one is searched again
    if ((q.records ?? []).some((r) => r.episodeId === episodeId && !/fail/i.test(`${r.status ?? ''} ${r.trackedDownloadState ?? ''}`))) return true;
    type H = { episodeId?: number; eventType?: string; date?: string; downloadId?: string };
    const h = await this.call<H[] | { records?: H[] }>(e, 'GET', '/api/v3/history/series', { seriesId });
    const rows = (Array.isArray(h) ? h : h.records ?? []).filter((r) => r.episodeId === episodeId && !this.thrown.has(r.downloadId) && Number.isFinite(Date.parse(r.date ?? '')));
    const lastGrab = Math.max(-Infinity, ...rows.filter((r) => /^grabbed$/i.test(r.eventType ?? '')).map((r) => Date.parse(r.date!)));
    if (lastGrab < Date.now() - 120_000) return false;
    // grabbed, then failed (or imported) since: not in flight any more
    return !rows.some((r) => /downloadFailed|Imported/i.test(r.eventType ?? '') && Date.parse(r.date!) >= lastGrab);
  }

  /** the series itself monitored (its seasons and new items untouched); a no-op when it already is */
  private async ensureSeriesMonitored(e: ArrEndpoint, seriesId: number): Promise<boolean> {
    const cur = await this.call<SonarrSeries>(e, 'GET', `/api/v3/series/${seriesId}`);
    if (cur.monitored !== false) return false;
    await this.call<unknown>(e, 'PUT', `/api/v3/series/${seriesId}`, {}, { ...cur, monitored: true });
    return true;
  }

  /** add the series monitoring nothing and searching nothing (the episode is monitored on its own afterwards) */
  private async addSeries(e: ArrEndpoint, tvdbId: number): Promise<SonarrSeries> {
    // the lookup can return several results (a remake, a similarly named show): only the one with exactly this TVDB id counts
    const found = (await this.call<SonarrSeries[]>(e, 'GET', '/api/v3/series/lookup', { term: `tvdb:${tvdbId}` })).find((x) => x.tvdbId === tvdbId);
    if (!found) throw Object.assign(new Error(`Sonarr can't find TVDB ${tvdbId}`), { status: 404 });
    const anime = isAnimeSeries(found);
    const d = await this.defaults(e, anime);
    const body: SonarrSeries = {
      ...found,
      id: undefined,
      // anime: absolute numbering and the anime profile, as Seerr adds it (Sonarr's lookup always says 'standard')
      ...(anime ? { seriesType: 'anime' } : {}),
      monitored: true,
      monitorNewItems: 'none',
      seasonFolder: true,
      qualityProfileId: d.qualityProfileId,
      rootFolderPath: d.rootFolderPath,
      tags: this.cfg.tags ?? [],
      // every season unmonitored too: nothing is wanted until an episode is
      seasons: Array.isArray(found.seasons) ? (found.seasons as { seasonNumber: number }[]).map((x) => ({ ...x, monitored: false })) : undefined,
      addOptions: { monitor: 'none', searchForMissingEpisodes: false, searchForCutoffUnmetEpisodes: false },
    };
    delete body.id;
    return this.call<SonarrSeries>(e, 'POST', '/api/v3/series', {}, body);
  }

  /**
   * Monitor and search exactly one episode. Returns what happened; throws when Sonarr isn't reachable or doesn't know
   * the show / episode.
   */
  async getEpisode(tvdbId: number, season: number, episode: number, place?: TmdbPlace, opts: { noteKey?: string; audioLang?: string; yours?: string[]; out?: boolean; /** when the person asked: a cancel since then ends the search */ askedAt?: number; /** the app's own numbers, when `season` / `episode` are already Sonarr's (a special) */ asked?: { season: number; episode: number } } = {}): Promise<{ seriesId: number; episodeId: number; /** its numbers in Sonarr, and so in the file's name and in Jellyfin */ season: number; episode: number; added: boolean; alreadyHad: boolean; wasMonitored: boolean; unreleased?: { date?: string }; airsLater?: boolean; prefilter?: PrefilterOutcome; inFlight?: boolean }> {
    const e = this.ep();
    if (!e) throw Object.assign(new Error('This server can’t get shows yet. Ask the person who runs it.'), { status: 503 });
    let s = await this.series(tvdbId);
    let added = false;
    if (!s?.id) {
      s = await this.addSeries(e, tvdbId);
      added = true;
    }
    const seriesId = s.id!;
    let ep: SonarrEpisode | undefined;
    // a just-added series gets its episode list from Sonarr's refresh a moment later
    for (let i = 0; i < (added ? 12 : 1) && !ep; i++) {
      if (i) await this.sleep(750);
      if (!place?.running) ep = (await this.call<SonarrEpisode[]>(e, 'GET', '/api/v3/episode', { seriesId, seasonNumber: season })).find((x) => x.seasonNumber === season && x.episodeNumber === episode);
      // anime: TMDB's season/episode may not exist in TVDB's order; fall back to the absolute number over the whole series
      if (!ep && place && (place.running || s.seriesType === 'anime')) ep = resolveEpisode(await this.call<SonarrEpisode[]>(e, 'GET', '/api/v3/episode', { seriesId }), season, episode, s.seriesType === 'anime', place);
    }
    if (!ep) throw Object.assign(new Error(`Sonarr has no S${season}E${episode}${place && (place.running || s.seriesType === 'anime') ? ` (absolute ${place.absolute})` : ''} for this show`), { status: 404 });
    const at = { season: ep.seasonNumber, episode: ep.episodeNumber };
    if (ep.hasFile) return { seriesId, episodeId: ep.id, ...at, added, alreadyHad: true, wasMonitored: !!ep.monitored };
    if (!ep.monitored) await this.call<unknown>(e, 'PUT', '/api/v3/episode/monitor', {}, { episodeIds: [ep.id], monitored: true });
    // the SERIES must be monitored too, or Sonarr refuses every release for it ("[Permanent] Series is not monitored"). Sonarr turns a series
    // added with addOptions.monitor 'none' off by itself during its post-add refresh (9 Dec, Frieren: the known-good release pushed back
    // was refused in 30 ms, and a 2.5 min search fetched the very same release). Seasons and new items stay unmonitored: only this
    // episode is wanted. Read fresh: the add's own answer predates that refresh.
    await this.ensureSeriesMonitored(e, seriesId).catch(() => undefined);
    // not aired yet: it stays monitored (Sonarr grabs it when it airs, and the wanted sweeper searches it) but no search is issued now
    // (`out`: TMDB's air day has come, or the date can't be trusted: remembered under Sonarr's id for the re-searches)
    if (opts.out) sharedReleaseBook().mark(`ep:${ep.id}`);
    const gate = sharedReleaseBook().episode(ep);
    if (gate.unreleased) return { seriesId, episodeId: ep.id, ...at, added, alreadyHad: false, wasMonitored: !!ep.monitored, unreleased: { date: gate.date } };
    // already on its way (a whole-show / season request or an earlier Get grabbed it): a second search would only spend indexer queries and,
    // when every result is the release already grabbed, end in a false "not found". The queue row is the arr's own truth; any read error
    // falls through to the normal search.
    if (!added && (await this.inFlight(e, seriesId, ep.id).catch(() => false))) return { seriesId, episodeId: ep.id, ...at, added, alreadyHad: false, wasMonitored: !!ep.monitored, inFlight: true };
    const pre = await this.checkedSearch(e, s, ep, tvdbId, opts.asked?.season ?? season, opts.asked?.episode ?? episode, opts);
    return { seriesId, episodeId: ep.id, ...at, added, alreadyHad: false, wasMonitored: !!ep.monitored, ...(airsLaterToday(ep, Date.now()) ? { airsLater: true } : {}), ...(pre ? { prefilter: pre } : {}) };
  }

  /**
   * The checked pick for one episode: our search, the health check of each copy, a grab of the best live one (release-prefilter.ts);
   * Sonarr's own EpisodeSearch only when that did not handle it (off, nothing usable in its window, any hiccup)
   */
  private async checkedSearch(e: ArrEndpoint, s: SonarrSeries, ep: SonarrEpisode, tvdbId: number, season: number, episode: number, opts: { noteKey?: string; audioLang?: string; yours?: string[]; askedAt?: number }): Promise<PrefilterOutcome | undefined> {
    // `season` / `episode` are the app's numbers (the key a copy checked ahead is kept under); releases are named and judged by Sonarr's
    const [sn, en] = [ep.seasonNumber, ep.episodeNumber];
    const seriesId = s.id!;
    let pre: PrefilterOutcome | undefined;
    if (this.prefilter?.enabled) {
      const tag = `S${String(sn).padStart(2, '0')}E${String(en).padStart(2, '0')}`;
      pre = await this.prefilter.searchAndGrab({ kind: 'sonarr', app: 'sonarr', e, seriesId, itemId: ep.id, label: `${s.title ?? `series ${seriesId}`} ${tag}`, ledgerScope: s.tmdbId ? `tmdb:${s.tmdbId}` : `tvdb:${tvdbId}`, season: sn, episode: en, noteKey: opts.noteKey, askedAt: opts.askedAt, background: !!opts.noteKey, resolveKey: s.tmdbId ? `tv:${s.tmdbId}:${season}:${episode}` : undefined, ids: { tvdbId, tmdbId: s.tmdbId, imdbId: (s as { imdbId?: string }).imdbId, title: s.title ?? undefined, year: (s as { year?: number }).year, alt: ((s as { alternateTitles?: { title?: string }[] }).alternateTitles ?? []).map((a) => a.title ?? '').filter(Boolean), anime: s.seriesType === 'anime', absolute: ep.absoluteEpisodeNumber ?? undefined }, bothAudio: isJapaneseAnime(s), lang: { ...(opts.audioLang ? { want: opts.audioLang } : {}), original: (s as { originalLanguage?: { name?: string } }).originalLanguage?.name, ...(opts.yours ? { yours: opts.yours } : {}) } });
    }
    if (!pre?.handled) await this.call<unknown>(e, 'POST', '/api/v3/command', {}, { name: 'EpisodeSearch', episodeIds: [ep.id] });
    return pre;
  }

  /**
   * The Researcher's re-search of one episode stuck in "Searching" (research.ts episodeSearch): the same checked pick as a Get, never
   * Sonarr's unchecked EpisodeSearch first (11 Dec 2026: the film re-search grabbed taken-down copies that way; episodes did the same).
   * Nothing happens for an episode that has its file, is not wanted, has not aired, or already has a copy on its way.
   */
  async researchEpisode(seriesId: number, episodeId: number, keyFor?: (tmdbId: number | undefined, season: number, episode: number) => string | undefined): Promise<{ searched: boolean; tmdbId?: number; season?: number; episode?: number; noteKey?: string; prefilter?: PrefilterOutcome; reason?: string }> {
    const e = this.ep();
    if (!e) return { searched: false, reason: 'Sonarr is not configured' };
    const s = await this.call<SonarrSeries>(e, 'GET', `/api/v3/series/${seriesId}`);
    const ep = await this.call<SonarrEpisode>(e, 'GET', `/api/v3/episode/${episodeId}`);
    if (!s?.id || !ep?.id) return { searched: false, reason: 'unknown to Sonarr' };
    const noteKey = keyFor?.(s.tmdbId, ep.seasonNumber, ep.episodeNumber);
    const at = { tmdbId: s.tmdbId, season: ep.seasonNumber, episode: ep.episodeNumber, ...(noteKey ? { noteKey } : {}) };
    if (ep.hasFile || ep.monitored === false) return { searched: false, ...at, reason: ep.hasFile ? 'has its file' : 'not wanted' };
    if (sharedReleaseBook().episode(ep).unreleased) return { searched: false, ...at, reason: 'not aired yet' };
    if (await this.inFlight(e, seriesId, ep.id).catch(() => false)) return { searched: false, ...at, reason: 'a copy is on its way' };
    const pre = await this.checkedSearch(e, s, ep, s.tvdbId ?? 0, ep.seasonNumber, ep.episodeNumber, { noteKey });
    return { searched: true, ...at, ...(pre ? { prefilter: pre } : {}) };
  }

  /**
   * Cancel one episode's fetch and leave nothing behind: stop a queued/running search for it, drop its queue row (removed
   * from the downloader too, NOT blocklisted: asking for it again later may use the same release), un-monitor it so no sweeper
   * or the arr's own search brings it back, and — only when the caller says it is safe (the library does not hold it yet) —
   * delete the file Sonarr already imported. Nothing else of the show is touched.
   */
  async cancelEpisode(tvdbId: number, season: number, episode: number, opts: { place?: TmdbPlace; deleteFile: boolean }): Promise<{ found: boolean; unmonitored: boolean; queueRemoved: number; commandsCancelled: number; fileDeleted: boolean; downloadIds: string[] }> {
    const e = this.ep();
    const none = { found: false, unmonitored: false, queueRemoved: 0, commandsCancelled: 0, fileDeleted: false, downloadIds: [] as string[] };
    if (!e) return none;
    const s = await this.series(tvdbId);
    if (!s?.id) return none;
    const all = await this.call<(SonarrEpisode & { episodeFileId?: number })[]>(e, 'GET', '/api/v3/episode', { seriesId: s.id });
    const ep = resolveEpisode(all, season, episode, s.seriesType === 'anime', opts.place) as (SonarrEpisode & { episodeFileId?: number }) | undefined;
    if (!ep) return none;
    const out = { ...none, found: true, downloadIds: [] as string[] };
    // un-monitor first: nothing may start a new search for it while the rest is cleaned up
    if (ep.monitored) {
      await this.call<unknown>(e, 'PUT', '/api/v3/episode/monitor', {}, { episodeIds: [ep.id], monitored: false });
      out.unmonitored = true;
    }
    // a search for it that has not finished
    const cmds = await this.call<{ id: number; name?: string; status?: string; body?: { episodeIds?: number[] } }[]>(e, 'GET', '/api/v3/command').catch(() => []);
    for (const c of cmds) {
      if (c.name !== 'EpisodeSearch' || !['queued', 'started'].includes(c.status ?? '') || !c.body?.episodeIds?.includes(ep.id)) continue;
      await this.call(e, 'DELETE', `/api/v3/command/${c.id}`).then(() => out.commandsCancelled++, () => undefined);
    }
    // its download queue row(s): stop the transfer, forget it, no blocklist
    const q = await this.call<{ records?: { id: number; episodeId?: number; downloadId?: string }[] }>(e, 'GET', '/api/v3/queue', { page: 1, pageSize: 200 }).catch(() => ({ records: [] }));
    for (const r of q.records ?? []) {
      if (r.episodeId !== ep.id) continue;
      if (r.downloadId) { out.downloadIds.push(r.downloadId); this.thrown.saw(r.downloadId, ep.id); }
      await this.call(e, 'DELETE', `/api/v3/queue/${r.id}`, { removeFromClient: true, blocklist: false, skipRedownload: true }).then(() => { out.queueRemoved++; if (r.downloadId) this.thrown.throw([r.downloadId]); }, () => undefined);
    }
    out.downloadIds.push(...(await this.recentGrabs(e, s.id, [ep.id], ep.seasonNumber)));
    out.downloadIds = [...new Set(out.downloadIds)];
    // what was already imported for this request
    if (opts.deleteFile && ep.hasFile && ep.episodeFileId) {
      await this.call(e, 'DELETE', `/api/v3/episodefile/${ep.episodeFileId}`).then(() => (out.fileDeleted = true), () => undefined);
    }
    return out;
  }

  /**
   * Cancel a whole show's request (or one season of it) and leave nothing of it behind: the episodes the library does NOT have are
   * un-monitored, their running searches (EpisodeSearch / SeasonSearch / SeriesSearch) stopped, their queue rows (single episodes and
   * season packs) removed from the downloader without a blocklist, and the files Sonarr already imported for them deleted. An episode the
   * library already had (`keep`) is never touched, and neither is a file older than `importedWithinMs` (not this request's).
   */
  /** `grabbed` history of these episodes in the last 30 min: the download client's ids (the arr's queue lags a fresh grab by seconds) */
  private async recentGrabs(e: ArrEndpoint, seriesId: number, episodeIds: number[], season?: number): Promise<string[]> {
    const rows = await this.call<{ eventType?: string; date?: string; downloadId?: string; episodeId?: number }[]>(e, 'GET', '/api/v3/history/series', { seriesId, seasonNumber: season }).catch(() => []);
    const want = new Set(episodeIds);
    const cut = Date.now() - 30 * 60_000;
    const mine = (Array.isArray(rows) ? rows : []).filter((h) => h.eventType === 'grabbed' && !!h.downloadId && want.has(h.episodeId ?? -1) && (Date.parse(h.date ?? '') || 0) >= cut);
    for (const h of mine) this.thrown.saw(h.downloadId!, h.episodeId!);
    return mine.map((h) => h.downloadId!);
  }

  async cancelSeries(tvdbId: number, opts: { season?: number; keep: (season: number, episode: number) => boolean; deleteFiles: boolean; importedWithinMs?: number; now?: number }): Promise<SeriesCancelResult> {
    const out: SeriesCancelResult = { found: false, episodes: 0, unmonitored: false, queueRemoved: 0, commandsCancelled: 0, filesDeleted: 0, keptInLibrary: 0, downloadIds: [] };
    const e = this.ep();
    if (!e) return out;
    const s = await this.series(tvdbId);
    if (!s?.id) return out;
    out.found = true;
    const all = await this.call<(SonarrEpisode & { episodeFileId?: number })[]>(e, 'GET', '/api/v3/episode', { seriesId: s.id });
    const scope = all.filter((x) => opts.season === undefined || x.seasonNumber === opts.season);
    // what the library already had is not this request's: never un-monitored, never deleted
    const have = scope.filter((x) => opts.keep(x.seasonNumber, x.episodeNumber));
    out.keptInLibrary = have.length;
    const mine = scope.filter((x) => !opts.keep(x.seasonNumber, x.episodeNumber));
    const mineIds = new Set(mine.map((x) => x.id));
    const keptFiles = new Set(have.map((x) => x.episodeFileId).filter((x): x is number => !!x));
    const touched = new Set<number>();
    // 1. un-monitor first: nothing may start a new search for them while the rest is cleaned up
    const monitored = mine.filter((x) => x.monitored);
    if (monitored.length) {
      await this.call<unknown>(e, 'PUT', '/api/v3/episode/monitor', {}, { episodeIds: monitored.map((x) => x.id), monitored: false });
      out.unmonitored = true;
      for (const x of monitored) touched.add(x.id);
    }
    // 2. searches that have not finished: one episode's, a season's, the whole series'
    const cmds = await this.call<{ id: number; name?: string; status?: string; body?: { episodeIds?: number[]; seriesId?: number; seasonNumber?: number } }[]>(e, 'GET', '/api/v3/command').catch(() => []);
    for (const c of Array.isArray(cmds) ? cmds : []) {
      if (!['queued', 'started'].includes(c.status ?? '')) continue;
      const b = c.body ?? {};
      const hit =
        (c.name === 'EpisodeSearch' && (b.episodeIds ?? []).some((i) => mineIds.has(i))) ||
        (c.name === 'SeasonSearch' && b.seriesId === s.id && (opts.season === undefined || b.seasonNumber === opts.season)) ||
        (c.name === 'SeriesSearch' && b.seriesId === s.id);
      if (hit) await this.call(e, 'DELETE', `/api/v3/command/${c.id}`).then(() => out.commandsCancelled++, () => undefined);
    }
    // 3. their download queue rows (single episodes and season packs): stop the transfer, forget it, no blocklist
    const q = await this.call<{ records?: { id: number; seriesId?: number; episodeId?: number; seasonNumber?: number; downloadId?: string }[] }>(e, 'GET', '/api/v3/queue', { page: 1, pageSize: 1000 }).catch(() => ({ records: [] }));
    for (const r of q.records ?? []) {
      if (r.seriesId !== s.id) continue;
      const ours = r.episodeId === undefined ? opts.season === undefined || r.seasonNumber === opts.season || r.seasonNumber === undefined : mineIds.has(r.episodeId);
      if (!ours) continue;
      if (r.downloadId) { out.downloadIds.push(r.downloadId); if (r.episodeId) this.thrown.saw(r.downloadId, r.episodeId); }
      await this.call(e, 'DELETE', `/api/v3/queue/${r.id}`, { removeFromClient: true, blocklist: false, skipRedownload: true }).then(() => { out.queueRemoved++; if (r.episodeId) touched.add(r.episodeId); if (r.downloadId) this.thrown.throw([r.downloadId]); }, () => undefined);
    }
    // 3b. grabs the arr has not queued yet (its queue lags the client by seconds): the grabbed history names the client's ids too
    out.downloadIds.push(...(await this.recentGrabs(e, s.id, [...mineIds], opts.season)));
    out.downloadIds = [...new Set(out.downloadIds)];
    // 4. what was already imported for this request (never a file the library already had, nor one that also holds a kept episode)
    if (opts.deleteFiles) {
      const files = await this.call<{ id: number; dateAdded?: string }[]>(e, 'GET', '/api/v3/episodefile', { seriesId: s.id }).catch(() => []);
      const added = new Map((Array.isArray(files) ? files : []).map((f) => [f.id, Date.parse(f.dateAdded ?? '') || 0]));
      const since = (opts.now ?? Date.now()) - (opts.importedWithinMs ?? 24 * 3_600_000);
      const done = new Set<number>();
      for (const x of mine) {
        const fid = x.episodeFileId;
        if (!x.hasFile || !fid || done.has(fid) || keptFiles.has(fid)) continue;
        const at = added.get(fid);
        if (!at || at < since) continue; // unknown or old import: not this request's, left alone
        done.add(fid);
        await this.call(e, 'DELETE', `/api/v3/episodefile/${fid}`).then(() => { out.filesDeleted++; touched.add(x.id); }, () => undefined);
      }
    }
    out.episodes = touched.size;
    return out;
  }
}

export function episodeGetConfigFromEnv(env: NodeJS.ProcessEnv, now?: ArrEndpoint, tags?: number[]): EpisodeGetConfig {
  return {
    now,
    qualityProfileId: env.SONARR_QUALITY_PROFILE_ID ? Number(env.SONARR_QUALITY_PROFILE_ID) : undefined,
    rootFolderPath: env.SONARR_ROOT_FOLDER || undefined,
    tags,
  };
}

/** tmdbep-<tmdb>-<season>-<episode> → numbers */
/**
 * The episode a show request will be watched from first: episode 1 of the lowest season asked for (season 1 for "all"; specials, season 0, are
 * not a first episode). The fallback of startEpisodeIdFor.
 */
export function firstEpisodeIdFor(tmdb: number, seasons?: number[] | 'all'): string {
  const asked = Array.isArray(seasons) ? seasons.filter((n) => Number.isInteger(n) && n > 0) : [];
  return `tmdbep-${tmdb}-${asked.length ? Math.min(...asked) : 1}-1`;
}

/**
 * The ONE episode a show / season request (no episode named) fetches: where this profile is in the series, not always S1E1.
 * (6 Dec 2026: a show was requested while S3E5 was being watched; S1E1 jumped the queue and the S3E6 Get waited 89 s behind 18 other episodes.)
 *   · the profile's most recently touched episode (season > 0) that is not finished: that one (resume);
 *   · finished: the next one in that season, or E1 of the next season (season sizes from Seerr/TMDB when known);
 *   · nothing watched, the series finished, or the pick falls outside the asked seasons: firstEpisodeIdFor.
 */
export function startEpisodeIdFor(
  tmdb: number,
  seasons: number[] | 'all' | undefined,
  watched: { season?: number; episode?: number; played: boolean; updatedAt: number; playedAt?: number }[],
  seasonSizes?: Map<number, number>,
): string {
  const fallback = firstEpisodeIdFor(tmdb, seasons);
  const last = watched
    .filter((w) => (w.season ?? 0) > 0 && (w.episode ?? 0) > 0)
    .sort((a, b) => Math.max(b.updatedAt, b.playedAt ?? 0) - Math.max(a.updatedAt, a.playedAt ?? 0))[0];
  if (!last) return fallback;
  let season = last.season!;
  let episode = last.episode!;
  if (last.played) {
    const size = seasonSizes?.get(season);
    if (size === undefined || episode < size) episode += 1;
    else {
      const later = [...(seasonSizes?.entries() ?? [])].filter(([n, c]) => n > season && c > 0).map(([n]) => n).sort((a, b) => a - b)[0];
      if (later === undefined) return fallback; // the last episode of the last season: a rewatch starts at the beginning
      season = later;
      episode = 1;
    }
  }
  const asked = Array.isArray(seasons) ? seasons.filter((n) => Number.isInteger(n) && n > 0) : [];
  if (asked.length && !asked.includes(season)) return fallback;
  return `tmdbep-${tmdb}-${season}-${episode}`;
}

/**
 * The Sonarr quality profile a series the BFF adds gets (SONARR_QUALITY_PROFILE_ID wins). WEB-1080p (TRaSH, recyclarr-synced: streaming
 * tiers, x265-HD / bad dual groups / not-original-language at -10000) first, then HD-1080p, then the first one. The old `find` over both
 * names took whichever Sonarr listed first, which is the generic HD-1080p (id 4, no penalties): on 6 Dec 2026 a series added that way
 * grabbed Italian-first MULTI x265 WEBRip packs that WEB-1080p rejects.
 * "Best available (4K first)" (deploy/truenas/best-quality-profile.py: 4K WEB with Dolby Vision / HDR10+ / Atmos, 1080p only when no 4K
 * exists) wins over all of them once it has been created, so the app's own adds follow the same best-quality rule as Seerr's.
 */
export function pickQualityProfile<T extends { id: number; name?: string }>(profiles: T[], anime = false): T | undefined {
  // anime: "Best available (anime)" (best-quality-profile.py --anime) lets a 1080p release with both dubs beat a 4K upscale
  for (const rx of [...(anime ? [/^Best available \(anime\)$/i] : []), /^Best available \(4K first\)$/i, /^WEB-1080p$/i, /^HD-1080p$/i]) {
    const hit = profiles.find((p) => rx.test(p.name ?? ''));
    if (hit) return hit;
  }
  return profiles[0];
}

/**
 * Anime by what Sonarr's lookup says about the show (TVDB): the "Anime" genre, or Japanese animation. Sonarr's lookup reports every
 * show as 'standard', so a series the app added never got the anime type (absolute numbering) or profile (Frieren, 8 Dec 2026).
 */
export function isAnimeSeries(s: { seriesType?: string; genres?: unknown; originalLanguage?: unknown }): boolean {
  if (s.seriesType === 'anime') return true;
  const genres = Array.isArray(s.genres) ? s.genres.map((g) => String(g).toLowerCase()) : [];
  const lang = String((s.originalLanguage as { name?: string } | undefined)?.name ?? '').toLowerCase();
  return genres.includes('anime') || (lang === 'japanese' && genres.includes('animation'));
}

export function parseTmdbEpisode(id: string | undefined): { tmdb: number; season: number; episode: number } | null {
  const m = id?.match(/^tmdbep-(\d+)-(\d+)-(\d+)$/);
  return m ? { tmdb: Number(m[1]), season: Number(m[2]), episode: Number(m[3]) } : null;
}

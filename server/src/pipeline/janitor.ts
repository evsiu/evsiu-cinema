// Ephemeral library: the janitor removes streamed titles from the NAS once they've done their job (owner: "we don't
// permanently store any TV shows or music or movies on our NAS — except images and personal stuff"). qBittorrent and
// the arrs already drop the *torrents* after their seed goals; this removes the *library files*.
//
// Every JANITOR_EVERY_MIN (30) minutes, first run JANITOR_FIRST_MIN (5) after start:
//   1. Jellyfin's Played / positions of every profile are pulled into the progress ledger (so a film watched in
//      Swiftfin / Infuse counts); if Jellyfin can't be read, nothing is deleted that run;
//   2. Radarr / Sonarr are read (movies with files, series, episode files, queue, root folders);
//   3. shared/janitor-policy.ts decides (time-based only, never tied to finishing: idle 12 h since the last play by anyone,
//      unstarted 24 h after import; an active viewer's episode and the next one are never touched; anything downloading
//      in the arr is skipped; anything being played or downloaded to a device right now is held by the keep guard; only
//      files inside JANITOR_ROOTS *and* the arr's own root folders);
//   4. JANITOR=on: Radarr DELETE /api/v3/movie/{id}?deleteFiles=true&addImportExclusion=false
//                  Sonarr DELETE /api/v3/episodefile/{id}, then PUT /api/v3/episode/monitor { monitored: false }
//                         (so Sonarr doesn't grab it again); a finished series DELETE /api/v3/series/{id}
//                         ?deleteFiles=true&addImportListExclusion=false
//                  Seerr  for every title that left completely: DELETE /api/v1/request/{id} for its requests, then
//                         DELETE /api/v1/media/{id} — the app shows it "On demand" again and it can be requested anew
//                  Jellyfin: a scan of the affected libraries; the BFF's caches of those titles are dropped
//      JANITOR=dry: the same plan, logged and audited (once per item), nothing deleted. JANITOR=off: nothing.
// The progress ledger is never touched: a re-request brings the title back under a new Jellyfin item id and the
// ledger writes every profile's position back (server/src/catalog/progress.ts onIndexChange / reconcileTitle).
//
// Sports replays (Watch replay → Sportarr, /media/sports) follow the same time rules through their own path (deps.replays,
// shared/replay-retention.ts): Sportarr forgets the event file and Jellyfin deletes the item and the file (JANITOR_REPLAYS=off
// leaves them alone). /media/sports isn't in the default JANITOR_ROOTS, so a Sonarr series pointing there is still skipped.
// Requests that never reached Radarr / Sonarr (Seerr says "processing" but no arr has the title) are cleared after
// JANITOR_STALE_WANTED_DAYS too, so "Requested by You" never holds a request that can't arrive.
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { API } from '../../../shared/api';
import { keepSet, keptBy } from '../../../shared/protect';
import { insideRoots, janitorPlan, type JanitorWantedMovie, type JanitorMode, type JanitorMovieInput, type JanitorPlan, type JanitorSeriesInput, type PlanItem } from '../../../shared/janitor-policy';
import { keepEntriesHold, rowActivity, type KeepEntry, type LedgerRow } from '../../../shared/ledger';
import type { ClearMediaView, JanitorOnNasView, ManageDeleteView, ManageItem, ManageView, JanitorPlanView, JanitorRunView, JanitorStatus, TitleDetail } from '../../../shared/types';
import type { ArrEndpoint } from '../arr/arrstatus';
import { arrCall, type ArrQuery } from '../arr/arrhttp';
import { HttpError } from '../errors';
import { parseTitleId, tmdbTitleId } from '../catalog/map';
import type { SeerrClient, SeerrMediaInfo, SeerrRequest } from '../upstream/seerr';
import { createHash, randomBytes } from 'node:crypto';
import { envOff } from '../envparse';
import { replayLeavesAt, replaysDue, type ReplayCopy } from '../../../shared/replay-retention';

export interface JanitorConfig {
  mode: JanitorMode;
  everyMin: number;
  firstMin: number;
  finishedGraceH: number;
  unstartedDays: number;
  idleDays: number;
  /** episodes kept after a viewer's place (KEEP_NEXT_EPISODES, 1) */
  nextEpisodes: number;
  /** days a released, monitored movie with no file may wait in Radarr (JANITOR_STALE_WANTED_DAYS, 3) */
  staleWantedDays: number;
  roots: string[];
  /** FULL_CLEAR_DELETE=on: the second key the "clear all downloaded media" action needs (the first is JANITOR=on); default off */
  fullClearDelete: boolean;
  /** JANITOR_REPLAYS (default on): sports replays leave on the same idle / unstarted windows */
  replays: boolean;
}

const num = (v: string | undefined, d: number, min = 0) => {
  const n = Number(v);
  return v !== undefined && v !== '' && Number.isFinite(n) && n >= min ? n : d;
};

/**
 * JANITOR=on|dry|off (default on), JANITOR_EVERY_MIN, JANITOR_FIRST_MIN, JANITOR_ROOTS and the retention windows (phase 2 item 8: short and
 * time-based, never tied to finishing): JANITOR_IDLE_H (12, since the last activity, finished or not), JANITOR_UNSTARTED_H (24, after the
 * import). JANITOR_FINISHED_GRACE_H is still read but no longer used (8 Dec 2026: the finish rule was dropped).
 * The older JANITOR_IDLE_DAYS / JANITOR_UNSTARTED_DAYS still work when the hour variable is not set.
 */
export function janitorConfigFromEnv(env: NodeJS.ProcessEnv = process.env): JanitorConfig {
  const m = (env.JANITOR ?? 'on').toLowerCase();
  return {
    mode: envOff(m) ? 'off' : m === 'dry' ? 'dry' : 'on',
    everyMin: num(env.JANITOR_EVERY_MIN, 30, 1),
    firstMin: num(env.JANITOR_FIRST_MIN, 5, 0),
    finishedGraceH: num(env.JANITOR_FINISHED_GRACE_H, 2),
    unstartedDays: env.JANITOR_UNSTARTED_H !== undefined && env.JANITOR_UNSTARTED_H !== '' ? num(env.JANITOR_UNSTARTED_H, 24) / 24 : num(env.JANITOR_UNSTARTED_DAYS, 1),
    idleDays: env.JANITOR_IDLE_H !== undefined && env.JANITOR_IDLE_H !== '' ? num(env.JANITOR_IDLE_H, 12) / 24 : num(env.JANITOR_IDLE_DAYS, 0.5),
    nextEpisodes: Math.floor(num(env.KEEP_NEXT_EPISODES, 1)),
    staleWantedDays: num(env.JANITOR_STALE_WANTED_DAYS, 3),
    fullClearDelete: (env.FULL_CLEAR_DELETE ?? 'off').toLowerCase() === 'on',
    replays: !envOff((env.JANITOR_REPLAYS ?? 'on').toLowerCase()),
    roots: (env.JANITOR_ROOTS ?? '/media/movies,/media/tv').split(',').map((x) => x.trim().replace(/\/+$/, '')).filter((x) => x.startsWith('/') && x.length > 1),
  };
}

export interface ArrInstance {
  /** "radarr", "sonarr" */
  name: string;
  kind: 'radarr' | 'sonarr';
  e: ArrEndpoint;
}

export interface AuditLike {
  add(e: { actor?: string; actorName?: string; action: string; target?: string; ip?: string; ok?: boolean; detail?: Record<string, unknown> }): void;
}

export interface JanitorDeps {
  instances: ArrInstance[];
  seerr: SeerrClient | null;
  /** every profile's ledger rows */
  ledgerRows: () => LedgerRow[];
  /** the ledger's own keep list (ProgressService.keepSet = shared/ledger keepEntries): in-progress rows and the queued-next episode, a second guard beside protect.keepSet; asked for the janitor's own idle window (a title idle longer than that leaves, as policy says) */
  keepEntries?: (sinceDays: number, now: number) => KeepEntry[];
  /** pull Jellyfin's Played / positions of every profile into the ledger; throws when Jellyfin can't be read */
  syncJellyfin?: () => Promise<void>;
  /**
   * Remove the Jellyfin items of what was deleted (DELETE /Items/{id}): a whole movie / series that left the NAS, or
   * single episodes. Returns the item ids removed. A scan alone keeps items whose library folder is now empty.
   */
  removeJellyfinItems?: (r: { kind: 'movie' | 'tv'; tmdbId: number; whole: boolean; episodes?: { season: number; episode: number }[] }) => Promise<string[]>;
  /**
   * My List survives a title leaving the NAS. A Jellyfin favourite dies with the Jellyfin item, and Seerr's media reset
   * drops the title's watchlist rows (they cascade with the media row), so who had it on their list is asked BEFORE the
   * removal (Seerr user ids), and `restoreMyList` puts it back on each of those Seerr watchlists afterwards.
   */
  myListHolders?: (g: { kind: 'movie' | 'tv'; tmdbId: number }) => Promise<number[]>;
  restoreMyList?: (g: { kind: 'movie' | 'tv'; tmdbId: number; title: string }, seerrUserIds: number[]) => Promise<void>;
  /** Jellyfin library scan (catalog.jf.refreshLibraries) */
  refreshLibrary: (kind: 'movie' | 'tv') => Promise<unknown>;
  /** what is streaming at this very moment (bytes or a report in the last two minutes), any profile, device downloads included: a row removal never pulls the file out from under it */
  playingNow?: () => KeepEntry[];
  /** drop the BFF's cached pages / index for these titles ("movie:123", "tv:456") */
  afterRemoval: (keys: string[]) => void;
  audit: AuditLike;
  /** zk-manage: read-only sizes of the caches the app keeps (shown in Manage storage; never deleted from there) */
  cacheSizes?: () => Promise<{ label: string; bytes: number; note: string }[]>;
  /** sports replays on the NAS (server/src/sports/replay-store.ts); absent when Sportarr isn't set up */
  replays?: { list(): Promise<ReplayCopy[]>; remove(c: ReplayCopy): Promise<{ sportarr: boolean; jellyfinItems: string[] }> };
  /** the other versions of films (pipeline/cuts.ts), on the replays' clock */
  versions?: { clean(o: { idleDays: number; unstartedDays: number; dry?: boolean }): Promise<{ tmdbId: number; cut: string; release?: string }[]> };
  fetchImpl?: typeof fetch;
  log?: (msg: string, detail?: Record<string, unknown>) => void;
}

interface RadarrMovie {
  id: number;
  tmdbId?: number;
  title?: string;
  path?: string;
  hasFile?: boolean;
  sizeOnDisk?: number;
  added?: string;
  movieFile?: { id?: number; path?: string; size?: number; dateAdded?: string };
  monitored?: boolean;
  digitalRelease?: string;
  physicalRelease?: string;
}
interface SonarrSeries {
  id: number;
  tmdbId?: number;
  tvdbId?: number;
  title?: string;
  path?: string;
  added?: string;
  statistics?: { episodeFileCount?: number };
}
interface SonarrEpisode {
  id: number;
  seasonNumber: number;
  episodeNumber: number;
  episodeFileId?: number;
  hasFile?: boolean;
  monitored?: boolean;
}
interface SonarrEpisodeFile {
  id: number;
  seasonNumber?: number;
  path?: string;
  size?: number;
  dateAdded?: string;
}

const ms = (s?: string) => {
  const t = s ? Date.parse(s) : NaN;
  return Number.isFinite(t) && t > 0 ? t : undefined;
};

/** run `f` over a list, at most `n` at a time, answers in the list's order */
async function mapPool<T, R>(list: T[], n: number, f: (x: T) => Promise<R>): Promise<R[]> {
  const out = new Array<R>(list.length);
  let i = 0;
  await Promise.all(Array.from({ length: Math.min(n, list.length) }, async () => {
    while (i < list.length) {
      const at = i++;
      out[at] = await f(list[at]!);
    }
  }));
  return out;
}

export class Janitor {
  /** the clock (tests advance it) */
  clock: () => number = Date.now;
  lastRun: JanitorRunView | null = null;
  nextRunAt: number | null = null;
  private cached: { at: number; plan: JanitorPlan } | null = null;
  private running: Promise<JanitorRunView> | null = null;
  private refreshing: Promise<unknown> | null = null;
  private timers: ReturnType<typeof setTimeout>[] = [];
  private started = false;
  /** dry mode audits an item once, not every run */
  private dryAudited = new Set<string>();
  private fetchImpl: typeof fetch;

  constructor(readonly cfg: JanitorConfig, private d: JanitorDeps) {
    this.fetchImpl = d.fetchImpl ?? fetch;
  }

  get enabled(): boolean {
    return this.d.instances.length > 0;
  }

  private call<T>(e: ArrEndpoint, method: 'GET' | 'PUT' | 'DELETE', path: string, query: ArrQuery = {}, body?: unknown): Promise<T> {
    return arrCall<T>(this.fetchImpl, e, method, path, query, body, method === 'GET' ? 15_000 : 60_000);
  }

  private async queueRows(e: ArrEndpoint): Promise<{ id?: number; movieId?: number; seriesId?: number }[]> {
    return (await this.call<{ records?: { id?: number; movieId?: number; seriesId?: number }[] }>(e, 'GET', '/api/v3/queue', { page: 1, pageSize: 1000 }))?.records ?? [];
  }

  private async queued(e: ArrEndpoint, field: 'movieId' | 'seriesId'): Promise<Set<number>> {
    return new Set((await this.queueRows(e)).map((r) => r[field]).filter((x): x is number => typeof x === 'number'));
  }

  /** downloads still running for a title that is being removed end with it: the arr forgets the title, so nothing else would ever clear them */
  private async dropQueue(i: ArrInstance, arrId: number, who: Record<string, unknown>, target: string): Promise<void> {
    try {
      const rows = (await this.queueRows(i.e)).filter((r) => (i.kind === 'radarr' ? r.movieId : r.seriesId) === arrId && typeof r.id === 'number');
      for (const r of rows) await this.call(i.e, 'DELETE', `/api/v3/queue/${r.id}`, { removeFromClient: true, blocklist: false });
      if (rows.length) this.d.audit.add({ ...who, action: 'janitor.queue.clear', target, ok: true, detail: { app: i.name, rows: rows.length } });
    } catch (e) {
      this.d.audit.add({ ...who, action: 'janitor.queue.clear', target, ok: false, detail: { app: i.name, error: (e as Error).message.slice(0, 200) } });
    }
  }

  private async roots(e: ArrEndpoint): Promise<string[]> {
    const rf = await this.call<{ path?: string }[]>(e, 'GET', '/api/v3/rootfolder');
    return (rf ?? []).map((r) => (r.path ?? '').replace(/\/+$/, '')).filter((p) => p.startsWith('/') && p.length > 1);
  }

  /** what the arrs have on disk right now; `only` ("movie:123", "tv:456") reads just those titles, so removing one never re-reads a whole library */
  async inputs(only?: ReadonlySet<string>): Promise<{ movies: JanitorMovieInput[]; series: JanitorSeriesInput[] }> {
    const movies: JanitorMovieInput[] = [];
    const series: JanitorSeriesInput[] = [];
    const wants = (kind: 'movie' | 'tv') => !only || [...only].some((k) => k.startsWith(`${kind}:`));
    await Promise.all(this.d.instances.map(async (inst) => {
      if (!wants(inst.kind === 'radarr' ? 'movie' : 'tv')) return;
      const one = only?.size === 1 ? Number([...only][0]!.split(':')[1]) : undefined;
      const [roots, queue, list] = await Promise.all([
        this.roots(inst.e),
        this.queued(inst.e, inst.kind === 'radarr' ? 'movieId' : 'seriesId'),
        inst.kind === 'radarr' ? this.call<RadarrMovie[]>(inst.e, 'GET', '/api/v3/movie', one ? { tmdbId: one } : {}) : this.call<SonarrSeries[]>(inst.e, 'GET', '/api/v3/series'),
      ]);
      if (inst.kind === 'radarr') {
        for (const m of list as RadarrMovie[]) {
          if (!m.hasFile || !m.tmdbId || !m.path || (only && !only.has(`movie:${m.tmdbId}`))) continue;
          movies.push({
            app: inst.name, arrId: m.id, tmdbId: m.tmdbId, title: m.title ?? `TMDB ${m.tmdbId}`, path: m.path, filePath: m.movieFile?.path, sizeBytes: m.movieFile?.size ?? m.sizeOnDisk ?? 0,
            importedAt: ms(m.movieFile?.dateAdded) ?? ms(m.added), downloading: queue.has(m.id), arrRoots: roots,
          });
        }
        return;
      }
      const shows = (list as SonarrSeries[]).filter((x) => x.path && (!only || only.has(`tv:${x.tmdbId}`)));
      const read = await mapPool(shows, 6, async (s): Promise<JanitorSeriesInput> => {
        const [eps, files] = await Promise.all([
          this.call<SonarrEpisode[]>(inst.e, 'GET', '/api/v3/episode', { seriesId: s.id }),
          (s.statistics?.episodeFileCount ?? 1) > 0 ? this.call<SonarrEpisodeFile[]>(inst.e, 'GET', '/api/v3/episodefile', { seriesId: s.id }) : Promise.resolve([] as SonarrEpisodeFile[]),
        ]);
        const counts: Record<number, number> = {};
        for (const e of eps) if (e.seasonNumber > 0) counts[e.seasonNumber] = Math.max(counts[e.seasonNumber] ?? 0, e.episodeNumber);
        return {
          app: inst.name, arrId: s.id, tmdbId: s.tmdbId || undefined, tvdbId: s.tvdbId || undefined, title: s.title ?? `Series ${s.id}`, path: s.path!, downloading: queue.has(s.id),
          wanted: eps.some((e) => e.monitored && !e.hasFile), episodeCounts: counts, addedAt: ms(s.added), arrRoots: roots,
          files: files.map((f) => {
            const mine = eps.filter((e) => e.episodeFileId === f.id).sort((a, b) => a.episodeNumber - b.episodeNumber);
            return { fileId: f.id, season: f.seasonNumber ?? mine[0]?.seasonNumber ?? 0, episodes: mine.map((e) => e.episodeNumber), episodeIds: mine.map((e) => e.id), path: f.path ?? '', sizeBytes: f.size ?? 0, importedAt: ms(f.dateAdded) };
          }).filter((f) => f.episodes.length > 0),
        };
      });
      series.push(...read);
    }));
    return { movies, series };
  }

  /** Radarr movies with no file (requests that never arrived): the policy's stale-wanted rule */
  async wantedMovies(): Promise<JanitorWantedMovie[]> {
    const out: JanitorWantedMovie[] = [];
    for (const inst of this.d.instances) {
      if (inst.kind !== 'radarr') continue;
      const [roots, queue, list] = await Promise.all([this.roots(inst.e), this.queued(inst.e, 'movieId'), this.call<RadarrMovie[]>(inst.e, 'GET', '/api/v3/movie')]);
      for (const m of list) {
        if (m.hasFile || !m.tmdbId || !m.path) continue;
        const home = [ms(m.digitalRelease), ms(m.physicalRelease)].filter((x): x is number => x !== undefined);
        out.push({ app: inst.name, arrId: m.id, tmdbId: m.tmdbId, title: m.title ?? `TMDB ${m.tmdbId}`, path: m.path, monitored: m.monitored !== false, downloading: queue.has(m.id), addedAt: ms(m.added), releasedAt: home.length ? Math.min(...home) : undefined, arrRoots: roots });
      }
    }
    return out;
  }

  /** the plan as of now (reads the arrs) */
  async plan(): Promise<JanitorPlan> {
    const [{ movies, series }, wanted] = await Promise.all([this.inputs(), this.wantedMovies()]);
    const plan = janitorPlan(this.d.ledgerRows(), movies, series, { now: this.clock(), finishedGraceH: this.cfg.finishedGraceH, unstartedDays: this.cfg.unstartedDays, idleDays: this.cfg.idleDays, nextEpisodes: this.cfg.nextEpisodes, roots: this.cfg.roots, wanted, staleWantedDays: this.cfg.staleWantedDays });
    this.cached = { at: this.clock(), plan };
    return plan;
  }

  /** the ledger's keep list (keepEntries) holds this target? Never throws: a broken keep list must not turn a guard off silently, so an error holds the item */
  private ledgerKeeps(t: { kind: 'movie' | 'episode' | 'series'; tmdbId?: number; tvdbId?: number; season?: number; episodes?: number[] }): KeepEntry | { reason: string } | undefined {
    if (!this.d.keepEntries) return undefined;
    try {
      return keepEntriesHold(this.d.keepEntries(this.cfg.idleDays, this.clock()), t);
    } catch {
      return { reason: 'keep list unreadable' };
    }
  }

  private titleIdOf(i: { kind: string; tmdbId?: number }): string | undefined {
    return i.tmdbId ? tmdbTitleId(i.kind === 'movie' ? 'movie' : 'tv', i.tmdbId) : undefined;
  }

  private view(p: JanitorPlan): Pick<JanitorStatus, 'plan' | 'onNas' | 'totalBytes' | 'skipped'> {
    const iso = (t: number) => new Date(t).toISOString();
    const plan: JanitorPlanView[] = p.due.map((i) => ({ titleId: this.titleIdOf(i), kind: i.kind, title: i.title, sizeBytes: i.sizeBytes, action: i.action, reason: i.reason, why: i.why, at: iso(i.at) }));
    const onNas: JanitorOnNasView[] = p.onNas.map((x) => ({ titleId: this.titleIdOf(x), kind: x.kind, title: x.title, sizeBytes: x.sizeBytes, leavesAt: x.leavesAt === null ? null : iso(x.leavesAt), why: x.why, reason: x.reason }));
    return { plan, onNas, totalBytes: p.onNas.reduce((n, x) => n + x.sizeBytes, 0), skipped: p.skipped.length };
  }

  async status(): Promise<JanitorStatus> {
    const base = { mode: this.cfg.mode, enabled: this.enabled, nextRunAt: this.nextRunAt && this.cfg.mode !== 'off' ? new Date(this.nextRunAt).toISOString() : null, lastRun: this.lastRun, rules: { finishedGraceH: this.cfg.finishedGraceH, unstartedDays: this.cfg.unstartedDays, idleDays: this.cfg.idleDays, everyMin: this.cfg.everyMin, roots: this.cfg.roots } };
    if (!this.enabled) return { ...base, plan: [], onNas: [], totalBytes: 0, skipped: 0 };
    return { ...base, ...this.view(await this.plan()) };
  }

  /** "Leaves the NAS …" for a title page, from the last plan (never waits on the arrs) */
  annotate<T extends TitleDetail>(t: T): T {
    const pid = parseTitleId(t.id);
    if (!this.cached || !pid || pid.src !== 'tmdb') return t;
    if (this.started && this.clock() - this.cached.at > 10 * 60_000) this.refresh();
    const key = pid.kind === 'movie' ? `movie:tmdb:${pid.tmdbId}` : `ep:tmdb:${pid.tmdbId}`;
    const e = this.cached.plan.onNas.find((x) => x.key === key || (pid.kind === 'tv' && x.kind === 'series' && x.tmdbId === pid.tmdbId));
    if (!e || e.leavesAt === null || this.cfg.mode === 'off') return t;
    return { ...t, nasLeaves: { at: new Date(Math.max(e.leavesAt, this.clock())).toISOString(), why: e.why, ...(e.first ? { episode: e.first } : {}) } };
  }

  private refresh(): void {
    if (this.refreshing || !this.enabled) return;
    this.refreshing = this.plan().catch(() => null).finally(() => (this.refreshing = null));
  }

  /** one run (schedule or "Clean up now"); concurrent callers share it */
  run(trigger: 'schedule' | 'manual', actor?: { id: string; name: string; ip?: string }): Promise<JanitorRunView> {
    this.running ??= this.runNow(trigger, actor).finally(() => (this.running = null));
    return this.running;
  }

  private async runNow(trigger: 'schedule' | 'manual', actor?: { id: string; name: string; ip?: string }): Promise<JanitorRunView> {
    const mode = this.cfg.mode;
    const out: JanitorRunView = { at: new Date(this.clock()).toISOString(), trigger, mode, done: 0, freedBytes: 0, errors: [], actions: [] };
    const who = actor ? { actor: actor.id, actorName: actor.name, ip: actor.ip } : { actor: 'janitor', actorName: 'Janitor' };
    if (mode === 'off' || !this.enabled) {
      out.held = mode === 'off' ? 'JANITOR=off' : 'Radarr / Sonarr are not configured';
      this.lastRun = out;
      return out;
    }
    // 1. what Jellyfin knows (other apps' Played / positions) goes into the ledger first; without it, nothing goes
    if (this.d.syncJellyfin) {
      try {
        await this.d.syncJellyfin();
      } catch (e) {
        out.held = `Jellyfin's watch state couldn't be read (${(e as Error).message}) — nothing removed this run`;
      }
    }
    let plan: JanitorPlan;
    try {
      plan = await this.plan();
    } catch (e) {
      out.errors.push(`Radarr / Sonarr couldn't be read: ${(e as Error).message}`);
      out.held ??= 'Radarr / Sonarr couldn’t be read — nothing removed this run';
      this.finish(out, who, trigger);
      return out;
    }
    const dry = mode === 'dry' || !!out.held;
    await this.execute(plan.due, dry, out, who, trigger, { prefix: 'janitor', guard: true });
    await this.cleanReplays(dry, out, who, trigger);
    try {
      for (const v of (await this.d.versions?.clean({ idleDays: this.cfg.idleDays, unstartedDays: this.cfg.unstartedDays, dry })) ?? []) this.d.audit.add({ ...who, action: 'janitor.delete-version', target: `movie:${v.tmdbId}~${v.cut}`, ok: true, detail: { release: v.release, trigger, ...(dry ? { dryRun: true } : {}) } });
    } catch (e) {
      out.errors.push(`Film versions couldn't be read: ${(e as Error).message.slice(0, 200)}`);
    }
    await this.cleanDeadRequests(dry, out, who, trigger);
    this.finish(out, who, trigger);
    return out;
  }

  /** sports replays whose time is up (shared/replay-retention.ts), removed through Sportarr + Jellyfin; a list that can't be read removes nothing */
  private async cleanReplays(dry: boolean, out: JanitorRunView, who: Record<string, unknown>, trigger: 'schedule' | 'manual'): Promise<void> {
    if (!this.d.replays || !this.cfg.replays) return;
    let copies: ReplayCopy[];
    try {
      copies = await this.d.replays.list();
    } catch (e) {
      out.errors.push(`Sports replays couldn't be read: ${(e as Error).message.slice(0, 200)}`);
      return;
    }
    for (const { copy, at, why } of replaysDue(copies, this.clock(), { idleDays: this.cfg.idleDays, unstartedDays: this.cfg.unstartedDays })) {
      const detail = { why, path: copy.path, sizeBytes: copy.sizeBytes, eventId: copy.eventId, fileId: copy.fileId, items: copy.itemIds, dueAt: new Date(at).toISOString(), mode: this.cfg.mode, trigger };
      if (dry) {
        const k = `replay:${copy.id}`;
        if (trigger === 'manual' || !this.dryAudited.has(k)) this.d.audit.add({ ...who, action: 'janitor.delete-replay', target: copy.id, ok: true, detail: { ...detail, dryRun: true, ...(out.held ? { held: out.held } : {}) } });
        this.dryAudited.add(k);
        out.actions.push({ title: copy.title, action: 'delete-replay', reason: why, ok: true, dry: true });
        continue;
      }
      await this.removeReplay(copy, 'janitor', who, out, detail);
    }
  }

  private async removeReplay(copy: ReplayCopy, prefix: string, who: Record<string, unknown>, out: { errors: string[]; done?: number; freedBytes: number; actions?: JanitorRunView['actions'] }, detail: Record<string, unknown> = {}): Promise<boolean> {
    try {
      const r = await this.d.replays!.remove(copy);
      this.d.audit.add({ ...who, action: `${prefix}.delete-replay`, target: copy.id, ok: true, detail: { ...detail, title: copy.title, path: copy.path, sizeBytes: copy.sizeBytes, ...r } });
      out.actions?.push({ title: copy.title, action: 'delete-replay', reason: String(detail.why ?? 'removed'), ok: true, dry: false });
      if (out.done !== undefined) out.done++;
      out.freedBytes += copy.sizeBytes;
      return true;
    } catch (e) {
      out.errors.push(`${copy.title}: ${(e as Error).message.slice(0, 200)}`);
      this.d.audit.add({ ...who, action: `${prefix}.delete-replay`, target: copy.id, ok: false, detail: { ...detail, title: copy.title, error: (e as Error).message.slice(0, 200) } });
      out.actions?.push({ title: copy.title, action: 'delete-replay', reason: String(detail.why ?? 'removed'), ok: false, dry: false });
      return false;
    }
  }

  /**
   * Requests Seerr still calls pending / processing that no Radarr / Sonarr has at all (Seerr never handed them over, or the arr entry was
   * removed by hand), older than JANITOR_STALE_WANTED_DAYS: the request and Seerr's media row are cleared, so the title shows as On demand
   * again and "Requested by You" doesn't hold a request that can never arrive. Anything an arr still has is the stale-wanted rule's business.
   */
  private async cleanDeadRequests(dry: boolean, out: JanitorRunView, who: Record<string, unknown>, trigger: 'schedule' | 'manual'): Promise<void> {
    const seerr = this.d.seerr;
    if (!seerr) return;
    const radarr = this.d.instances.filter((i) => i.kind === 'radarr');
    const sonarr = this.d.instances.filter((i) => i.kind === 'sonarr');
    let movies: Set<number>;
    let shows: Set<number>;
    let reqs: SeerrRequest[];
    try {
      movies = new Set((await Promise.all(radarr.map((i) => this.call<RadarrMovie[]>(i.e, 'GET', '/api/v3/movie')))).flat().map((m) => m.tmdbId).filter((x): x is number => !!x));
      const ss = (await Promise.all(sonarr.map((i) => this.call<SonarrSeries[]>(i.e, 'GET', '/api/v3/series')))).flat();
      shows = new Set([...ss.map((x) => x.tmdbId), ...ss.map((x) => (x.tvdbId ? -x.tvdbId : 0))].filter((x): x is number => !!x));
      reqs = [];
      for (let skip = 0; skip < 1000; skip += 100) {
        const page = await seerr.requests({ take: 100, skip, filter: 'all', sort: 'added' });
        reqs.push(...(page?.results ?? []));
        if ((page?.results ?? []).length < 100) break;
      }
    } catch (e) {
      out.errors.push(`Old requests couldn't be checked: ${(e as Error).message.slice(0, 200)}`);
      return;
    }
    const now = this.clock();
    const stale = this.cfg.staleWantedDays * 86_400_000;
    const seen = new Set<string>();
    for (const q of reqs) {
      const m = q.media;
      if (!m?.tmdbId || (m.status !== 2 && m.status !== 3)) continue; // pending / processing only
      if (q.status !== 1 && q.status !== 2) continue; // pending approval / approved
      const created = q.createdAt ? Date.parse(q.createdAt) : NaN;
      if (!Number.isFinite(created) || now - created < stale) continue;
      const kind: 'movie' | 'tv' = m.mediaType === 'tv' ? 'tv' : 'movie';
      // only when the arr for that kind is set up: a missing Sonarr says nothing about a show
      if (kind === 'movie' ? !radarr.length || movies.has(m.tmdbId) : !sonarr.length || shows.has(m.tmdbId) || (!!m.tvdbId && shows.has(-m.tvdbId))) continue;
      const k = `${kind}:${m.tmdbId}`;
      if (seen.has(k)) continue;
      seen.add(k);
      const target = tmdbTitleId(kind, m.tmdbId);
      const title = `TMDB ${m.tmdbId}`;
      if (dry) {
        if (trigger === 'manual' || !this.dryAudited.has(`dead:${k}`)) this.d.audit.add({ ...who, action: 'janitor.dead-request', target, ok: true, detail: { requestId: q.id, createdAt: q.createdAt, dryRun: true } });
        this.dryAudited.add(`dead:${k}`);
        out.actions.push({ title, action: 'clear-request', reason: 'never reached Radarr / Sonarr', ok: true, dry: true });
        continue;
      }
      const before = out.errors.length;
      await this.resetSeerr({ kind, tmdbId: m.tmdbId, title }, who, out);
      const ok = out.errors.length === before;
      this.d.audit.add({ ...who, action: 'janitor.dead-request', target, ok, detail: { requestId: q.id, createdAt: q.createdAt } });
      out.actions.push({ title, action: 'clear-request', reason: 'never reached Radarr / Sonarr', ok, dry: false });
      if (ok) this.d.afterRemoval([k]);
    }
  }

  /**
   * Carry out a list of planned removals (the schedule, "Clean up now", and the full clear share this): the keep-guard, the arr deletes,
   * un-monitoring of deleted episodes, Jellyfin item removal, the Seerr reset, the library scan, cache invalidation. `dry` only logs
   * and audits. The progress ledger is never touched. `o.guard` false = no keep-guard (the full clear's own explicit "include what is being watched").
   */
  private async execute(items: PlanItem[], dry: boolean, out: JanitorRunView, who: Record<string, unknown>, trigger: 'schedule' | 'manual', o: { prefix: string; guard: boolean }): Promise<void> {
    const run = this.executeNow(items, dry, out, who, trigger, o);
    if (dry) return run;
    // whole titles leaving: a request for one of them meanwhile waits until this is over (removalOf)
    const done = run.catch(() => undefined);
    const keys = [...new Set(items.filter((i) => i.tmdbId && i.action !== 'delete-episode').map((i) => `${i.action === 'delete-movie' ? 'movie' : 'tv'}:${i.tmdbId}`))];
    for (const k of keys) this.removals.set(k, done);
    void done.then(() => { for (const k of keys) if (this.removals.get(k) === done) this.removals.delete(k); });
    return run;
  }

  private async executeNow(items: PlanItem[], dry: boolean, out: JanitorRunView, who: Record<string, unknown>, trigger: 'schedule' | 'manual', o: { prefix: string; guard: boolean }): Promise<void> {
    const mode = this.cfg.mode;
    const inst = new Map(this.d.instances.map((i) => [i.name, i]));
    const seriesGoing = new Set(items.filter((i) => i.action === 'delete-series').map((i) => `${i.app}:${i.arrId}`));
    const unmonitor = new Map<string, number[]>();
    const removed: PlanItem[] = [];
    const kinds = new Set<'movie' | 'tv'>();
    // who has each whole title on My List, read before anything is deleted (the Jellyfin item, and with it the favourite, goes)
    const holders = new Map<string, number[]>();
    if (!dry) for (const item of items) {
      if (item.action === 'delete-episode' || !item.tmdbId) continue;
      const k = `${item.action === 'delete-movie' ? 'movie' : 'tv'}:${item.tmdbId}`;
      if (!holders.has(k)) holders.set(k, await this.myListHolders({ kind: item.action === 'delete-movie' ? 'movie' : 'tv', tmdbId: item.tmdbId }, out));
    }
    for (const item of items) {
      if (item.action === 'delete-episode' && seriesGoing.has(`${item.app}:${item.arrId}`)) continue;
      const i = inst.get(item.app);
      if (!i) continue;
      const detail: Record<string, unknown> = { reason: item.reason, why: item.why, sizeBytes: item.sizeBytes, app: item.app, arrId: item.arrId, ...(item.fileId ? { fileId: item.fileId } : {}), dueAt: new Date(item.at).toISOString(), mode, trigger };
      const target = this.titleIdOf(item) ?? item.key;
      const action = `${o.prefix}.${item.action}`;
      if (dry) {
        const k = `${item.action}:${item.app}:${item.arrId}:${item.fileId ?? ''}`;
        if (trigger === 'manual' || !this.dryAudited.has(k)) this.d.audit.add({ ...who, action, target, ok: true, detail: { ...detail, dryRun: true, ...(out.held ? { held: out.held } : {}) } });
        this.dryAudited.add(k);
        out.actions.push({ title: item.title, action: item.action, reason: item.why, ok: true, dry: true });
        continue;
      }
      // last line of defence (retention keep set): somebody started playing between the plan and this delete -> this item stays
      const tgt = { kind: item.action === 'delete-movie' ? 'movie' as const : item.action === 'delete-series' ? 'series' as const : 'episode' as const, tmdbId: item.tmdbId, tvdbId: item.tvdbId, season: item.season, episodes: item.episodes };
      const held = !o.guard ? undefined : keptBy(keepSet(this.d.ledgerRows(), { now: this.clock(), activeDays: 0, abandonDays: this.cfg.idleDays, nextEpisodes: this.cfg.nextEpisodes }), tgt);
      // batch 16: the ledger's own keep list (in progress anywhere in the resume window + the queued-next episode) is asked too
      const ledgerHeld = !o.guard || held ? undefined : this.ledgerKeeps(tgt);
      if (held || ledgerHeld) {
        this.d.audit.add({ ...who, action: 'janitor.keep-guard', target, ok: true, detail: { ...detail, heldBy: held ? held.profiles.length : 1, episodes: held ? held.episodes : [], ...(ledgerHeld ? { ledger: ledgerHeld.reason } : {}) } });
        out.actions.push({ title: item.title, action: item.action, reason: 'kept: someone is watching it', ok: true, dry: true });
        continue;
      }
      try {
        if (item.action === 'delete-movie') await this.call(i.e, 'DELETE', `/api/v3/movie/${item.arrId}`, { deleteFiles: true, addImportExclusion: false });
        else if (item.action === 'delete-series') await this.call(i.e, 'DELETE', `/api/v3/series/${item.arrId}`, { deleteFiles: true, addImportListExclusion: false });
        else {
          await this.call(i.e, 'DELETE', `/api/v3/episodefile/${item.fileId}`);
          unmonitor.set(item.app, [...(unmonitor.get(item.app) ?? []), ...(item.episodeIds ?? [])]);
        }
        this.d.audit.add({ ...who, action, target, ok: true, detail });
        out.actions.push({ title: item.title, action: item.action, reason: item.why, ok: true, dry: false });
        out.done++;
        out.freedBytes += item.sizeBytes;
        removed.push(item);
        kinds.add(item.action === 'delete-movie' ? 'movie' : 'tv');
      } catch (e) {
        const msg = `${item.title}: ${(e as Error).message}`;
        out.errors.push(msg);
        this.d.audit.add({ ...who, action, target, ok: false, detail: { ...detail, error: (e as Error).message } });
        out.actions.push({ title: item.title, action: item.action, reason: item.why, ok: false, dry: false });
      }
    }
    // 2. deleted episodes are unmonitored, so Sonarr doesn't fetch them again on its own
    for (const [app, episodeIds] of unmonitor) {
      if (!episodeIds.length) continue;
      try {
        await this.call(inst.get(app)!.e, 'PUT', '/api/v3/episode/monitor', {}, { episodeIds: [...new Set(episodeIds)], monitored: false });
        this.d.audit.add({ ...who, action: 'janitor.unmonitor', target: app, ok: true, detail: { episodeIds, mode, trigger } });
      } catch (e) {
        out.errors.push(`unmonitor (${app}): ${(e as Error).message}`);
        this.d.audit.add({ ...who, action: 'janitor.unmonitor', target: app, ok: false, detail: { episodeIds, error: (e as Error).message } });
      }
    }
    // 3. Seerr: titles that left the NAS completely (no other arr — the 4K one — still has a copy) become requestable
    const { movies: stillMovies, series: stillSeries } = removed.length ? await this.inputs(new Set(removed.filter((r) => r.tmdbId).map((r) => `${r.action === 'delete-movie' ? 'movie' : 'tv'}:${r.tmdbId}`))).catch(() => ({ movies: [] as JanitorMovieInput[], series: [] as JanitorSeriesInput[] })) : { movies: [], series: [] };
    const gone = new Map<string, { kind: 'movie' | 'tv'; tmdbId: number; title: string }>();
    for (const r of removed) {
      if (!r.tmdbId || r.action === 'delete-episode') continue;
      const kind = r.action === 'delete-movie' ? 'movie' : 'tv';
      const still = kind === 'movie' ? stillMovies.some((m) => m.tmdbId === r.tmdbId) : stillSeries.some((s) => s.tmdbId === r.tmdbId);
      if (!still) gone.set(`${kind}:${r.tmdbId}`, { kind, tmdbId: r.tmdbId, title: r.title });
    }
    // 3a. Jellyfin: drop the items explicitly (a scan keeps items whose library folder became empty)
    if (this.d.removeJellyfinItems) {
      const jobs: { kind: 'movie' | 'tv'; tmdbId: number; whole: boolean; episodes?: { season: number; episode: number }[]; title: string }[] = [...gone.values()].map((g) => ({ ...g, whole: true }));
      const eps = new Map<number, { season: number; episode: number }[]>();
      for (const r of removed) if (r.action === 'delete-episode' && r.tmdbId && !gone.has(`tv:${r.tmdbId}`)) eps.set(r.tmdbId, [...(eps.get(r.tmdbId) ?? []), ...(r.episodes ?? []).map((episode) => ({ season: r.season!, episode }))]);
      for (const [tmdbId, list] of eps) jobs.push({ kind: 'tv', tmdbId, whole: false, episodes: list, title: removed.find((r) => r.tmdbId === tmdbId)?.title ?? '' });
      for (const j of jobs) {
        const target = tmdbTitleId(j.kind, j.tmdbId);
        try {
          const items = await this.d.removeJellyfinItems({ kind: j.kind, tmdbId: j.tmdbId, whole: j.whole, episodes: j.episodes });
          this.d.audit.add({ ...who, action: 'janitor.jellyfin.delete', target, ok: true, detail: { items, ...(j.episodes ? { episodes: j.episodes } : {}) } });
        } catch (e) {
          out.errors.push(`Jellyfin (${j.title}): ${(e as Error).message.slice(0, 200)}`);
          this.d.audit.add({ ...who, action: 'janitor.jellyfin.delete', target, ok: false, detail: { error: (e as Error).message.slice(0, 200) } });
        }
      }
    }
    for (const [k, g] of gone) {
      await this.resetSeerr(g, who, out);
      await this.restoreMyList(g, holders.get(k) ?? [], who, out);
    }
    // 4. Jellyfin forgets the files; the BFF drops what it cached about these titles
    for (const kind of kinds) {
      try {
        await this.d.refreshLibrary(kind);
        this.d.audit.add({ ...who, action: 'janitor.jellyfin.refresh', target: kind === 'movie' ? 'movies' : 'tvshows', ok: true });
      } catch (e) {
        out.errors.push(`Jellyfin scan: ${(e as Error).message}`);
        this.d.audit.add({ ...who, action: 'janitor.jellyfin.refresh', target: kind === 'movie' ? 'movies' : 'tvshows', ok: false, detail: { error: (e as Error).message } });
      }
    }
    if (removed.length) {
      this.d.afterRemoval([...new Set(removed.filter((r) => r.tmdbId).map((r) => `${r.action === 'delete-movie' ? 'movie' : 'tv'}:${r.tmdbId}`))]);
      await this.plan().catch(() => null);
    }
  }

  private async resetSeerr(g: { kind: 'movie' | 'tv'; tmdbId: number; title: string }, who: Record<string, unknown>, out: JanitorRunView): Promise<void> {
    const seerr = this.d.seerr;
    if (!seerr) return;
    const target = tmdbTitleId(g.kind, g.tmdbId);
    try {
      const d = g.kind === 'movie' ? await seerr.movie(g.tmdbId) : await seerr.tv(g.tmdbId);
      const mi = d?.mediaInfo as SeerrMediaInfo | undefined;
      if (!mi?.id) return;
      const requests = ((mi.requests ?? []) as { id?: number }[]).map((r) => r.id).filter((x): x is number => typeof x === 'number');
      for (const id of requests) await seerr.deleteRequest(id).catch((e: { status?: number }) => (e.status === 404 ? undefined : Promise.reject(e)));
      await seerr.deleteMedia(mi.id).catch((e: { status?: number }) => (e.status === 404 ? undefined : Promise.reject(e)));
      this.d.audit.add({ ...who, action: 'janitor.seerr.reset', target, ok: true, detail: { mediaId: mi.id, requests } });
    } catch (e) {
      out.errors.push(`Seerr (${g.title}): ${(e as Error).message.slice(0, 200)}`);
      this.d.audit.add({ ...who, action: 'janitor.seerr.reset', target, ok: false, detail: { error: (e as Error).message.slice(0, 200) } });
    }
  }

  /** the Seerr users who have this title on My List; [] when it can't be read (the removal still goes ahead, and says so) */
  private async myListHolders(g: { kind: 'movie' | 'tv'; tmdbId: number }, out: { errors: string[] }): Promise<number[]> {
    if (!this.d.myListHolders) return [];
    try {
      return await this.d.myListHolders(g);
    } catch (e) {
      out.errors.push(`My List (${g.kind}:${g.tmdbId}): ${(e as Error).message.slice(0, 200)}`);
      return [];
    }
  }

  private async restoreMyList(g: { kind: 'movie' | 'tv'; tmdbId: number; title: string }, seerrUserIds: number[], who: Record<string, unknown>, out: { errors: string[] }): Promise<void> {
    if (!seerrUserIds.length || !this.d.restoreMyList) return;
    const target = tmdbTitleId(g.kind, g.tmdbId);
    try {
      await this.d.restoreMyList(g, seerrUserIds);
      this.d.audit.add({ ...who, action: 'janitor.mylist.keep', target, ok: true, detail: { profiles: seerrUserIds.length } });
    } catch (e) {
      out.errors.push(`My List (${g.title}): ${(e as Error).message.slice(0, 200)}`);
      this.d.audit.add({ ...who, action: 'janitor.mylist.keep', target, ok: false, detail: { error: (e as Error).message.slice(0, 200) } });
    }
  }

  private finish(out: JanitorRunView, who: Record<string, unknown>, trigger: 'schedule' | 'manual'): void {
    this.lastRun = out;
    if (trigger === 'manual' || out.done || out.errors.length) this.d.audit.add({ ...who, action: 'janitor.run', ok: !out.errors.length, detail: { mode: out.mode, trigger, done: out.done, freedBytes: out.freedBytes, planned: out.actions.length, errors: out.errors.length, ...(out.held ? { held: out.held } : {}) } });
    if (out.done || out.errors.length || out.held) this.d.log?.('janitor run', { mode: out.mode, trigger, done: out.done, freedBytes: out.freedBytes, errors: out.errors, held: out.held });
  }

  /**
   * Remove one title from the NAS now (an admin's choice on the title page or in Manage storage, or a profile taking it off Continue
   * Watching / Recently played / Ready to play): delete it in every Radarr / Sonarr that has it (files included, no import exclusion: it
   * must load again the next time someone plays it), drop the Jellyfin items, make it requestable again in Seerr, refresh, and let the BFF
   * drop what it cached for it (index, pages, head-store bytes). Works in any janitor mode; it is always audited.
   * `o.forProfile`: a row removal by that profile. Only OTHER profiles' progress (in progress, the queued-next episode, a play open right
   * now) keeps the title; the person removing it has chosen to. Returns `kept` (and deletes nothing) when someone else holds it.
   */
  removeTitle(kind: 'movie' | 'tv', tmdbId: number, actor: { id: string; name: string; ip?: string }, o: { forProfile?: string; action?: string } = {}): Promise<{ title: string; removed: number; freedBytes: number; errors: string[]; kept?: string }> {
    const k = `${kind}:${tmdbId}`;
    // one removal of a title at a time; a request for it meanwhile waits for the end (removalOf), so the tail of the removal (the Seerr
    // reset) can't wipe the new request
    const p = (this.removals.get(k) ?? Promise.resolve()).catch(() => undefined).then(() => this.removeTitleNow(kind, tmdbId, actor, o));
    const mine = p.finally(() => { if (this.removals.get(k) === mine) this.removals.delete(k); });
    mine.catch(() => undefined);
    this.removals.set(k, mine);
    return p;
  }
  private removals = new Map<string, Promise<unknown>>();
  /** the removal of this title that is running now, if any (settles when it is over, never rejects) */
  removalOf(kind: 'movie' | 'tv', tmdbId: number): Promise<void> | undefined {
    return this.removals.get(`${kind}:${tmdbId}`)?.then(() => undefined, () => undefined);
  }

  private async removeTitleNow(kind: 'movie' | 'tv', tmdbId: number, actor: { id: string; name: string; ip?: string }, o: { forProfile?: string; action?: string }): Promise<{ title: string; removed: number; freedBytes: number; errors: string[]; kept?: string }> {
    if (!this.enabled) throw new HttpError(409, 'Radarr / Sonarr are not configured');
    const who = { actor: actor.id, actorName: actor.name, ip: actor.ip };
    const target = tmdbTitleId(kind, tmdbId);
    const prefix = o.action ?? 'janitor.manual';
    const only = new Set([`${kind}:${tmdbId}`]);
    const { movies, series } = await this.inputs(only);
    const hits = kind === 'movie' ? movies.filter((m) => m.tmdbId === tmdbId) : series.filter((x) => x.tmdbId === tmdbId);
    if (!hits.length) {
      if (o.forProfile) return { title: '', removed: 0, freedBytes: 0, errors: [] };
      throw new HttpError(404, 'That title isn’t in your library');
    }
    const out: { title: string; removed: number; freedBytes: number; errors: string[]; kept?: string } = { title: hits[0]!.title, removed: 0, freedBytes: 0, errors: [] };
    if (o.forProfile) {
      const me = o.forProfile;
      const t = kind === 'movie' ? { kind: 'movie' as const, tmdbId } : { kind: 'series' as const, tmdbId, tvdbId: (hits[0] as JanitorSeriesInput).tvdbId };
      const others = this.d.ledgerRows().filter((r) => r.profile !== me);
      let held: string | undefined;
      try {
        held = keptBy(keepSet(others, { now: this.clock(), activeDays: 0, abandonDays: this.cfg.idleDays, nextEpisodes: this.cfg.nextEpisodes }), t)
          ? 'another profile is part-way through it'
          : this.d.keepEntries && keepEntriesHold(this.d.keepEntries(this.cfg.idleDays, this.clock()).filter((e) => e.profile !== me), t)
            ? 'another profile is watching it'
            // this very moment, whoever it is: the same person's TV, or a download being saved to a device
            : this.d.playingNow && keepEntriesHold(this.d.playingNow(), t)
              ? 'it is playing or being saved to a device right now'
              : undefined;
      } catch {
        held = 'the watch list could not be read';
      }
      if (held) {
        this.d.audit.add({ ...who, action: `${prefix}.kept`, target, ok: true, detail: { why: held } });
        return { ...out, kept: held };
      }
    }
    const inst = new Map(this.d.instances.map((i) => [i.name, i]));
    const holders = await this.myListHolders({ kind, tmdbId }, out);
    for (const h of hits) {
      const i = inst.get(h.app);
      if (!i) continue;
      if (h.downloading) await this.dropQueue(i, h.arrId, who, target);
      const size = 'sizeBytes' in h ? h.sizeBytes : (h as JanitorSeriesInput).files?.reduce((n, f) => n + f.sizeBytes, 0) ?? 0;
      try {
        // no import exclusion: an exclusion would outlive the title (a leftover) and this library is load / offload, the title comes back on Play
        if (kind === 'movie') await this.call(i.e, 'DELETE', `/api/v3/movie/${h.arrId}`, { deleteFiles: true, addImportExclusion: false });
        else await this.call(i.e, 'DELETE', `/api/v3/series/${h.arrId}`, { deleteFiles: true, addImportListExclusion: false });
        out.removed++;
        out.freedBytes += size;
        this.d.audit.add({ ...who, action: `${prefix}.${kind === 'movie' ? 'delete-movie' : 'delete-series'}`, target, ok: true, detail: { app: h.app, arrId: h.arrId, sizeBytes: size } });
      } catch (e) {
        out.errors.push(`${h.app}: ${(e as Error).message}`);
        this.d.audit.add({ ...who, action: `${prefix}.${kind === 'movie' ? 'delete-movie' : 'delete-series'}`, target, ok: false, detail: { app: h.app, error: (e as Error).message } });
      }
    }
    if (!out.removed) return out;
    // the same follow-ups as a scheduled removal, once no other arr (the 4K one) still has a copy
    const after = await this.inputs(only).catch(() => ({ movies: [] as JanitorMovieInput[], series: [] as JanitorSeriesInput[] }));
    // (a copy whose delete failed is still there, also when the arrs can't be read again)
    const still = hits.length > out.removed || (kind === 'movie' ? after.movies.some((m) => m.tmdbId === tmdbId) : after.series.some((x) => x.tmdbId === tmdbId));
    if (!still) {
      if (this.d.removeJellyfinItems) {
        try {
          const items = await this.d.removeJellyfinItems({ kind, tmdbId, whole: true });
          this.d.audit.add({ ...who, action: 'janitor.jellyfin.delete', target, ok: true, detail: { items } });
        } catch (e) {
          out.errors.push(`Jellyfin: ${(e as Error).message.slice(0, 200)}`);
          this.d.audit.add({ ...who, action: 'janitor.jellyfin.delete', target, ok: false, detail: { error: (e as Error).message.slice(0, 200) } });
        }
      }
      await this.resetSeerr({ kind, tmdbId, title: out.title }, who, { errors: out.errors } as JanitorRunView);
      await this.restoreMyList({ kind, tmdbId, title: out.title }, holders, who, out);
    }
    try {
      await this.d.refreshLibrary(kind);
    } catch (e) {
      out.errors.push(`Jellyfin scan: ${(e as Error).message}`);
    }
    this.d.afterRemoval([`${kind}:${tmdbId}`]);
    this.cached = null;
    return out;
  }

  private clearTokens = new Map<string, { sig: string; exp: number; who: string }>();

  /**
   * "Clear all downloaded media" (admin): every film and every series that holds downloaded episodes in Radarr / Sonarr, removed from the NAS
   * (files included) with the same steps and audit trail as a janitor run. Two steps and two keys, so it cannot happen by accident:
   *   1. a PREVIEW (dryRun, or no confirm token) reads the arrs and returns the counts, the list, what is skipped and a one-time token;
   *      it deletes nothing and works in any mode, so the screen can always show what the clear would do;
   *   2. the confirmed run needs JANITOR=on (not dry / off) AND FULL_CLEAR_DELETE=on (default off: the same two-key idea as CANARY=on + CANARY_DELETE=on),
   *      the token from step 1 for this same list (the library changed since: preview again), and Jellyfin's watch state saved into the ledger first.
   * Only paths inside JANITOR_ROOTS and the arr's own root folders are touched (personal media elsewhere is never listed); anything still downloading
   * is skipped; what a viewer is part-way through is skipped unless `includeWatching`. The progress ledger (watched marks, resume points, Up Next),
   * Recently played, and the image / art caches are NOT touched: a title requested again resumes where each profile was.
   */
  async clearAll(o: { dryRun?: boolean; confirm?: string; includeWatching?: boolean; actor: { id: string; name: string; ip?: string } }): Promise<ClearMediaView> {
    if (!this.enabled) throw new HttpError(409, 'Radarr / Sonarr are not configured');
    const who = { actor: o.actor.id, actorName: o.actor.name, ip: o.actor.ip };
    const mode = this.cfg.mode;
    const missing: string[] = [];
    if (mode !== 'on') missing.push(mode === 'dry' ? 'JANITOR=on (it is dry: deletes nothing)' : 'JANITOR=on (it is off)');
    if (!this.cfg.fullClearDelete) missing.push('FULL_CLEAR_DELETE=on');
    const gates: ClearMediaView['gates'] = { janitor: mode, fullClearDelete: this.cfg.fullClearDelete, canDelete: missing.length === 0, missing };
    const kept = ['Watched marks, resume points and Continue Watching (the progress ledger)', 'Recently played', 'Pictures and the art cache', 'Anything outside the media folders (personal files)'];
    const { movies, series } = await this.inputs();
    const allowed = (path: string | undefined, arrRoots?: string[]) => insideRoots(path, this.cfg.roots) && (!arrRoots || insideRoots(path, arrRoots));
    const items: PlanItem[] = [];
    const skipped: { title: string; why: string }[] = [];
    const now = this.clock();
    for (const m of movies) {
      if (m.downloading) skipped.push({ title: m.title, why: 'still downloading' });
      else if (!allowed(m.path, m.arrRoots) || (m.filePath && !allowed(m.filePath, m.arrRoots))) skipped.push({ title: m.title, why: 'outside the media folders' });
      else items.push({ key: `movie:tmdb:${m.tmdbId}`, kind: 'movie', action: 'delete-movie', reason: 'finished', why: 'Full clear', at: now, app: m.app, arrId: m.arrId, tmdbId: m.tmdbId, title: m.title, sizeBytes: m.sizeBytes });
    }
    const fileCount = new Map<string, number>();
    for (const x of series) {
      if (!x.files.length) continue; // nothing downloaded: not media on the NAS (a request that has not arrived yet is left alone)
      if (x.downloading) skipped.push({ title: x.title, why: 'still downloading' });
      else if (!allowed(x.path, x.arrRoots) || x.files.some((f) => !allowed(f.path, x.arrRoots))) skipped.push({ title: x.title, why: 'outside the media folders' });
      else {
        items.push({ key: x.tmdbId ? `ep:tmdb:${x.tmdbId}` : `ep:tvdb:${x.tvdbId}`, kind: 'series', action: 'delete-series', reason: 'series-done', why: 'Full clear', at: now, app: x.app, arrId: x.arrId, tmdbId: x.tmdbId, tvdbId: x.tvdbId, title: x.title, sizeBytes: x.files.reduce((n, f) => n + f.sizeBytes, 0) });
        fileCount.set(`${x.app}:${x.arrId}`, x.files.reduce((n, f) => n + f.episodes.length, 0));
      }
    }
    // what a viewer is part-way through stays, unless the admin chose to include it (the same keep-guard the janitor uses)
    const watching = (it: PlanItem) => {
      const t = { kind: it.action === 'delete-movie' ? 'movie' as const : 'series' as const, tmdbId: it.tmdbId, tvdbId: it.tvdbId };
      return keptBy(keepSet(this.d.ledgerRows(), { now, activeDays: 0, abandonDays: this.cfg.idleDays, nextEpisodes: this.cfg.nextEpisodes }), t) ?? this.ledgerKeeps(t);
    };
    const go = o.includeWatching ? items : items.filter((it) => {
      if (!watching(it)) return true;
      skipped.push({ title: it.title, why: 'someone is watching it' });
      return false;
    });
    const view = (extra: Partial<ClearMediaView> = {}): ClearMediaView => ({
      dryRun: true,
      movies: go.filter((i) => i.action === 'delete-movie').length,
      series: go.filter((i) => i.action === 'delete-series').length,
      episodeFiles: go.reduce((n, i) => n + (i.action === 'delete-series' ? fileCount.get(`${i.app}:${i.arrId}`) ?? 0 : 0), 0),
      totalBytes: go.reduce((n, i) => n + i.sizeBytes, 0),
      items: go.map((i) => ({ title: i.title, kind: i.action === 'delete-movie' ? 'movie' as const : 'series' as const, sizeBytes: i.sizeBytes, files: i.action === 'delete-series' ? fileCount.get(`${i.app}:${i.arrId}`) ?? 0 : 1 })),
      skipped,
      gates,
      kept,
      ...extra,
    });
    const sig = createHash('sha256').update(JSON.stringify([go.map((i) => `${i.app}:${i.action}:${i.arrId}`).sort(), !!o.includeWatching])).digest('hex');
    // 1. the preview
    if (o.dryRun || !o.confirm) {
      for (const [t, v] of this.clearTokens) if (v.exp < now) this.clearTokens.delete(t);
      const token = randomBytes(16).toString('hex');
      this.clearTokens.set(token, { sig, exp: now + 10 * 60_000, who: o.actor.id });
      this.d.audit.add({ ...who, action: 'janitor.fullclear.preview', ok: true, detail: { movies: view().movies, series: view().series, totalBytes: view().totalBytes, skipped: skipped.length, canDelete: gates.canDelete, missing } });
      return view({ confirm: token });
    }
    // 2. the confirmed run: the keys, then the token, then the ledger is saved, then the same executor as a janitor run
    if (!gates.canDelete) {
      this.d.audit.add({ ...who, action: 'janitor.fullclear', ok: false, detail: { refused: 'gates closed', missing } });
      throw new HttpError(409, `The full clear is switched off. It needs ${missing.join(' and ')}.`);
    }
    const tok = this.clearTokens.get(o.confirm);
    this.clearTokens.delete(o.confirm);
    if (!tok || tok.exp < now || tok.who !== o.actor.id) throw new HttpError(409, 'The confirmation expired. Preview the clear again.');
    if (tok.sig !== sig) throw new HttpError(409, 'The library changed since the preview. Preview the clear again.');
    const out: JanitorRunView = { at: new Date(now).toISOString(), trigger: 'manual', mode, done: 0, freedBytes: 0, errors: [], actions: [] };
    if (this.d.syncJellyfin) {
      try {
        await this.d.syncJellyfin();
      } catch (e) {
        out.held = `Jellyfin's watch state couldn't be saved first (${(e as Error).message}) — nothing removed`;
      }
    }
    if (out.held) {
      this.d.audit.add({ ...who, action: 'janitor.fullclear', ok: false, detail: { held: out.held } });
      return view({ held: out.held, done: 0, freedBytes: 0, errors: [] });
    }
    await this.execute(go, false, out, who, 'manual', { prefix: 'janitor.fullclear', guard: !o.includeWatching });
    this.lastRun = out;
    this.d.audit.add({ ...who, action: 'janitor.fullclear', ok: !out.errors.length, detail: { done: out.done, freedBytes: out.freedBytes, errors: out.errors.length, includeWatching: !!o.includeWatching } });
    this.cached = null;
    return view({ dryRun: false, done: out.done, freedBytes: out.freedBytes, errors: out.errors });
  }

  // ---------- zk-manage: "Manage storage" (admin) ----------
  /** most titles one Manage delete may carry (MANAGE_DELETE_MAX, 25): more than that is what "Clear all downloaded media" is for */
  get deleteMax(): number {
    return Math.max(1, Math.min(100, Math.floor(Number(process.env.MANAGE_DELETE_MAX) || 25)));
  }

  private gates(): ClearMediaView['gates'] {
    const missing: string[] = [];
    if (this.cfg.mode !== 'on') missing.push(this.cfg.mode === 'dry' ? 'JANITOR=on (it is dry: deletes nothing)' : 'JANITOR=on (it is off)');
    if (!this.cfg.fullClearDelete) missing.push('FULL_CLEAR_DELETE=on');
    return { janitor: this.cfg.mode, fullClearDelete: this.cfg.fullClearDelete, canDelete: missing.length === 0, missing };
  }

  /**
   * Can a delete be undone? Radarr / Sonarr move deleted files to their Recycle Bin (Settings > Media Management) when one is set; the
   * media app has no trash of its own. Reads each arr's config; any failure = unknown (shown as permanent, the safe reading).
   */
  async recycleInfo(): Promise<ManageView['recycle']> {
    const where: string[] = [];
    let known = this.d.instances.length > 0;
    let days: number | undefined;
    for (const inst of this.d.instances) {
      try {
        const c = await this.call<{ recycleBin?: string; recycleBinCleanupDays?: number }>(inst.e, 'GET', '/api/v3/config/mediamanagement');
        if (c?.recycleBin) {
          where.push(`${inst.name}: ${c.recycleBin}`);
          days = Math.max(days ?? 0, Number(c.recycleBinCleanupDays) || 0);
        }
      } catch {
        known = false;
      }
    }
    const recoverable = known && where.length === this.d.instances.length && where.length > 0;
    return { known, recoverable, ...(recoverable ? { days } : {}), where };
  }

  /** who has played what: last play of a title by anyone, and how many profiles are part-way */
  private playInfo(t: { kind: 'movie' | 'series'; tmdbId?: number; tvdbId?: number }): { last: number | null; watching: number } {
    let last = 0;
    const part = new Set<string>();
    for (const r of this.d.ledgerRows()) {
      const same = t.kind === 'movie' ? r.kind === 'movie' && !!t.tmdbId && r.tmdb === t.tmdbId : r.kind === 'episode' && ((!!t.tmdbId && r.tmdb === t.tmdbId) || (!!t.tvdbId && r.tvdb === t.tvdbId));
      if (!same || !(r.positionSec > 0 || r.played)) continue;
      last = Math.max(last, rowActivity(r));
      if (!r.played && r.positionSec > 0 && !r.hidden) part.add(r.profile);
    }
    return { last: last || null, watching: part.size };
  }

  /** one entry per film / series the arrs hold, inside the NAS media folders (the same rules as the full clear) */
  private async manageCandidates(): Promise<{ cands: { item: ManageItem; plan: PlanItem; kept: boolean }[]; outside: number }> {
    const { movies, series } = await this.inputs();
    const now = this.clock();
    const plan = janitorPlan(this.d.ledgerRows(), movies, series, { now, finishedGraceH: this.cfg.finishedGraceH, unstartedDays: this.cfg.unstartedDays, idleDays: this.cfg.idleDays, nextEpisodes: this.cfg.nextEpisodes, roots: this.cfg.roots });
    this.cached = { at: now, plan };
    const leaves = new Map(plan.onNas.map((x) => [x.key, x.leavesAt]));
    const allowed = (path: string | undefined, arrRoots?: string[]) => insideRoots(path, this.cfg.roots) && (!arrRoots || insideRoots(path, arrRoots));
    const iso = (t: number | null | undefined) => (t ? new Date(t).toISOString() : null);
    const keptNow = keepSet(this.d.ledgerRows(), { now, activeDays: 0, abandonDays: this.cfg.idleDays, nextEpisodes: this.cfg.nextEpisodes });
    const cands: { item: ManageItem; plan: PlanItem; kept: boolean }[] = [];
    let outside = 0;
    for (const m of movies) {
      if (!allowed(m.path, m.arrRoots) || (m.filePath && !allowed(m.filePath, m.arrRoots))) { outside++; continue; }
      const pi = this.playInfo({ kind: 'movie', tmdbId: m.tmdbId });
      const key = `movie:tmdb:${m.tmdbId}`;
      const keptBecause = m.downloading ? 'still downloading' : (keptBy(keptNow, { kind: 'movie', tmdbId: m.tmdbId }) ?? this.ledgerKeeps({ kind: 'movie', tmdbId: m.tmdbId })) ? 'someone is watching it' : undefined;
      cands.push({
        kept: !!keptBecause,
        plan: { key, kind: 'movie', action: 'delete-movie', reason: 'finished', why: 'Manage storage', at: now, app: m.app, arrId: m.arrId, tmdbId: m.tmdbId, title: m.title, sizeBytes: m.sizeBytes },
        item: { id: `${m.app}:movie:${m.arrId}`, titleId: this.titleIdOf({ kind: 'movie', tmdbId: m.tmdbId }), kind: 'movie', title: m.title, app: m.app, sizeBytes: m.sizeBytes, files: 1, addedAt: iso(m.importedAt), lastWatchedAt: iso(pi.last), watching: pi.watching, leavesAt: iso(leaves.get(key)), ...(keptBecause ? { protectedWhy: keptBecause } : {}) },
      });
    }
    for (const x of series) {
      if (!x.files.length) continue;
      if (!allowed(x.path, x.arrRoots) || x.files.some((f) => !allowed(f.path, x.arrRoots))) { outside++; continue; }
      const pi = this.playInfo({ kind: 'series', tmdbId: x.tmdbId, tvdbId: x.tvdbId });
      const t = { kind: 'series' as const, tmdbId: x.tmdbId, tvdbId: x.tvdbId };
      const keptBecause = x.downloading ? 'still downloading' : (keptBy(keptNow, t) ?? this.ledgerKeeps(t)) ? 'someone is watching it' : undefined;
      const key = x.tmdbId ? `ep:tmdb:${x.tmdbId}` : `ep:tvdb:${x.tvdbId}`;
      const size = x.files.reduce((n, f) => n + f.sizeBytes, 0);
      const imported = x.files.map((f) => f.importedAt).filter((v): v is number => typeof v === 'number');
      cands.push({
        kept: !!keptBecause,
        plan: { key, kind: 'series', action: 'delete-series', reason: 'series-done', why: 'Manage storage', at: now, app: x.app, arrId: x.arrId, tmdbId: x.tmdbId, tvdbId: x.tvdbId, title: x.title, sizeBytes: size },
        item: { id: `${x.app}:series:${x.arrId}`, titleId: this.titleIdOf({ kind: 'series', tmdbId: x.tmdbId }), kind: 'series', title: x.title, app: x.app, sizeBytes: size, files: x.files.reduce((n, f) => n + f.episodes.length, 0), addedAt: iso(imported.length ? Math.min(...imported) : x.addedAt), lastWatchedAt: iso(pi.last), watching: pi.watching, leavesAt: iso(leaves.get(key)), ...(keptBecause ? { protectedWhy: keptBecause } : {}) },
      });
    }
    return { cands, outside };
  }

  /** sports replays as Manage storage rows ("sports:..." ids); [] when Sportarr isn't set up */
  private async replayCandidates(): Promise<{ item: ManageItem; copy: ReplayCopy }[]> {
    if (!this.d.replays) return [];
    const iso = (t: number | null | undefined) => (t ? new Date(t).toISOString() : null);
    return (await this.d.replays.list()).map((copy) => {
      const leaves = this.cfg.replays && this.cfg.mode !== 'off' ? replayLeavesAt(copy, { idleDays: this.cfg.idleDays, unstartedDays: this.cfg.unstartedDays }) : null;
      return {
        copy,
        item: { id: copy.id, kind: 'replay' as const, title: copy.title, league: copy.league, app: 'sportarr', sizeBytes: copy.sizeBytes, files: 1, addedAt: iso(copy.addedAt), lastWatchedAt: iso(copy.lastPlayedAt), watching: copy.playingNow ? 1 : 0, leavesAt: iso(leaves), ...(copy.playingNow ? { protectedWhy: 'someone is watching it' } : {}) },
      };
    });
  }

  /** GET /api/admin/manage: what is on the NAS that the app manages, with size / age / last watched and what is kept */
  async manageList(): Promise<ManageView> {
    const base = { enabled: this.enabled, mode: this.cfg.mode, gates: this.gates(), deleteMax: this.deleteMax };
    const retention = (r: ManageView['recycle']) => (r.recoverable ? `Deleted files go to the arr Recycle Bin (${r.where.join('; ')})${r.days ? `, emptied after ${r.days} days` : ', until it is emptied by hand'}.` : 'No Recycle Bin is set in Radarr / Sonarr: a delete is permanent (the title can be requested again).');
    if (!this.enabled) return { ...base, items: [], totalBytes: 0, outsideRoots: 0, recycle: { known: false, recoverable: false, where: [] }, caches: [], retentionNote: retention({ known: false, recoverable: false, where: [] }) };
    const [{ cands, outside }, recycle, caches] = await Promise.all([this.manageCandidates(), this.recycleInfo(), this.d.cacheSizes?.().catch(() => []) ?? Promise.resolve([])]);
    const replays = await this.replayCandidates().catch(() => [] as { item: ManageItem; copy: ReplayCopy }[]);
    const items = [...cands.map((c) => c.item), ...replays.map((r) => r.item)].sort((a, b) => b.sizeBytes - a.sizeBytes);
    return { ...base, items, totalBytes: items.reduce((n, i) => n + i.sizeBytes, 0), outsideRoots: outside, recycle, caches, retentionNote: retention(recycle) };
  }

  private manageTokens = new Map<string, { sig: string; exp: number; who: string }>();

  /**
   * Delete the chosen titles from the NAS (admin). Two steps, like the full clear: a PREVIEW (dryRun, or no token) returns exactly what would go,
   * how much space, what is skipped and whether it is recoverable, plus a one-time token (10 minutes, bound to this exact list); the confirmed
   * run needs the token, saves Jellyfin's watch state first, and uses the same executor as the janitor (arr delete with files, un-monitor, Jellyfin
   * item removal, Seerr reset, scan, audit). Titles someone is watching are skipped unless `includeWatching`. Works in any JANITOR mode; the
   * full-clear key (FULL_CLEAR_DELETE) gates only "Clear all downloaded media". Every step is audited (janitor.manage.*).
   */
  async manageDelete(o: { ids: string[]; dryRun?: boolean; confirm?: string; includeWatching?: boolean; actor: { id: string; name: string; ip?: string } }): Promise<ManageDeleteView> {
    if (!this.enabled) throw new HttpError(409, 'Radarr / Sonarr are not configured');
    const ids = [...new Set(o.ids)];
    if (!ids.length) throw new HttpError(400, 'Pick at least one title');
    if (ids.length > this.deleteMax) throw new HttpError(400, `Pick at most ${this.deleteMax} titles at a time`);
    const who = { actor: o.actor.id, actorName: o.actor.name, ip: o.actor.ip };
    const now = this.clock();
    const { cands } = await this.manageCandidates();
    const replays = ids.some((id) => id.startsWith('sports:')) ? await this.replayCandidates() : [];
    const byId = new Map<string, { item: ManageItem; plan?: PlanItem; copy?: ReplayCopy; kept: boolean }>([...cands.map((c) => [c.item.id, c] as const), ...replays.map((r) => [r.item.id, { ...r, kept: !!r.item.protectedWhy }] as const)]);
    const go: { item: ManageItem; plan?: PlanItem; copy?: ReplayCopy }[] = [];
    const skipped: { title: string; why: string }[] = [];
    for (const id of ids) {
      const c = byId.get(id);
      if (!c) skipped.push({ title: id, why: 'no longer in the library, or outside the media folders' });
      else if (c.item.protectedWhy === 'still downloading') skipped.push({ title: c.item.title, why: 'still downloading' });
      else if (c.kept && !o.includeWatching) skipped.push({ title: c.item.title, why: 'someone is watching it' });
      else go.push(c);
    }
    const recycle = await this.recycleInfo();
    const view = (extra: Partial<ManageDeleteView> = {}): ManageDeleteView => ({
      dryRun: true,
      items: go.map((g) => ({ id: g.item.id, title: g.item.title, kind: g.item.kind, sizeBytes: g.item.sizeBytes, files: g.item.files })),
      skipped, totalBytes: go.reduce((n, g) => n + g.item.sizeBytes, 0), recycle, ...extra,
    });
    const sig = createHash('sha256').update(JSON.stringify([go.map((g) => g.item.id).sort(), !!o.includeWatching])).digest('hex');
    if (o.dryRun || !o.confirm) {
      for (const [t, v] of this.manageTokens) if (v.exp < now) this.manageTokens.delete(t);
      const token = randomBytes(16).toString('hex');
      this.manageTokens.set(token, { sig, exp: now + 10 * 60_000, who: o.actor.id });
      this.d.audit.add({ ...who, action: 'janitor.manage.preview', ok: true, detail: { titles: go.length, totalBytes: view().totalBytes, skipped: skipped.length, recoverable: recycle.recoverable } });
      return view({ confirm: token });
    }
    const tok = this.manageTokens.get(o.confirm);
    this.manageTokens.delete(o.confirm);
    if (!tok || tok.exp < now || tok.who !== o.actor.id) throw new HttpError(409, 'The confirmation expired. Look at the list again.');
    if (tok.sig !== sig) throw new HttpError(409, 'The library changed since you looked. Look at the list again.');
    const out: JanitorRunView = { at: new Date(now).toISOString(), trigger: 'manual', mode: this.cfg.mode, done: 0, freedBytes: 0, errors: [], actions: [] };
    if (this.d.syncJellyfin) {
      try {
        await this.d.syncJellyfin();
      } catch (e) {
        out.held = `Jellyfin's watch state couldn't be saved first (${(e as Error).message}) — nothing removed`;
      }
    }
    if (out.held) {
      this.d.audit.add({ ...who, action: 'janitor.manage.delete', ok: false, detail: { held: out.held } });
      return view({ held: out.held, done: 0, freedBytes: 0, errors: [] });
    }
    await this.execute(go.flatMap((g) => (g.plan ? [g.plan] : [])), false, out, who, 'manual', { prefix: 'janitor.manage', guard: !o.includeWatching });
    for (const g of go) if (g.copy) await this.removeReplay(g.copy, 'janitor.manage', who, out, { why: 'Manage storage' });
    this.lastRun = out;
    this.d.audit.add({ ...who, action: 'janitor.manage.delete', ok: !out.errors.length, detail: { titles: go.length, done: out.done, freedBytes: out.freedBytes, errors: out.errors.length, includeWatching: !!o.includeWatching, recoverable: recycle.recoverable } });
    this.cached = null;
    return view({ dryRun: false, done: out.done, freedBytes: out.freedBytes, errors: out.errors });
  }

  /** the schedule: first run after JANITOR_FIRST_MIN, then every JANITOR_EVERY_MIN */
  start(): void {
    if (this.started || this.cfg.mode === 'off' || !this.enabled) return;
    this.started = true;
    const tick = () => {
      this.nextRunAt = this.clock() + this.cfg.everyMin * 60_000;
      void this.run('schedule').catch(() => undefined);
    };
    this.nextRunAt = this.clock() + this.cfg.firstMin * 60_000;
    const first = setTimeout(() => {
      tick();
      const every = setInterval(tick, this.cfg.everyMin * 60_000);
      every.unref?.();
      this.timers.push(every);
    }, this.cfg.firstMin * 60_000);
    first.unref?.();
    this.timers.push(first);
  }

  stop(): void {
    for (const t of this.timers) clearTimeout(t);
    this.timers = [];
    this.started = false;
  }
}

export interface JanitorRouteDeps {
  /** admin profile + 2FA step-up + the admin rate limit (routes5.ts) */
  adminSession: (req: FastifyRequest) => { userId: string; profile: { name: string } };
  ip: (req: FastifyRequest) => string;
  /** per-profile token bucket ("janitor": a few manual runs a minute) */
  limit: (cls: string, who: string) => void;
}

export function registerJanitorRoutes(app: FastifyInstance, jan: Janitor, d: JanitorRouteDeps): void {
  app.get(API.adminJanitor, async (req) => {
    d.adminSession(req);
    try {
      return await jan.status();
    } catch (e) {
      throw new HttpError(502, `Radarr / Sonarr couldn’t be read (${(e as Error).message.slice(0, 120)})`);
    }
  });
  app.post(API.adminJanitorRun, async (req) => {
    const s = d.adminSession(req);
    d.limit('janitor', s.userId);
    return jan.run('manual', { id: s.userId, name: s.profile.name, ip: d.ip(req) });
  });
  app.post(API.adminClearMedia, async (req) => {
    const s = d.adminSession(req);
    const b = (req.body ?? {}) as { dryRun?: unknown; confirm?: unknown; includeWatching?: unknown };
    // the preview only reads; the confirmed delete shares the strict "Clean up now" budget
    d.limit(b.dryRun !== true && typeof b.confirm === 'string' ? 'janitor' : 'clearpreview', s.userId);
    return jan.clearAll({ dryRun: b.dryRun === true, confirm: typeof b.confirm === 'string' ? b.confirm : undefined, includeWatching: b.includeWatching === true, actor: { id: s.userId, name: s.profile.name, ip: d.ip(req) } });
  });
  app.get(API.adminManage, async (req) => {
    d.adminSession(req);
    try {
      return await jan.manageList();
    } catch (e) {
      throw new HttpError(502, `Radarr / Sonarr couldn’t be read (${(e as Error).message.slice(0, 120)})`);
    }
  });
  app.post(API.adminManageDelete, async (req) => {
    const s = d.adminSession(req);
    const b = (req.body ?? {}) as { ids?: unknown; dryRun?: unknown; confirm?: unknown; includeWatching?: unknown };
    d.limit(b.dryRun !== true && typeof b.confirm === 'string' ? 'manage' : 'clearpreview', s.userId);
    const ids = Array.isArray(b.ids) ? b.ids.filter((x): x is string => typeof x === 'string' && x.length < 120) : [];
    return jan.manageDelete({ ids, dryRun: b.dryRun === true, confirm: typeof b.confirm === 'string' ? b.confirm : undefined, includeWatching: b.includeWatching === true, actor: { id: s.userId, name: s.profile.name, ip: d.ip(req) } });
  });
  app.post(API.adminJanitorRemove, async (req) => {
    const s = d.adminSession(req);
    d.limit('janitor', s.userId);
    const id = parseTitleId(String((req.body as { titleId?: unknown } | undefined)?.titleId ?? ''));
    if (!id || id.src !== 'tmdb') throw new HttpError(400, 'Pick a title');
    return jan.removeTitle(id.kind, id.tmdbId, { id: s.userId, name: s.profile.name, ip: d.ip(req) });
  });
}

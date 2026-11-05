// Ephemeral library: the janitor removes streamed titles from the NAS once they've done their job (owner: "we don't
// permanently store any TV shows or music or movies on our NAS — except images and personal stuff"). qBittorrent and
// the arrs already drop the *torrents* after their seed goals; this removes the *library files*.
//
// Every JANITOR_EVERY_MIN (30) minutes, first run JANITOR_FIRST_MIN (5) after start:
//   1. Jellyfin's Played / positions of every profile are pulled into the progress ledger (so a film watched in
//      Swiftfin / Infuse counts); if Jellyfin can't be read, nothing is deleted that run;
//   2. Radarr / Sonarr are read (movies with files, series, episode files, queue, root folders);
//   3. shared/janitor-policy.ts decides (finished by everyone + 24 h, unstarted 7 days after import, idle 3 days;
//      an active viewer's episode and the next 2 are never touched; anything downloading is skipped; only files
//      inside JANITOR_ROOTS *and* the arr's own root folders);
//   4. JANITOR=on: Radarr DELETE /api/v3/movie/{id}?deleteFiles=true&addImportExclusion=false
//                  Sonarr DELETE /api/v3/episodefile/{id}, then PUT /api/v3/episode/monitor { monitored: false }
//                         (so Sonarr doesn't grab it again); a finished series DELETE /api/v3/series/{id}
//                         ?deleteFiles=true&addImportListExclusion=false
//                  Seerr  for every title that left completely: DELETE /api/v1/request/{id} for its requests, then
//                         DELETE /api/v1/media/{id} — the app shows it "On demand" again and it can be requested anew
//                  Jellyfin: a scan of the affected libraries; the BFF's caches of those titles are dropped
//      JANITOR=dry: the same plan, logged and audited (once per item), nothing deleted. JANITOR=off: nothing.
// The progress ledger is never touched: a re-request brings the title back under a new Jellyfin item id and the
// ledger writes every profile's position back (server/src/progress.ts onIndexChange / reconcileTitle).
//
// Sports (Sportarr, /media/sports) are not handled: Sportarr has its own API, and /media/sports isn't in the default
// JANITOR_ROOTS, so a Sonarr series pointing there is skipped too.
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { API } from '../../shared/api';
import { keepSet, keptBy } from '../../shared/protect';
import { janitorPlan, type JanitorMode, type JanitorMovieInput, type JanitorPlan, type JanitorSeriesInput, type PlanItem } from '../../shared/janitor-policy';
import type { LedgerRow } from '../../shared/ledger';
import type { JanitorOnNasView, JanitorPlanView, JanitorRunView, JanitorStatus, TitleDetail } from '../../shared/types';
import type { ArrEndpoint } from './arrstatus';
import { HttpError } from './errors';
import { parseTitleId, tmdbTitleId } from './map';
import type { SeerrClient, SeerrMediaInfo } from './seerr';

export interface JanitorConfig {
  mode: JanitorMode;
  everyMin: number;
  firstMin: number;
  finishedGraceH: number;
  unstartedDays: number;
  idleDays: number;
  /** episodes kept after a viewer's place (KEEP_NEXT_EPISODES, 1) */
  nextEpisodes: number;
  roots: string[];
}

const num = (v: string | undefined, d: number, min = 0) => {
  const n = Number(v);
  return v !== undefined && v !== '' && Number.isFinite(n) && n >= min ? n : d;
};

/**
 * JANITOR=on|dry|off (default on), JANITOR_EVERY_MIN, JANITOR_FIRST_MIN, JANITOR_ROOTS and the retention windows (phase 2 item 8: short and
 * time-based): JANITOR_FINISHED_GRACE_H (2), JANITOR_IDLE_H (12, since the last activity), JANITOR_UNSTARTED_H (24, after the import).
 * The older JANITOR_IDLE_DAYS / JANITOR_UNSTARTED_DAYS still work when the hour variable is not set.
 */
export function janitorConfigFromEnv(env: NodeJS.ProcessEnv = process.env): JanitorConfig {
  const m = (env.JANITOR ?? 'on').toLowerCase();
  return {
    mode: m === 'off' || m === 'false' || m === '0' ? 'off' : m === 'dry' ? 'dry' : 'on',
    everyMin: num(env.JANITOR_EVERY_MIN, 30, 1),
    firstMin: num(env.JANITOR_FIRST_MIN, 5, 0),
    finishedGraceH: num(env.JANITOR_FINISHED_GRACE_H, 2),
    unstartedDays: env.JANITOR_UNSTARTED_H !== undefined && env.JANITOR_UNSTARTED_H !== '' ? num(env.JANITOR_UNSTARTED_H, 24) / 24 : num(env.JANITOR_UNSTARTED_DAYS, 1),
    idleDays: env.JANITOR_IDLE_H !== undefined && env.JANITOR_IDLE_H !== '' ? num(env.JANITOR_IDLE_H, 12) / 24 : num(env.JANITOR_IDLE_DAYS, 0.5),
    nextEpisodes: Math.floor(num(env.KEEP_NEXT_EPISODES, 1)),
    roots: (env.JANITOR_ROOTS ?? '/media/movies,/media/tv').split(',').map((x) => x.trim().replace(/\/+$/, '')).filter((x) => x.startsWith('/') && x.length > 1),
  };
}

export interface ArrInstance {
  /** "radarr", "radarr4k", "sonarr", "sonarr4k" */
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
  /** pull Jellyfin's Played / positions of every profile into the ledger; throws when Jellyfin can't be read */
  syncJellyfin?: () => Promise<void>;
  /**
   * Remove the Jellyfin items of what was deleted (DELETE /Items/{id}): a whole movie / series that left the NAS, or
   * single episodes. Returns the item ids removed. A scan alone keeps items whose library folder is now empty.
   */
  removeJellyfinItems?: (r: { kind: 'movie' | 'tv'; tmdbId: number; whole: boolean; episodes?: { season: number; episode: number }[] }) => Promise<string[]>;
  /** Jellyfin library scan (catalog.jf.refreshLibraries) */
  refreshLibrary: (kind: 'movie' | 'tv') => Promise<unknown>;
  /** drop the BFF's cached pages / index for these titles ("movie:123", "tv:456") */
  afterRemoval: (keys: string[]) => void;
  audit: AuditLike;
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

  private async call<T>(e: ArrEndpoint, method: 'GET' | 'PUT' | 'DELETE', path: string, query: Record<string, string | number | boolean> = {}, body?: unknown): Promise<T> {
    const qs = new URLSearchParams(Object.entries(query).map(([k, v]) => [k, String(v)]));
    const r = await this.fetchImpl(`${e.url}${path}${qs.size ? `?${qs}` : ''}`, {
      method,
      headers: { 'X-Api-Key': e.apiKey, accept: 'application/json', ...(body !== undefined ? { 'content-type': 'application/json' } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(method === 'GET' ? 15_000 : 60_000),
    });
    if (!r.ok) throw new Error(`${method} ${path} → HTTP ${r.status}`);
    const t = await r.text();
    return (t ? JSON.parse(t) : undefined) as T;
  }

  private async queued(e: ArrEndpoint, field: 'movieId' | 'seriesId'): Promise<Set<number>> {
    const q = await this.call<{ records?: { movieId?: number; seriesId?: number }[] }>(e, 'GET', '/api/v3/queue', { page: 1, pageSize: 1000 });
    return new Set((q?.records ?? []).map((r) => r[field]).filter((x): x is number => typeof x === 'number'));
  }

  private async roots(e: ArrEndpoint): Promise<string[]> {
    const rf = await this.call<{ path?: string }[]>(e, 'GET', '/api/v3/rootfolder');
    return (rf ?? []).map((r) => (r.path ?? '').replace(/\/+$/, '')).filter((p) => p.startsWith('/') && p.length > 1);
  }

  /** what the arrs have on disk right now */
  async inputs(): Promise<{ movies: JanitorMovieInput[]; series: JanitorSeriesInput[] }> {
    const movies: JanitorMovieInput[] = [];
    const series: JanitorSeriesInput[] = [];
    for (const inst of this.d.instances) {
      const [roots, queue] = await Promise.all([this.roots(inst.e), this.queued(inst.e, inst.kind === 'radarr' ? 'movieId' : 'seriesId')]);
      if (inst.kind === 'radarr') {
        for (const m of await this.call<RadarrMovie[]>(inst.e, 'GET', '/api/v3/movie')) {
          if (!m.hasFile || !m.tmdbId || !m.path) continue;
          movies.push({
            app: inst.name, arrId: m.id, tmdbId: m.tmdbId, title: m.title ?? `TMDB ${m.tmdbId}`, path: m.path, filePath: m.movieFile?.path, sizeBytes: m.movieFile?.size ?? m.sizeOnDisk ?? 0,
            importedAt: ms(m.movieFile?.dateAdded) ?? ms(m.added), downloading: queue.has(m.id), arrRoots: roots,
          });
        }
        continue;
      }
      for (const s of await this.call<SonarrSeries[]>(inst.e, 'GET', '/api/v3/series')) {
        if (!s.path) continue;
        const [eps, files] = await Promise.all([
          this.call<SonarrEpisode[]>(inst.e, 'GET', '/api/v3/episode', { seriesId: s.id }),
          (s.statistics?.episodeFileCount ?? 1) > 0 ? this.call<SonarrEpisodeFile[]>(inst.e, 'GET', '/api/v3/episodefile', { seriesId: s.id }) : Promise.resolve([] as SonarrEpisodeFile[]),
        ]);
        const counts: Record<number, number> = {};
        for (const e of eps) if (e.seasonNumber > 0) counts[e.seasonNumber] = Math.max(counts[e.seasonNumber] ?? 0, e.episodeNumber);
        series.push({
          app: inst.name, arrId: s.id, tmdbId: s.tmdbId || undefined, tvdbId: s.tvdbId || undefined, title: s.title ?? `Series ${s.id}`, path: s.path, downloading: queue.has(s.id),
          wanted: eps.some((e) => e.monitored && !e.hasFile), episodeCounts: counts, addedAt: ms(s.added), arrRoots: roots,
          files: files.map((f) => {
            const mine = eps.filter((e) => e.episodeFileId === f.id).sort((a, b) => a.episodeNumber - b.episodeNumber);
            return { fileId: f.id, season: f.seasonNumber ?? mine[0]?.seasonNumber ?? 0, episodes: mine.map((e) => e.episodeNumber), episodeIds: mine.map((e) => e.id), path: f.path ?? '', sizeBytes: f.size ?? 0, importedAt: ms(f.dateAdded) };
          }).filter((f) => f.episodes.length > 0),
        });
      }
    }
    return { movies, series };
  }

  /** the plan as of now (reads the arrs) */
  async plan(): Promise<JanitorPlan> {
    const { movies, series } = await this.inputs();
    const plan = janitorPlan(this.d.ledgerRows(), movies, series, { now: this.clock(), finishedGraceH: this.cfg.finishedGraceH, unstartedDays: this.cfg.unstartedDays, idleDays: this.cfg.idleDays, nextEpisodes: this.cfg.nextEpisodes, roots: this.cfg.roots });
    this.cached = { at: this.clock(), plan };
    return plan;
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
    const inst = new Map(this.d.instances.map((i) => [i.name, i]));
    const seriesGoing = new Set(plan.due.filter((i) => i.action === 'delete-series').map((i) => `${i.app}:${i.arrId}`));
    const unmonitor = new Map<string, number[]>();
    const removed: PlanItem[] = [];
    const kinds = new Set<'movie' | 'tv'>();
    for (const item of plan.due) {
      if (item.action === 'delete-episode' && seriesGoing.has(`${item.app}:${item.arrId}`)) continue;
      const i = inst.get(item.app);
      if (!i) continue;
      const detail: Record<string, unknown> = { reason: item.reason, why: item.why, sizeBytes: item.sizeBytes, app: item.app, arrId: item.arrId, ...(item.fileId ? { fileId: item.fileId } : {}), dueAt: new Date(item.at).toISOString(), mode, trigger };
      const target = this.titleIdOf(item) ?? item.key;
      const action = `janitor.${item.action}`;
      if (dry) {
        const k = `${item.action}:${item.app}:${item.arrId}:${item.fileId ?? ''}`;
        if (trigger === 'manual' || !this.dryAudited.has(k)) this.d.audit.add({ ...who, action, target, ok: true, detail: { ...detail, dryRun: true, ...(out.held ? { held: out.held } : {}) } });
        this.dryAudited.add(k);
        out.actions.push({ title: item.title, action: item.action, reason: item.why, ok: true, dry: true });
        continue;
      }
      // last line of defence (retention keep set): somebody started playing between the plan and this delete -> this item stays
      const held = keptBy(keepSet(this.d.ledgerRows(), { now: this.clock(), activeDays: 0, abandonDays: this.cfg.idleDays, nextEpisodes: this.cfg.nextEpisodes }), { kind: item.action === 'delete-movie' ? 'movie' : item.action === 'delete-series' ? 'series' : 'episode', tmdbId: item.tmdbId, tvdbId: item.tvdbId, season: item.season, episodes: item.episodes });
      if (held) {
        this.d.audit.add({ ...who, action: 'janitor.keep-guard', target, ok: true, detail: { ...detail, heldBy: held.profiles.length, episodes: held.episodes } });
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
    const { movies: stillMovies, series: stillSeries } = removed.length ? await this.inputs().catch(() => ({ movies: [] as JanitorMovieInput[], series: [] as JanitorSeriesInput[] })) : { movies: [], series: [] };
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
    for (const g of gone.values()) await this.resetSeerr(g, who, out);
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
    this.finish(out, who, trigger);
    return out;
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

  private finish(out: JanitorRunView, who: Record<string, unknown>, trigger: 'schedule' | 'manual'): void {
    this.lastRun = out;
    if (trigger === 'manual' || out.done || out.errors.length) this.d.audit.add({ ...who, action: 'janitor.run', ok: !out.errors.length, detail: { mode: out.mode, trigger, done: out.done, freedBytes: out.freedBytes, planned: out.actions.length, errors: out.errors.length, ...(out.held ? { held: out.held } : {}) } });
    if (out.done || out.errors.length || out.held) this.d.log?.('janitor run', { mode: out.mode, trigger, done: out.done, freedBytes: out.freedBytes, errors: out.errors, held: out.held });
  }

  /**
   * Remove one title from the NAS now (an admin's choice, not the schedule): delete it in every Radarr / Sonarr that has it
   * (files included, and an import exclusion so a list doesn't fetch it again), drop the Jellyfin items, make it requestable
   * again in Seerr and refresh. Works in any janitor mode; it is always audited.
   */
  async removeTitle(kind: 'movie' | 'tv', tmdbId: number, actor: { id: string; name: string; ip?: string }): Promise<{ title: string; removed: number; freedBytes: number; errors: string[] }> {
    if (!this.enabled) throw new HttpError(409, 'Radarr / Sonarr are not configured');
    const who = { actor: actor.id, actorName: actor.name, ip: actor.ip };
    const target = tmdbTitleId(kind, tmdbId);
    const { movies, series } = await this.inputs();
    const hits = kind === 'movie' ? movies.filter((m) => m.tmdbId === tmdbId) : series.filter((x) => x.tmdbId === tmdbId);
    if (!hits.length) throw new HttpError(404, 'That title isn’t on the NAS');
    const inst = new Map(this.d.instances.map((i) => [i.name, i]));
    const out = { title: hits[0]!.title, removed: 0, freedBytes: 0, errors: [] as string[] };
    for (const h of hits) {
      const i = inst.get(h.app);
      if (!i) continue;
      const size = 'sizeBytes' in h ? h.sizeBytes : (h as JanitorSeriesInput).files?.reduce((n, f) => n + f.sizeBytes, 0) ?? 0;
      try {
        if (kind === 'movie') await this.call(i.e, 'DELETE', `/api/v3/movie/${h.arrId}`, { deleteFiles: true, addImportExclusion: true });
        else await this.call(i.e, 'DELETE', `/api/v3/series/${h.arrId}`, { deleteFiles: true, addImportListExclusion: true });
        out.removed++;
        out.freedBytes += size;
        this.d.audit.add({ ...who, action: `janitor.manual.${kind === 'movie' ? 'delete-movie' : 'delete-series'}`, target, ok: true, detail: { app: h.app, arrId: h.arrId, sizeBytes: size } });
      } catch (e) {
        out.errors.push(`${h.app}: ${(e as Error).message}`);
        this.d.audit.add({ ...who, action: `janitor.manual.${kind === 'movie' ? 'delete-movie' : 'delete-series'}`, target, ok: false, detail: { app: h.app, error: (e as Error).message } });
      }
    }
    if (!out.removed) return out;
    // the same follow-ups as a scheduled removal, once no other arr (the 4K one) still has a copy
    const after = await this.inputs().catch(() => ({ movies: [] as JanitorMovieInput[], series: [] as JanitorSeriesInput[] }));
    const still = kind === 'movie' ? after.movies.some((m) => m.tmdbId === tmdbId) : after.series.some((x) => x.tmdbId === tmdbId);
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
  app.post(API.adminJanitorRemove, async (req) => {
    const s = d.adminSession(req);
    d.limit('janitor', s.userId);
    const id = parseTitleId(String((req.body as { titleId?: unknown } | undefined)?.titleId ?? ''));
    if (!id || id.src !== 'tmdb') throw new HttpError(400, 'Pick a title');
    return jan.removeTitle(id.kind, id.tmdbId, { id: s.userId, name: s.profile.name, ip: d.ip(req) });
  });
}

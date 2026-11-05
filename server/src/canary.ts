// Pipeline canary (phase 2, item 7). Once a day it asks for ONE episode and ONE movie of safe, well-known test titles, times each stage
// (search -> grabbed -> imported) and keeps p50 / p95 per stage over the last runs, so a slow or broken stage is seen before a person finds it.
//
// Safety, in order of importance:
//   CANARY=off (default) | dry | on.  dry = reports what it WOULD do (reads only; nothing is added, searched or deleted).
//   It only ever removes what it added itself: an id must be in its own ownership ledger AND the arr item must carry the canary tag.
//   Removal is two-key: mode `on` AND CANARY_DELETE=on. It never blocklists (the ops interface has no such call) and never touches an item
//   that already existed before it ran (then the run is skipped and said so).
//   Its indexer spend is the budget's own `canary` consumer (20 / day, keeps a reserve); the arr search it triggers is one query per run.
import { arrCall } from './arrhttp';
import type { ArrEndpoint } from './arrstatus';

export type CanaryKind = 'episode' | 'movie';
export const CANARY_TAG = 'evsiu-canary';

export interface CanaryConfig {
  mode: 'off' | 'dry' | 'on';
  deleteOn: boolean;
  /** test titles: tvdb id + season + episode, and a tmdb movie id. Nothing runs for a kind that has none. */
  episode?: { tvdbId: number; season: number; episode: number };
  movieTmdbId?: number;
  /** give up on a stage after this long */
  stageTimeoutMs: number;
  pollMs: number;
  keepRuns: number;
  hour: number;
}

export function canaryConfigFromEnv(env: NodeJS.ProcessEnv = process.env): CanaryConfig {
  const n = (v: string | undefined, d: number) => (v !== undefined && v !== '' && Number.isFinite(Number(v)) && Number(v) >= 0 ? Number(v) : d);
  const m = (env.CANARY ?? 'off').toLowerCase();
  const tvdb = n(env.CANARY_EPISODE_TVDB, 0);
  const tmdb = n(env.CANARY_MOVIE_TMDB, 0);
  return {
    mode: m === 'on' || m === 'true' || m === '1' ? 'on' : m === 'dry' ? 'dry' : 'off',
    deleteOn: (env.CANARY_DELETE ?? 'off').toLowerCase() === 'on',
    episode: tvdb ? { tvdbId: tvdb, season: n(env.CANARY_EPISODE_SEASON, 1), episode: n(env.CANARY_EPISODE_NUMBER, 1) } : undefined,
    movieTmdbId: tmdb || undefined,
    stageTimeoutMs: n(env.CANARY_STAGE_TIMEOUT_S, 300) * 1000,
    pollMs: n(env.CANARY_POLL_MS, 2000),
    keepRuns: n(env.CANARY_KEEP_RUNS, 60),
    hour: n(env.CANARY_HOUR, 3),
  };
}

export interface CanaryState {
  queued: boolean;
  hasFile: boolean;
}
export interface CanaryOps {
  /** the item is added unmonitored-then-monitored with the canary tag; `preexisting` when it was already in the arr (then it is not ours) */
  add(kind: CanaryKind): Promise<{ id: number; preexisting: boolean }>;
  search(kind: CanaryKind, id: number): Promise<void>;
  state(kind: CanaryKind, id: number): Promise<CanaryState>;
  /** true when the arr item carries the canary tag */
  tagged(kind: CanaryKind, id: number): Promise<boolean>;
  /** removes the item and its files. There is deliberately no blocklist argument. */
  remove(kind: CanaryKind, id: number): Promise<void>;
}
export interface CanaryStore {
  load(): string[];
  save(ids: string[]): void;
}
export interface CanaryRun {
  at: number;
  kind: CanaryKind;
  outcome: 'ok' | 'timeout' | 'skipped' | 'error' | 'dry';
  searchMs?: number;
  grabbedMs?: number;
  importedMs?: number;
  note?: string;
}

const pct = (xs: number[], p: number): number | undefined => {
  if (!xs.length) return undefined;
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.ceil((p / 100) * s.length) - 1)];
};

export class Canary {
  runs: CanaryRun[] = [];
  private mine = new Set<string>();
  private running = false;
  constructor(
    readonly cfg: CanaryConfig,
    private d: { ops?: CanaryOps; store?: CanaryStore; audit?: { add(e: { actor?: string; actorName?: string; action: string; target?: string; ok?: boolean; detail?: Record<string, unknown> }): void }; busy?: () => boolean; sleep?: (ms: number) => Promise<void>; now?: () => number },
  ) {
    for (const id of d.store?.load() ?? []) this.mine.add(id);
  }
  private now() { return (this.d.now ?? Date.now)(); }
  private sleep(ms: number) { return (this.d.sleep ?? ((x: number) => new Promise<void>((r) => setTimeout(r, x))))(ms); }
  get enabled(): boolean { return this.cfg.mode !== 'off' && !!this.d.ops; }
  private persist() { try { this.d.store?.save([...this.mine]); } catch { /* best effort */ } }
  private record(r: CanaryRun): CanaryRun {
    this.runs.push(r);
    if (this.runs.length > this.cfg.keepRuns) this.runs.splice(0, this.runs.length - this.cfg.keepRuns);
    this.d.audit?.add({ actor: 'canary', actorName: 'Pipeline canary', action: 'canary.run', target: r.kind, ok: r.outcome === 'ok' || r.outcome === 'dry', detail: { ...r } });
    return r;
  }

  /** both kinds, one after the other; returns what happened */
  async runAll(): Promise<CanaryRun[]> {
    if (!this.enabled || this.running) return [];
    this.running = true;
    try {
      const out: CanaryRun[] = [];
      if (this.cfg.episode) out.push(await this.runOne('episode'));
      if (this.cfg.movieTmdbId) out.push(await this.runOne('movie'));
      return out;
    } finally { this.running = false; }
  }

  async runOne(kind: CanaryKind): Promise<CanaryRun> {
    const ops = this.d.ops!;
    const at = this.now();
    if (this.cfg.mode === 'dry') return this.record({ at, kind, outcome: 'dry', note: `would add the ${kind} test title tagged ${CANARY_TAG}, search once, time grab and import, then ${this.cfg.deleteOn ? 'remove it' : 'leave it (CANARY_DELETE is off)'}` });
    if (this.d.busy?.()) return this.record({ at, kind, outcome: 'skipped', note: 'a person is preparing something' });
    let id: number | undefined;
    try {
      const added = await ops.add(kind);
      if (added.preexisting) return this.record({ at, kind, outcome: 'skipped', note: 'the test title already exists in the arr: not ours, not touched' });
      id = added.id;
      this.mine.add(`${kind}:${id}`);
      this.persist();
      const t0 = this.now();
      await ops.search(kind, id);
      const searchMs = this.now() - t0;
      let grabbedMs: number | undefined;
      let importedMs: number | undefined;
      while (this.now() - t0 < this.cfg.stageTimeoutMs) {
        const s = await ops.state(kind, id);
        if (s.queued && grabbedMs === undefined) grabbedMs = this.now() - t0;
        if (s.hasFile) { importedMs = this.now() - t0; if (grabbedMs === undefined) grabbedMs = importedMs; break; }
        await this.sleep(this.cfg.pollMs);
      }
      return this.record({ at, kind, outcome: importedMs === undefined ? 'timeout' : 'ok', searchMs, grabbedMs, importedMs });
    } catch (e) {
      return this.record({ at, kind, outcome: 'error', note: String((e as Error).message).slice(0, 120) });
    } finally {
      if (id !== undefined) await this.cleanup(kind, id);
    }
  }

  /** two keys (mode on + CANARY_DELETE=on), our own ledger, and the arr's tag - or it stays and is reported */
  private async cleanup(kind: CanaryKind, id: number): Promise<void> {
    const key = `${kind}:${id}`;
    if (this.cfg.mode !== 'on' || !this.cfg.deleteOn || !this.mine.has(key)) return;
    try {
      if (!(await this.d.ops!.tagged(kind, id))) { this.d.audit?.add({ actor: 'canary', actorName: 'Pipeline canary', action: 'canary.cleanup.refused', target: key, ok: false, detail: { why: 'no canary tag on the arr item' } }); return; }
      await this.d.ops!.remove(kind, id);
      this.mine.delete(key);
      this.persist();
    } catch (e) {
      this.d.audit?.add({ actor: 'canary', actorName: 'Pipeline canary', action: 'canary.cleanup.failed', target: key, ok: false, detail: { why: String((e as Error).message).slice(0, 100) } });
    }
  }

  summary(): Record<string, unknown> {
    const stage = (k: CanaryKind, f: 'searchMs' | 'grabbedMs' | 'importedMs') => {
      const xs = this.runs.filter((r) => r.kind === k && r.outcome === 'ok').map((r) => r[f]).filter((x): x is number => typeof x === 'number');
      return { n: xs.length, p50: pct(xs, 50), p95: pct(xs, 95) };
    };
    const kinds: CanaryKind[] = ['episode', 'movie'];
    return {
      mode: this.cfg.mode, enabled: this.enabled, deleteOn: this.cfg.deleteOn, owned: [...this.mine],
      stages: Object.fromEntries(kinds.map((k) => [k, { search: stage(k, 'searchMs'), grabbed: stage(k, 'grabbedMs'), imported: stage(k, 'importedMs') }])),
      last: this.runs.slice(-6),
    };
  }
}

/** Sonarr / Radarr adapter. Untested against live servers (see docs): add is the only write besides search and the two-key remove. */
export function arrCanaryOps(d: { sonarr?: ArrEndpoint; radarr?: ArrEndpoint; cfg: CanaryConfig; fetchImpl?: typeof fetch }): CanaryOps | undefined {
  const f = d.fetchImpl ?? fetch;
  const tagId = async (e: ArrEndpoint): Promise<number> => {
    const tags = await arrCall<{ id: number; label: string }[]>(f, e, 'GET', '/api/v3/tag');
    const have = tags.find((t) => t.label === CANARY_TAG);
    return have ? have.id : (await arrCall<{ id: number }>(f, e, 'POST', '/api/v3/tag', {}, { label: CANARY_TAG })).id;
  };
  const ep = (k: CanaryKind) => (k === 'episode' ? d.sonarr : d.radarr);
  if (!d.sonarr && !d.radarr) return undefined;
  return {
    async add(kind) {
      const e = ep(kind);
      if (!e) throw new Error(`no ${kind === 'episode' ? 'Sonarr' : 'Radarr'}`);
      const tag = await tagId(e);
      if (kind === 'movie') {
        const tmdbId = d.cfg.movieTmdbId!;
        const have = await arrCall<{ id: number }[]>(f, e, 'GET', '/api/v3/movie', { tmdbId });
        if (have.length) return { id: have[0]!.id, preexisting: true };
        const [look] = await arrCall<Record<string, unknown>[]>(f, e, 'GET', '/api/v3/movie/lookup', { term: `tmdb:${tmdbId}` });
        const [root] = await arrCall<{ path: string }[]>(f, e, 'GET', '/api/v3/rootfolder');
        const [prof] = await arrCall<{ id: number }[]>(f, e, 'GET', '/api/v3/qualityprofile');
        const made = await arrCall<{ id: number }>(f, e, 'POST', '/api/v3/movie', {}, { ...look, rootFolderPath: root!.path, qualityProfileId: prof!.id, monitored: true, tags: [tag], addOptions: { searchForMovie: false } });
        return { id: made.id, preexisting: false };
      }
      const t = d.cfg.episode!;
      const have = await arrCall<{ id: number }[]>(f, e, 'GET', '/api/v3/series', { tvdbId: t.tvdbId });
      if (have.length) return { id: have[0]!.id, preexisting: true };
      const [look] = await arrCall<Record<string, unknown>[]>(f, e, 'GET', '/api/v3/series/lookup', { term: `tvdb:${t.tvdbId}` });
      const [root] = await arrCall<{ path: string }[]>(f, e, 'GET', '/api/v3/rootfolder');
      const [prof] = await arrCall<{ id: number }[]>(f, e, 'GET', '/api/v3/qualityprofile');
      const made = await arrCall<{ id: number }>(f, e, 'POST', '/api/v3/series', {}, { ...look, rootFolderPath: root!.path, qualityProfileId: prof!.id, monitored: false, tags: [tag], addOptions: { monitor: 'none', searchForMissingEpisodes: false } });
      return { id: made.id, preexisting: false };
    },
    async search(kind, id) {
      const e = ep(kind)!;
      if (kind === 'movie') { await arrCall(f, e, 'POST', '/api/v3/command', {}, { name: 'MoviesSearch', movieIds: [id] }); return; }
      const t = d.cfg.episode!;
      const eps = await arrCall<{ id: number; seasonNumber: number; episodeNumber: number }[]>(f, e, 'GET', '/api/v3/episode', { seriesId: id });
      const one = eps.find((x) => x.seasonNumber === t.season && x.episodeNumber === t.episode);
      if (!one) throw new Error('the test episode is not in the series');
      await arrCall(f, e, 'POST', '/api/v3/command', {}, { name: 'EpisodeSearch', episodeIds: [one.id] });
    },
    async state(kind, id) {
      const e = ep(kind)!;
      const q = await arrCall<{ records?: { movieId?: number; seriesId?: number }[] }>(f, e, 'GET', '/api/v3/queue', { pageSize: 100 });
      const queued = (q.records ?? []).some((r) => (kind === 'movie' ? r.movieId === id : r.seriesId === id));
      if (kind === 'movie') return { queued, hasFile: !!(await arrCall<{ hasFile?: boolean }>(f, e, 'GET', `/api/v3/movie/${id}`)).hasFile };
      const files = await arrCall<unknown[]>(f, e, 'GET', '/api/v3/episodefile', { seriesId: id });
      return { queued, hasFile: files.length > 0 };
    },
    async tagged(kind, id) {
      const e = ep(kind)!;
      const tag = await tagId(e);
      const it = await arrCall<{ tags?: number[] }>(f, e, 'GET', kind === 'movie' ? `/api/v3/movie/${id}` : `/api/v3/series/${id}`);
      return !!it.tags?.includes(tag);
    },
    async remove(kind, id) {
      const e = ep(kind)!;
      await arrCall(f, e, 'DELETE', kind === 'movie' ? `/api/v3/movie/${id}` : `/api/v3/series/${id}`, { deleteFiles: true, addImportListExclusion: false });
    },
  };
}

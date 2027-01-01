// Round 8 live features that used to be mock-only, plus honest "Preparing":
//   - Preparing states from Radarr/Sonarr (arrstatus.ts + shared/prepare-stage.ts) on GET /api/status/:id
//   - "Notify me when it's ready": a per-profile watch kept in the state DB; the BFF checks it every minute and, when
//     the title is playable, adds an in-app notification (GET /api/notifications) and sends a Web Push (webpush.ts)
//     to every browser the profile subscribed (secure contexts only)
//   - ratings for titles that aren't on the NAS persisted in the state DB (the progress ledger's database) instead
//     of BFF memory; read back on the title page
//   - Leaving Soon from Maintainerr (maintainerr.ts) as a home row
//   - Sports fixtures from Sportarr (sportarr.ts) merged into /api/sports
import { BaseItemKind } from '@jellyfin/sdk/lib/generated-client/models/index.js';
import type { DatabaseSync } from 'node:sqlite';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { randomUUID } from 'node:crypto';
import { statfsSync } from 'node:fs';
import type { ServiceHealth } from '../setup/health';
import { readdir } from 'node:fs/promises';
import { API, type StatusResponse } from '../../../shared/api';
import { keepOptionsFromEnv, keepSet } from '../../../shared/protect';
import { linkSportsToGuide } from '../../../shared/live/guide';
import { SEARCH_DOWN } from '../../../shared/search-state';
import { arrHasRelease, stageFromArr, topQueueItem, withStage } from '../../../shared/prepare-stage';
import { SEED_BASIS, weightsFromTimings } from '../../../shared/prepare-progress';
import type { AppNotification, HomeData, Rating, Row, SportsEvent, TitleDetail, TitleKind, TitleSummary } from '../../../shared/types';
import { ArrReadError, ArrStatus, arrStatusConfigFromEnv } from '../arr/arrstatus';
import { hookTokenOk, parseHook } from '../arr/arr-events';
import { COPIES_BROKEN_RUNG, DOWNLOADS_REFUSED_RUNG, INDEXERS_DOWN_RUNG, INDEXERS_PAUSED_RUNG, LQ_SKIPPED_RUNG, TAKEN_DOWN_RUNG } from '../pipeline/release-prefilter';
import { parseTmdbEpisode } from '../pipeline/episodeget';
import type { LiveCatalog, Session } from '../catalog/catalog';
import type { Config } from '../config';
import { HttpError } from '../errors';
import { auditProgress, auditRunning, lastAudit, runCatalogAudit } from '../catalog/catalog-audit';
import { MaintainerrClient } from '../upstream/maintainerr';
import { fromJellyfin, parseTitleId } from '../catalog/map';
import { parseCutId } from '../../../shared/cuts';
import { PrepareTracker } from '../pipeline/prepare-track';
import { PrepareTimings, attemptsFromHistory } from '../pipeline/prepare-timings';
import { prepareGate, type PrepareGate } from '../pipeline/prepare-gate';
import type { ReadyProbe } from '../pipeline/ready-probe';
import { ReadyGate, verifyingStatus } from '../pipeline/ready-gate';
import { ArrDegraded, degradedOptionsFromEnv } from '../arr/arr-degraded';
import { SportarrClient, mergeSports, sportsFromSportarr } from '../sports/sportarr';
import { SportsReplay } from '../sports/replay';
import { sharedIndexerBudget } from '../pipeline/indexer-budget';
import type { ReplayRequest } from '../../../shared/replay';
import { leagueById } from '../../../shared/sports';
import { allowedPushEndpoint, loadVapid, sendPush, type PushSubscriptionJson, type VapidKeys } from '../webpush';

const API8 = {
  notify: '/api/notify',
  notifyTitle: (id: string) => `/api/notify/${encodeURIComponent(id)}`,
  notifications: '/api/notifications',
  notificationsRead: '/api/notifications/read',
  pushKey: '/api/push/key',
  pushSubscribe: '/api/push/subscribe',
} as const;

const SCHEMA = `
CREATE TABLE IF NOT EXISTS c8_ratings (profile TEXT NOT NULL, title_id TEXT NOT NULL, rating TEXT NOT NULL, at INTEGER NOT NULL, PRIMARY KEY (profile, title_id));
CREATE TABLE IF NOT EXISTS c8_watch (profile TEXT NOT NULL, title_id TEXT NOT NULL, lane TEXT NOT NULL DEFAULT 'now', season INTEGER, episode_id TEXT, name TEXT, seerr_user INTEGER, created_at INTEGER NOT NULL, notified_at INTEGER, PRIMARY KEY (profile, title_id, lane));
CREATE TABLE IF NOT EXISTS c8_notifications (id TEXT PRIMARY KEY, profile TEXT NOT NULL, title_id TEXT NOT NULL, message TEXT NOT NULL, at INTEGER NOT NULL, read INTEGER NOT NULL DEFAULT 0);
CREATE INDEX IF NOT EXISTS c8_notifications_profile ON c8_notifications (profile, at);
CREATE TABLE IF NOT EXISTS c8_push (endpoint TEXT PRIMARY KEY, profile TEXT NOT NULL, p256dh TEXT NOT NULL, auth TEXT NOT NULL, created_at INTEGER NOT NULL);
`;

type Rec = Record<string, string | number | bigint | null | Uint8Array>;

/** what a person is told when a search ended without a copy, from what the search noted */
export function notFoundMessage(rungs: string[] = []): string {
  // every indexer was unreachable / over its limit during the search: nothing was really looked for, so do not say "not found"
  return rungs.includes(INDEXERS_DOWN_RUNG)
    ? SEARCH_DOWN
    // 14 Dec 2026, Clayface: "taken down" while live copies sat on an indexer out for its daily limit
    : rungs.includes(INDEXERS_PAUSED_RUNG)
    ? 'One of your indexers is paused right now and no working copy was found on the others. It is searched again automatically as soon as that indexer is back; tap Notify me to hear when it is ready.'
    : rungs.includes(DOWNLOADS_REFUSED_RUNG)
    ? 'Copies of this were found, but your indexer is refusing downloads right now, most likely because its daily limit is used up. It is tried again automatically; tap Notify me to hear when it is ready.'
    : rungs.includes(TAKEN_DOWN_RUNG) && rungs.includes(LQ_SKIPPED_RUNG)
    ? 'Every good copy of this was taken down by the provider. The only others come from release groups known for poor quality, so they were skipped. New uploads are watched for automatically; tap Notify me to hear when it is ready.'
    : rungs.includes(TAKEN_DOWN_RUNG)
    ? 'Every copy of this was taken down by the provider. New uploads are watched for automatically; tap Notify me to hear when it is ready.'
    : rungs.includes(COPIES_BROKEN_RUNG)
    ? 'The only copies of this on your indexers are damaged and can’t be played. New uploads are watched for automatically; tap Notify me to hear when it is ready.'
    : 'Not found on your indexers right now. It stays on the list and is searched again; tap Notify me to hear when it is ready.';
}

export interface Watch {
  profile: string;
  titleId: string;
  season?: number;
  episodeId?: string;
  name?: string;
  /** the title's kind (from the client): notification links open /title/<kind>/<id> without guessing */
  kind?: TitleKind;
  seerrUser?: number;
  createdAt: number;
  notifiedAt?: number;
  /** when this profile was told that it could not be prepared; the watch goes on, since the app keeps looking */
  failedAt?: number;
}

/** a timer callback that skips its turn while the previous run of `fn` is still going (errors are swallowed: the next turn tries again) */
export function noOverlap(fn: () => Promise<unknown>): () => void {
  let running = false;
  return () => {
    if (running) return;
    running = true;
    void fn().catch(() => undefined).finally(() => (running = false));
  };
}

/**
 * What a "Notify me" watch is waiting for: the episode it was set on (an episode Get), else the title. Asking about the title for an
 * episode watch said "ready" as soon as ANY episode of the show was on the NAS, so the notification came before the episode had landed.
 */
export function watchStatus(c: { status(s: Session, titleId: string): Promise<StatusResponse>; episodeStatus(s: Session, titleId: string, episodeId: string): Promise<StatusResponse> }, s: Session, w: Pick<Watch, 'titleId' | 'episodeId'>): Promise<StatusResponse> {
  return w.episodeId?.startsWith('tmdbep-') ? c.episodeStatus(s, w.titleId, w.episodeId) : c.status(s, w.titleId);
}

/** a title's kind from the client, else what its id says (tmdb-tv-… is a show); jf-… ids can't tell */
export function kindFor(titleId: string, given?: unknown): TitleKind | undefined {
  if (given === 'movie' || given === 'show') return given;
  const pid = parseTitleId(titleId);
  return pid?.src === 'tmdb' ? (pid.kind === 'tv' ? 'show' : 'movie') : undefined;
}

/** ratings, ready-watches, notifications and push subscriptions in the state DB (backed up nightly with the ledger) */
export class Live8Store {
  constructor(readonly db: DatabaseSync) {
    db.exec(SCHEMA);
    // audit fix: the title's kind travels with the watch and its notification (older databases get the column)
    for (const table of ['c8_watch', 'c8_notifications']) {
      const cols = (db.prepare(`PRAGMA table_info(${table})`).all() as Rec[]).map((c) => String(c.name));
      if (!cols.includes('kind')) db.exec(`ALTER TABLE ${table} ADD COLUMN kind TEXT`);
      if (table === 'c8_watch' && !cols.includes('failed_at')) db.exec('ALTER TABLE c8_watch ADD COLUMN failed_at INTEGER');
    }
  }
  rating(profile: string, titleId: string): Rating | undefined {
    const r = this.db.prepare('SELECT rating FROM c8_ratings WHERE profile = ? AND title_id = ?').get(profile, titleId) as Rec | undefined;
    return r ? (String(r.rating) as Rating) : undefined;
  }
  setRating(profile: string, titleId: string, rating: Rating | null, at = Date.now()): void {
    if (rating) this.db.prepare('INSERT INTO c8_ratings (profile, title_id, rating, at) VALUES (?,?,?,?) ON CONFLICT(profile, title_id) DO UPDATE SET rating = excluded.rating, at = excluded.at').run(profile, titleId, rating, at);
    else this.db.prepare('DELETE FROM c8_ratings WHERE profile = ? AND title_id = ?').run(profile, titleId);
  }
  /** one watch for the title and one for each episode asked about (`lane` keeps them apart) */
  addWatch(w: Watch): void {
    this.db.prepare('DELETE FROM c8_watch WHERE profile = ? AND title_id = ? AND episode_id IS ?').run(w.profile, w.titleId, w.episodeId ?? null);
    this.db
      .prepare('INSERT INTO c8_watch (profile, title_id, lane, season, episode_id, name, seerr_user, created_at, notified_at, kind) VALUES (?,?,?,?,?,?,?,?,NULL,?)')
      .run(w.profile, w.titleId, w.episodeId ? `ep:${w.episodeId}` : 'title', w.season ?? null, w.episodeId ?? null, w.name ?? null, w.seerrUser ?? null, w.createdAt, w.kind ?? null);
  }
  /** with an episode: its own watch and the title's, never another episode's */
  removeWatch(profile: string, titleId: string, episodeId?: string): void {
    if (episodeId) this.db.prepare('DELETE FROM c8_watch WHERE profile = ? AND title_id = ? AND (episode_id IS NULL OR episode_id = ?)').run(profile, titleId, episodeId);
    else this.db.prepare('DELETE FROM c8_watch WHERE profile = ? AND title_id = ?').run(profile, titleId);
  }
  pendingWatches(): Watch[] {
    return (this.db.prepare('SELECT * FROM c8_watch WHERE notified_at IS NULL ORDER BY created_at').all() as Rec[]).map((r) => ({
      profile: String(r.profile), titleId: String(r.title_id), season: r.season == null ? undefined : Number(r.season), episodeId: r.episode_id == null ? undefined : String(r.episode_id),
      name: r.name == null ? undefined : String(r.name), seerrUser: r.seerr_user == null ? undefined : Number(r.seerr_user), createdAt: Number(r.created_at), failedAt: r.failed_at == null ? undefined : Number(r.failed_at),
      kind: r.kind === 'movie' || r.kind === 'show' ? r.kind : undefined,
    }));
  }
  watching(profile: string, titleId: string): boolean {
    return !!this.db.prepare('SELECT 1 FROM c8_watch WHERE profile = ? AND title_id = ? AND notified_at IS NULL').get(profile, titleId);
  }
  markNotified(w: Watch, at = Date.now()): void {
    this.db.prepare('UPDATE c8_watch SET notified_at = ? WHERE profile = ? AND title_id = ? AND episode_id IS ?').run(at, w.profile, w.titleId, w.episodeId ?? null);
  }
  markFailed(w: Watch, at = Date.now()): void {
    this.db.prepare('UPDATE c8_watch SET failed_at = ? WHERE profile = ? AND title_id = ? AND episode_id IS ?').run(at, w.profile, w.titleId, w.episodeId ?? null);
  }
  /** drop finished watches after 30 days and unfinished ones after 60 */
  prune(now = Date.now()): void {
    this.db.prepare('DELETE FROM c8_watch WHERE (notified_at IS NOT NULL AND notified_at < ?) OR created_at < ?').run(now - 30 * 86_400_000, now - 60 * 86_400_000);
    this.db.prepare('DELETE FROM c8_notifications WHERE at < ?').run(now - 60 * 86_400_000);
  }
  addNotification(profile: string, titleId: string, message: string, at = Date.now(), kind?: TitleKind): AppNotification {
    const id = randomUUID();
    this.db.prepare('INSERT INTO c8_notifications (id, profile, title_id, message, at, read, kind) VALUES (?,?,?,?,?,0,?)').run(id, profile, titleId, message, at, kind ?? null);
    return { id, titleId, ...(kind ? { kind } : {}), message, at: new Date(at).toISOString(), read: false };
  }
  notifications(profile: string, limit = 50): AppNotification[] {
    return (this.db.prepare('SELECT * FROM c8_notifications WHERE profile = ? ORDER BY at DESC LIMIT ?').all(profile, limit) as Rec[]).map((r) => ({ id: String(r.id), titleId: String(r.title_id), ...(r.kind === 'movie' || r.kind === 'show' ? { kind: r.kind as TitleKind } : {}), message: String(r.message), at: new Date(Number(r.at)).toISOString(), read: !!Number(r.read) }));
  }
  markRead(profile: string): void {
    this.db.prepare('UPDATE c8_notifications SET read = 1 WHERE profile = ?').run(profile);
  }
  addPush(profile: string, sub: PushSubscriptionJson, at = Date.now()): void {
    this.db.prepare('INSERT INTO c8_push (endpoint, profile, p256dh, auth, created_at) VALUES (?,?,?,?,?) ON CONFLICT(endpoint) DO UPDATE SET profile = excluded.profile, p256dh = excluded.p256dh, auth = excluded.auth').run(sub.endpoint, profile, sub.keys.p256dh, sub.keys.auth, at);
  }
  removePush(endpoint: string, profile?: string): void {
    if (profile) this.db.prepare('DELETE FROM c8_push WHERE endpoint = ? AND profile = ?').run(endpoint, profile);
    else this.db.prepare('DELETE FROM c8_push WHERE endpoint = ?').run(endpoint);
  }
  pushFor(profile: string): PushSubscriptionJson[] {
    return (this.db.prepare('SELECT * FROM c8_push WHERE profile = ?').all(profile) as Rec[]).map((r) => ({ endpoint: String(r.endpoint), keys: { p256dh: String(r.p256dh), auth: String(r.auth) } }));
  }
}

/** certifications a kids profile may see in rows the catalog didn't build itself (Leaving Soon) */
const KIDS_SAFE = new Set(['G', 'TV-Y', 'TV-Y7', 'TV-Y7-FV', 'TV-G', 'PG', 'TV-PG', 'U', 'UC', '0', 'FSK 0', 'FSK 6', 'ALL']);

export interface Round8Deps {
  session: (req: FastifyRequest) => Session;
  fetchImpl: typeof fetch;
  /** every service's real state, the same answers Settings › Setup lights up from */
  services?: ServiceHealth;
  env?: NodeJS.ProcessEnv;
}

export interface Round8 {
  store: Live8Store;
  arr: ArrStatus;
  /** /api/status/:id with Radarr/Sonarr detail */
  status(s: Session, titleId: string, heal?: boolean): Promise<StatusResponse>;
  /** one episode's status with the same Sonarr detail (a failed copy, the next attempt, the real download %) */
  episodeStatus(s: Session, titleId: string, episodeId: string): Promise<StatusResponse>;
  /** a request just went out for this title / episode: start the Preparing clock now */
  /** the titles that found nothing because search was down (or an indexer paused) are looked for again now */
  searchAgain(): void;
  trackStart(titleId: string, episodeId?: string): void;
  /** the Ready probe (ready-probe.ts), set by app.ts once the healer exists */
  setReadyProbe(p: ReadyProbe | undefined): void;
  /** persisted stage timings (30 days) */
  timings: PrepareTimings;
  /** the request was cancelled: forget its clock and any "notify me" waiting on it */
  trackForget(profile: string, titleId: string, episodeId?: string): void;
  rate(s: Session, titleId: string, rating: Rating | null): Promise<void>;
  title(s: Session, t: TitleDetail): TitleDetail;
  home(s: Session, h: HomeData): Promise<HomeData>;
  sports(s: Session, jf: SportsEvent[]): Promise<SportsEvent[]>;
  /** one pass over the pending watches (also run every NOTIFY_EVERY_SEC) */
  checkWatches(): Promise<number>;
  stop(): void;
}

export function registerRound8(app: FastifyInstance, cfg: Config, catalog: LiveCatalog, d: Round8Deps): Round8 {
  const env = d.env ?? process.env;
  const store = new Live8Store(catalog.state.db);
  const fromEnv = arrStatusConfigFromEnv(env);
  // the servers are the keep tag's (loadConfig)
  const arr = new ArrStatus({ ...fromEnv, radarr: cfg.keepTag.radarr ?? fromEnv.radarr, sonarr: cfg.keepTag.sonarr ?? fromEnv.sonarr }, d.fetchImpl);
  const maintainerr = MaintainerrClient.fromEnv(env, d.fetchImpl);
  const sportarr = SportarrClient.fromEnv(env, d.fetchImpl);
  const pushOn = env.WEB_PUSH !== 'off';
  let vapid: VapidKeys | null = null;
  const keys = () => (vapid ??= loadVapid(cfg.cacheDir, env));
  const subject = env.VAPID_SUBJECT || 'mailto:admin@evsiu.invalid';
  const pushHosts = (env.WEB_PUSH_HOSTS ?? '').split(',').map((x) => x.trim()).filter(Boolean);

  // transient arr failures hold the last good state instead of resetting or failing (arr-degraded.ts)
  const degraded = new ArrDegraded(degradedOptionsFromEnv(env));
  /** the episode's numbers in Sonarr: what its queue, history and file are looked up by */
  const arrEpisode = (episodeId: string | undefined) => {
    const ep = parseTmdbEpisode(episodeId);
    return ep ? catalog.order.toLibrary(ep.tmdb, { season: ep.season, episode: ep.episode }) : undefined;
  };
  const overlay = async (r: StatusResponse, titleId: string, episodeId?: string): Promise<StatusResponse> => {
    const pid = parseTitleId(titleId);
    if (!arr.enabled || !pid || pid.src !== 'tmdb' || r.event.step === 'ready' || r.event.step === 'failed') return r;
    const ep = arrEpisode(episodeId);
    const key = trackKey(titleId, episodeId);
    if (!degraded.due(key)) return degraded.hold(key, r);
    let snap: Awaited<ReturnType<typeof arr.snapshot>>;
    try {
      snap = await arr.snapshot(pid.kind === 'movie' ? 'movie' : 'tv', pid.tmdbId, ep);
    } catch (e) {
      degraded.fail(key, e instanceof ArrReadError ? e.app : pid.kind === 'movie' ? 'Radarr' : 'Sonarr', e instanceof ArrReadError ? e.reason : 'it did not answer');
      return degraded.hold(key, r);
    }
    if (!snap) return r;
    if (catalog.follower?.active(key)) snap = { ...snap, failover: true };
    const event = withStage(r.event, stageFromArr(snap));
    const out = event === r.event ? r : { ...r, event: await withAltQueue(event, topQueueItem(snap)?.downloadId) };
    degraded.ok(key, out.event);
    return out;
  };
  /** where the chosen release waits in AltMount's own queue (imports are serial), and its percentage when the arr's row has none */
  const withAltQueue = async (ev: StatusResponse['event'], downloadId: string | null | undefined): Promise<StatusResponse['event']> => {
    if (!catalog.altQueue || !downloadId || (ev.stageId !== 'fetching' && ev.stageId !== 'chosen')) return ev;
    const p = await catalog.altQueue.position(downloadId).catch(() => undefined);
    if (!p) return ev;
    const out = { ...ev, queue: { ahead: p.ahead, total: p.total } };
    // AltMount's queue did not answer just now: the position above is the last good one, said so (a bonus signal: it never fails a preparation)
    const dg = catalog.altQueue.degraded();
    if (dg) { out.degraded = ev.degraded ?? { source: 'altmount', since: dg.since, reason: dg.reason }; out.stale = true; }
    // the arr's queue row lags AltMount's: with no sizes of its own, AltMount's mb / mbleft give the real reading
    if (!out.sub && p.slot.mb && p.slot.mbLeft !== undefined && p.slot.mb > 0) out.sub = { kind: 'bytes', done: Math.max(0, (p.slot.mb - p.slot.mbLeft) * 1048576), total: p.slot.mb * 1048576 };
    return out;
  };
  // ---------- pipeline timer: how long each stage of request -> ready really takes (seen from the status polls, so ±1-3 s) ----------
  const timers = new Map<string, { t0: number; marks: Record<string, number> }>();
  const finished: Array<{ titleId: string; at: number; totalSec: number; stages: Record<string, number>; outcome: 'ready' | 'failed' }> = [];
  const observe = (titleId: string, r: StatusResponse): void => {
    const key = titleId;
    const step = r.event.step;
    const now = Date.now();
    let t = timers.get(key);
    if (!t) {
      if (step === 'ready') return; // already there: nothing was waited for
      if (timers.size > 200) timers.delete(timers.keys().next().value as string);
      t = { t0: now, marks: {} };
      timers.set(key, t);
    }
    const mark = step === 'ready' || step === 'failed' ? step : r.event.stage;
    if (mark && t.marks[mark] === undefined) t.marks[mark] = Math.round((now - t.t0) / 100) / 10;
    if (step === 'ready' || step === 'failed') {
      finished.push({ titleId, at: now, totalSec: Math.round((now - t.t0) / 100) / 10, stages: t.marks, outcome: step });
      if (finished.length > 60) finished.shift();
      timers.delete(key);
    }
  };
  // the Preparing screen's memory: one start time, only-forward steps and a typical-time estimate per title / episode (prepare-track.ts)
  const tracker = new PrepareTracker({
    load: () => { try { return JSON.parse(catalog.state.kvAll('prepare-times')[0]?.value ?? '{}') as Record<string, number[]>; } catch { return {}; } },
    save: (h) => { try { catalog.state.kvPut('prepare-times', 'history', JSON.stringify(h)); } catch { /* best effort */ } },
  });
  // "titleId|now|episodeId": the middle part is a fixed word (it once named a quality lane), kept so stored keys still match
  const trackKey = (titleId: string, episodeId?: string) => `${titleId}|now|${episodeId ?? ''}`;
  // persisted stage timings, 30 days (prepare-timings.ts; GET /api/admin/prepare-timings)
  const timings = new PrepareTimings({
    load: () => catalog.state.kvAll('prepare-timings'),
    save: (k, v, at) => { try { catalog.state.kvPut('prepare-timings', k, v, at); } catch { /* best effort */ } },
    prune: (before) => { try { catalog.state.kvPrune('prepare-timings', before); } catch { /* best effort */ } },
    remove: (k) => { try { catalog.state.db.prepare('DELETE FROM kv_cache WHERE ns = ? AND key = ?').run('prepare-timings', k); } catch { /* best effort */ } },
  });
  const gate: PrepareGate = prepareGate();
  const keyParts = (key: string) => { const [titleId = '', , episodeId = ''] = key.split('|'); return { titleId, episodeId: episodeId || undefined }; };
  tracker.listener = {
    onStart: (key, kind) => timings.start(key, { ...keyParts(key), kind }),
    onStep: (key, step, ms) => timings.step(key, step, ms),
    onFinish: (key, _kind, outcome) => {
      gate.end(key);
      const rec = timings.finish(key, outcome);
      if (!rec) return;
      // the arr's own history says which releases were tried, for how long and why each one failed
      const { titleId, episodeId } = keyParts(key);
      const pid = parseTitleId(titleId);
      const ep = arrEpisode(episodeId);
      if (!pid || pid.src !== 'tmdb' || !arr.enabled) return;
      void arr.snapshot(pid.kind === 'movie' ? 'movie' : 'tv', pid.tmdbId, ep)
        .then((snap) => { if (snap) timings.setAttempts(rec, attemptsFromHistory(snap.history)); })
        .catch(() => undefined);
    },
  };
  catalog.onPrepareNote = (key, note) => timings.decision(key, note);
  let readyProbe: ReadyProbe | undefined;
  const track = (r: StatusResponse, titleId: string, episodeId?: string): StatusResponse => {
    const key = trackKey(titleId, episodeId);
    const readyBefore = tracker.recentReady(key);
    const { replacingSince, ...event } = tracker.observe(key, episodeId || titleId.includes('tv') ? 'episode' : 'movie', r.event);
    if (event.step === 'failed') gate.end(key);
    // a Ready that was reported (or withdrawn by the probe) and is not Ready now: the item is being replaced, not gone
    const since = replacingSince ?? (r.availability.state === 'preparing' && event.step !== 'ready' && event.step !== 'failed' ? readyBefore : undefined);
    if (since !== undefined && event.step !== 'ready') {
      timings.flag(key, 'replacing');
      return { ...r, event, replacing: r.replacing ?? { since, reason: 'The source failed a health check; another one is being fetched' } };
    }
    return { ...r, event };
  };
  /** Ready is only said about a file that passes the cheap probe (ready-probe.ts); a file that fails is replaced, not announced; while it runs the status says 'verifying' */
  let readyGate: ReadyGate | undefined;
  const probed = async (r: StatusResponse, titleId: string, episodeId?: string): Promise<StatusResponse> => {
    if (!readyProbe?.enabled || !readyGate || r.event.step !== 'ready') return r;
    const key = trackKey(titleId, episodeId);
    if (!tracker.pendingReady(key)) return r; // already there when asked: nothing was waited for
    const pid = parseTitleId(titleId);
    if (!pid || pid.src !== 'tmdb') return r;
    const ep = arrEpisode(episodeId);
    const v = await readyGate.verdict(key, { kind: pid.kind === 'movie' ? 'movie' : 'tv', tmdbId: pid.tmdbId, season: ep?.season, episode: ep?.episode });
    if (!v) { readyGate.verifyingServed++; return verifyingStatus(r); }
    if (v.verdict !== 'bad') return r;
    timings.flag(key, 'ready-probe-failed');
    return {
      titleId: r.titleId,
      availability: { state: 'preparing', progress: 0.1, note: 'Searching' },
      event: { step: 'searching', progress: 0.18, message: 'Replacing a source that failed its check' },
      replacing: { since: Date.now(), reason: `The imported file failed a read check (${v.reason ?? 'unreadable'}); fetching another` },
    };
  };
  // the check of a file someone is waiting for starts with its import, not after the library has listed it
  catalog.onArrived = (kind, tmdbId, eps) => {
    if (!readyProbe?.enabled || !readyGate) return;
    if (kind === 'movie') {
      const key = trackKey(`tmdb-movie-${tmdbId}`);
      if (tracker.pendingReady(key)) readyGate.ahead(key, { kind, tmdbId });
    }
    for (const e of kind === 'tv' ? eps.slice(0, 3) : []) {
      const key = trackKey(`tmdb-tv-${tmdbId}`, `tmdbep-${tmdbId}-${e.season}-${e.episode}`);
      if (e.season !== undefined && e.episode && tracker.pendingReady(key)) readyGate.ahead(key, { kind, tmdbId, season: e.season, episode: e.episode });
    }
  };
  /**
   * The ladder gave up on this item (nothing usable on any indexer within ~30 s): say so honestly, with the additive `notFound` field, and
   * run the next scheduled retry (2 min, 10 min, 1 h) while someone is looking at it. A Ready item is never touched.
   */
  const withNotFound = (r: StatusResponse, key: string): StatusResponse => {
    if (r.event.step === 'ready') { catalog.notFound.forget(key); return r; }
    const nf = catalog.notFound.get(key);
    // the arr already has a release for it (another search grabbed it, e.g. a whole-show request): the ladder's verdict is stale
    if (nf && arrHasRelease(r.event)) { catalog.notFound.forget(key); return r; }
    if (!nf) return r;
    if (catalog.notFound.retryDue(key)) catalog.prefilter.retry(key);
    const searchDown = !!nf.rungs?.includes(INDEXERS_DOWN_RUNG);
    const message = notFoundMessage(nf.rungs);
    return { ...r, availability: { state: 'unavailable', note: message }, event: { step: 'failed', progress: 0, message, ...(searchDown ? { stage: 'indexers-down' as const } : {}) }, notFound: { since: nf.since, tried: nf.tries, message, ...(searchDown ? { searchDown } : {}) } };
  };
  const status = async (s: Session, titleId: string, heal = false): Promise<StatusResponse> => {
    // another version of a film never goes through the arrs: its own state is all there is (pipeline/cuts.ts)
    if (parseCutId(titleId)) {
      const c = await catalog.status(s, titleId, heal);
      if (c.event.step === 'ready' || c.event.step === 'failed') catalog.forgetRequest(s.userId, titleId);
      return c;
    }
    const r = withNotFound(await probed(await overlay(await catalog.status(s, titleId, heal), titleId), titleId), trackKey(titleId));
    observe(titleId, r);
    if (r.event.step === 'ready' || r.event.step === 'failed') catalog.forgetRequest(s.userId, titleId);
    return track(r, titleId);
  };
  const episodeStatus = async (s: Session, titleId: string, episodeId: string): Promise<StatusResponse> => {
    const r = withNotFound(await probed(await overlay(await catalog.episodeStatus(s, titleId, episodeId), titleId, episodeId), titleId, episodeId), trackKey(titleId, episodeId));
    if (r.event.step === 'ready' || r.event.step === 'failed') catalog.forgetRequest(s.userId, titleId, episodeId);
    return track(r, titleId, episodeId);
  };

  // ntfy mirror (same NTFY_* settings the watchdog uses): a phone push for "ready" / "failed" even when no browser is subscribed
  const ntfyUrl = (env.NTFY_URL || 'https://ntfy.sh').replace(/\/+$/, '');
  const ntfyTopic = env.NTFY_TOPIC || '';
  const ntfy = async (title: string, message: string, tags: string, priority = '3'): Promise<void> => {
    if (!ntfyTopic) return;
    const headers: Record<string, string> = { Title: title, Tags: tags, Priority: priority };
    if (env.NTFY_TOKEN) headers.Authorization = `Bearer ${env.NTFY_TOKEN}`;
    await (d.fetchImpl ?? fetch)(`${ntfyUrl}/${encodeURIComponent(ntfyTopic)}`, { method: 'POST', headers, body: message, signal: AbortSignal.timeout(8000) }).catch(() => undefined);
  };

  /** said once; the watch stays open, because the app goes on looking and promises word when it is ready */
  const notifyFailed = async (w: Watch): Promise<void> => {
    if (w.failedAt) return;
    const name = w.name || 'Your title';
    store.addNotification(w.profile, w.titleId, `${name} couldn’t be prepared — open it to try again`, Date.now(), kindFor(w.titleId, w.kind));
    store.markFailed(w);
    catalog.state.audit.add({ actor: w.profile, action: 'notify.failed', target: w.titleId, ok: false });
    await ntfy('Download failed', `${name} couldn’t be prepared. Open it to try again.`, 'warning', '4');
  };

  const notifyReady = async (w: Watch): Promise<void> => {
    const name = w.name || 'Your title';
    const kind = kindFor(w.titleId, w.kind);
    const n = store.addNotification(w.profile, w.titleId, `${name} is ready to watch`, Date.now(), kind);
    store.markNotified(w);
    catalog.state.audit.add({ actor: w.profile, action: 'notify.ready', target: w.titleId, ok: true });
    await ntfy('Ready to watch', n.message, 'tv');
    if (!pushOn) return;
    const url = `/title/${kind ?? 'movie'}/${encodeURIComponent(w.titleId)}`;
    for (const sub of store.pushFor(w.profile)) {
      const r = await sendPush(sub, { title: 'Ready to watch', body: n.message, url, tag: w.titleId, id: n.id }, keys(), subject, d.fetchImpl).catch(() => null);
      if (r?.gone) store.removePush(sub.endpoint);
    }
  };

  const checkWatches = async (): Promise<number> => {
    let done = 0;
    for (const w of store.pendingWatches()) {
      // a live session of that profile if there is one; else the server's key on the profile's behalf (status only
      // reads Seerr / the TMDB index — nothing is requested or played)
      const live = [...catalog.sessions.values()].find((x) => x.userId === w.profile);
      const s: Session = live ?? ({ id: `watch:${w.profile}`, token: cfg.jellyfinApiKey, userId: w.profile, profile: { id: w.profile, name: '', avatarSeed: w.profile, isAdmin: false, isKids: false, hasPin: false }, seerrUserId: w.seerrUser, username: '' } as Session);
      try {
        const st = await watchStatus(catalog, s, w);
        if (st.event.step === 'ready') {
          await notifyReady(w);
          done++;
        } else if (st.event.step === 'failed') {
          await notifyFailed(w);
        }
      } catch {
        /* Seerr / Jellyfin briefly unreachable: next tick */
      }
    }
    store.prune();
    return done;
  };
  const every = Math.max(10, Number(env.NOTIFY_EVERY_SEC ?? 60)) * 1000;
  // one round at a time: a round that takes longer than the interval (many watches, a slow Seerr) used to overlap the next, and
  // both could find the same title ready and send the notification (and the phone push) twice
  const tick = setInterval(noOverlap(checkWatches), every);
  tick.unref();

  // ---------- takedown / indexer watch (10 Dec 2026, Dune: Part Two) ----------
  // A title whose every copy was taken down, or that was searched while every indexer was down, is looked for again without anyone polling:
  // a takedown every 6 h for 30 days (re-posts; new Spotnet listings at once), an indexer outage as soon as an indexer answers again. The search is the vetted one (triage,
  // deep scan, the Dolby Vision fallback), never the arr's blind search. A grab is followed like any request; "Notify me" hears when it is ready.
  const watchTakedowns = async (): Promise<number> => {
    let n = 0;
    const recs = catalog.notFound.watched?.() ?? [];
    if (!recs.length) return 0;
    const down = recs.some((r) => r.rungs.includes(INDEXERS_DOWN_RUNG)) ? await catalog.prefilter.indexersDownNow().catch(() => true) : true;
    // a not-found from while an indexer was paused: searched again as soon as no indexer is paused (and on the usual schedule meanwhile)
    const paused = recs.some((r) => r.rungs.includes(INDEXERS_PAUSED_RUNG)) ? await catalog.prefilter.indexersPausedNow().catch(() => true) : true;
    for (const r of recs) {
      const due = r.rungs.includes(INDEXERS_DOWN_RUNG) ? !down : r.rungs.includes(INDEXERS_PAUSED_RUNG) ? !paused || catalog.notFound.retryDue(r.key) : catalog.notFound.retryDue(r.key);
      if (due && catalog.prefilter.retry(r.key)) {
        n++;
        // a copy it grabs is followed like a request: a dead one is replaced at once
        const req = catalog.prefilter.requestOf(r.key);
        if (req) void catalog.follower.follow({ key: r.key, kind: req.kind, e: req.e, itemId: req.itemId, label: req.label }, Date.now() - 5_000);
        catalog.state.audit.add({ actor: 'system', action: 'request.takedown-watch', target: r.key, ok: true, detail: { tries: r.tries, rungs: r.rungs.slice(-3) } });
      }
    }
    return n;
  };
  const watchRound = noOverlap(watchTakedowns);
  if (env.NODE_ENV !== 'test' && (env.TAKEDOWN_WATCH ?? 'on').toLowerCase() !== 'off') {
    const tw = setInterval(watchRound, Math.max(60, Number(env.TAKEDOWN_WATCH_EVERY_SEC ?? 300)) * 1000);
    tw.unref();
  }

  // ---------- stack health (admin): one list of every service the app depends on, with timings ----------
  const probe = async (name: string, f: () => Promise<string>): Promise<{ name: string; ok: boolean; ms: number; detail: string }> => {
    const t0 = Date.now();
    try {
      const detail = await Promise.race([f(), new Promise<string>((_, rej) => setTimeout(() => rej(new Error('no answer in 5 s')), 5000))]);
      return { name, ok: true, ms: Date.now() - t0, detail };
    } catch (e) {
      return { name, ok: false, ms: Date.now() - t0, detail: e instanceof Error ? e.message : String(e) };
    }
  };
  // ---------- Watch replay: a finished game fetched through Sportarr on request (server/src/sports/replay.ts) ----------
  const replay = SportsReplay.fromEnv(env, {
    fetchImpl: d.fetchImpl,
    scan: (deep, path) => (deep ? catalog.jf.scanAllLibraries() : path ? catalog.jf.refreshSportsFolder(path) : catalog.jf.refreshSportsLibraries().then(() => undefined)),
    // an early search (the game page is open) is paid like resolve-ahead and stops near the daily cap. Someone is looking at this
    // game right now, so it does not yield to other activity (the healer marks every search as activity, which turned off every
    // early search in the 12 Dec live test): a yield is paid from the person's own share instead. The hourly cap still holds.
    spendAhead: (n) => {
      const b = sharedIndexerBudget();
      const r = b.take('resolve', n);
      if (r.ok) return true;
      if (r.reason === 'yield') return b.take('user', n).ok;
      return false;
    },
    aheadPerHour: Number(env.SPORTS_REPLAY_AHEAD_PER_HOUR ?? 12) || 0,
    log: (m) => app.log.info(m),
  });
  const replayId = (league: unknown, id: unknown): { league: string; id: string } => {
    const l = String(league ?? '');
    const g = String(id ?? '');
    if (!leagueById(l) || !/^[a-z0-9-]{1,40}$/i.test(g)) throw new HttpError(400, 'Unknown game');
    return { league: l, id: g };
  };
  app.get<{ Querystring: { league?: string; id?: string } }>(API.sportsReplay, async (req) => {
    const s = d.session(req);
    const { league, id } = replayId(req.query.league, req.query.id);
    if (!replay || s.profile.isKids) return { state: 'unavailable' };
    return replay.status(league, id);
  });
  app.post<{ Body: Partial<ReplayRequest> }>(API.sportsReplay, async (req) => {
    const s = d.session(req);
    const b = req.body ?? {};
    const { league, id } = replayId(b.league, b.id);
    if (!replay || s.profile.isKids) return { state: 'unavailable' };
    const start = String(b.start ?? '');
    if (!Number.isFinite(Date.parse(start)) || Date.parse(start) > Date.now()) throw new HttpError(400, 'Only a game that has been played has a replay');
    const name = String(b.name ?? '').slice(0, 160);
    const sides = Array.isArray(b.sides) && b.sides.length === 2 ? ([String(b.sides[0]).slice(0, 80), String(b.sides[1]).slice(0, 80)] as [string, string]) : undefined;
    // ahead: the game page is open; search now (nothing is grabbed) so a tap goes straight to the fetch
    if (b.ahead === true) {
      replay.prepareAhead({ league, id, start, name, sides });
      return replay.status(league, id);
    }
    return replay.request({ league, id, start, name, sides }, (path) => catalog.jf.sportsItemByPath(s.token, s.userId, path));
  });

  app.get('/api/admin/pipeline', async (req) => {
    const s = d.session(req);
    if (!s.profile.isAdmin) throw new HttpError(403, 'Admins only');
    const done = finished.filter((x) => x.outcome === 'ready').map((x) => x.totalSec).sort((a, b) => a - b);
    const q = (p: number) => (done.length ? done[Math.min(done.length - 1, Math.floor(p * done.length))] : null);
    // the pipeline guards (blocklist retries, post-import verification, import/fast-fail counters; pipeline-stats.ts) ride along
    const guards = await ((app as unknown as { pipelineStats?: () => Promise<Record<string, unknown>> }).pipelineStats?.() ?? Promise.resolve({})).catch((e) => ({ error: String(e) }));
    return { count: done.length, medianSec: q(0.5), p90Sec: q(0.9), slowestSec: done.at(-1) ?? null, recent: finished.slice(-20).reverse(), ...guards };
  });
  // Event-driven readiness (ARR_WEBHOOK_TOKEN set): Radarr / Sonarr -> Settings -> Connect -> Webhook (POST), URL
  // http://<cinema>/api/hooks/arr, header "X-Evsiu-Hook: <ARR_WEBHOOK_TOKEN>" (?token= still works), events: On Grab, On Import,
  // On Upgrade, On Series Add / Movie Added, On Episode/Movie File Delete, On Manual Interaction Required, On Health Issue.
  // Without the token the route does not exist. The host check (421) is skipped for this route only: it is token-authenticated and the
  // arr calls it by its container host name. The body is limited (ARR_HOOK_MAX_BYTES) and only ids are read from it (arr-events.ts).
  const hookToken = env.ARR_WEBHOOK_TOKEN ?? '';
  /** the retention keep set (shared/protect.ts keepSet): the current movie / episode of each active viewer + the single queued-next episode */
  const currentKeepSet = () => {
    const opts = keepOptionsFromEnv(env);
    const now = Date.now();
    return { now, rules: { idleH: Math.round((opts.abandonDays ?? 0.5) * 24 * 10) / 10, nextEpisodes: opts.nextEpisodes }, entries: keepSet(catalog.state.ledger.all(now - 400 * 86_400_000), { now, ...opts }) };
  };
  app.get('/api/admin/keep-set', async (req) => {
    const s = d.session(req);
    if (!s.profile.isAdmin) throw new HttpError(403, 'Admins only');
    return currentKeepSet();
  });
  if (hookToken) {
    const hookCfg = catalog.arrEventsCfg;
    app.post<{ Querystring: { token?: string }; Body: unknown }>('/api/hooks/arr', { bodyLimit: hookCfg.maxBodyBytes }, async (req, reply) => {
      if (!hookTokenOk(req.headers['x-evsiu-hook'] ?? req.query.token, hookToken)) return reply.code(401).send({ error: 'bad token' });
      const ev = parseHook(req.body);
      if (!ev) return { ok: true, ignored: true };
      if (ev.type === 'Test') return { ok: true, test: true };
      const r = await catalog.handleArrHook(ev).catch((e: Error) => {
        req.log.warn({ err: e.message }, 'arr hook failed');
        return { handled: false };
      });
      return { ok: true, ...r };
    });
    // external cleaners (the cloud / NAS cleaner scripts): what is held right now? Anything listed here must not be deleted.
    app.get<{ Querystring: { token?: string } }>('/api/hooks/keep-set', async (req, reply) => {
      if (!hookTokenOk(req.headers['x-evsiu-hook'] ?? req.query.token, hookToken)) return reply.code(401).send({ error: 'bad token' });
      return currentKeepSet();
    });
    // for ops scripts (a cron that would restart Jellyfin or the mount): is anybody watching right now?
    app.get<{ Querystring: { token?: string } }>('/api/hooks/restart-guard', async (req, reply) => {
      if (!hookTokenOk(req.headers['x-evsiu-hook'] ?? req.query.token, hookToken)) return reply.code(401).send({ error: 'bad token' });
      return catalog.restartAllowed();
    });
  }
  /**
   * Stage weights for the honest progress model (shared/prepare-progress.ts): per-stage seconds from the finished preparations of the last
   * 30 days on THIS server, per kind. `from: 'seed'` means too few finished ones (< 3): the numbers are the built-in seed, not a measurement,
   * and no time left should be derived from them. Cached 60 s. Any signed-in profile may read it (no titles, no ids).
   */
  let weightsMemo: { at: number; body: unknown } | undefined;
  app.get('/api/prepare/weights', async (req) => {
    d.session(req);
    if (weightsMemo && Date.now() - weightsMemo.at < 60_000) return weightsMemo.body;
    const recs = timings.list({ days: 30, limit: 500 });
    const body = { movie: weightsFromTimings(recs, 'movie'), episode: weightsFromTimings(recs, 'episode'), season: weightsFromTimings(recs, 'season'), show: weightsFromTimings(recs, 'show'), seedBasis: SEED_BASIS };
    weightsMemo = { at: Date.now(), body };
    return body;
  });
  /** persisted stage timings of the last requests (30 days), the release decisions and attempts: why was that one slow? */
  app.get<{ Querystring: { days?: string; limit?: string; titleId?: string } }>('/api/admin/prepare-timings', async (req) => {
    const s = d.session(req);
    if (!s.profile.isAdmin) throw new HttpError(403, 'Admins only');
    const days = Math.min(30, Math.max(1, Number(req.query.days) || 30));
    const limit = Math.min(500, Math.max(1, Number(req.query.limit) || 100));
    const pre = catalog.prefilter;
    return {
      summary: timings.summary(),
      prefilter: { mode: pre.cfg.mode, counters: pre.counters, deadGroups: pre.memory.summary() },
      ledger: { enabled: catalog.releaseLedger.enabled, ...catalog.releaseLedger.summary(), counters: catalog.releaseLedger.counters },
      triage: pre.triage ? { mode: pre.triage.cfg.mode, ...pre.triage.summary() } : null,
      events: { hooks: catalog.hookCounters, waiting: catalog.waiters.waiting, stages: catalog.stages.size, watcher: catalog.watcher ? { active: catalog.watcher.activeCount, ...catalog.watcher.counters } : null, restartGuard: catalog.restartAllowed() },
      hedge: (app as unknown as { hedge?: { counters: unknown } }).hedge?.counters ?? null,
      spotnet: (app as unknown as { spotnet?: { summary(): unknown } }).spotnet?.summary() ?? null,
      repostFeed: (app as unknown as { repostFeed?: { summary(): unknown } }).repostFeed?.summary() ?? null,
      resolveAhead: catalog.resolver ? catalog.resolver.summary() : null,
      canary: catalog.canary ? catalog.canary.summary() : null,
      gate: { busy: gate.busy(), keys: gate.keys() },
      altQueue: catalog.altQueue ? { ...catalog.altQueue.counters, degraded: catalog.altQueue.degraded() ?? null } : null,
      arrDegraded: { ...degraded.counters, readErrors: arr.counters },
      readyProbe: readyProbe ? { enabled: readyProbe.enabled, counters: readyProbe.counters, verifying: readyGate ? { served: readyGate.verifyingServed, inFlight: readyGate.inFlight() } : null } : null,
      integrity: (app as unknown as { integrity?: { status(): unknown } }).integrity?.status() ?? null,
      index: catalog.indexStats,
      records: timings.list({ days, limit, titleId: req.query.titleId }),
    };
  });
  /** latest catalog audit (thin rows, repeats, empty collections); ?run=1 builds a fresh one now */
  app.get<{ Querystring: { run?: string; wait?: string } }>('/api/admin/catalog-audit', async (req) => {
    const s = d.session(req);
    if (!s.profile.isAdmin) throw new HttpError(403, 'Admins only');
    const start = req.query.run === '1' || (!lastAudit() && !auditRunning());
    // ?run=1 starts the audit and answers at once with its progress (the Settings page polls); ?run=1&wait=1 waits for the finished report
    if (start) {
      const p = runCatalogAudit(catalog, s);
      if (req.query.wait === '1') return { ...(await p), running: false, progress: null };
      p.catch(() => undefined);
    }
    const empty = { at: '', ms: 0, pages: [], collections: [], thinCollections: [], recall: [], recallIssues: [], seasonal: [], thinSeasonal: [], summary: '' };
    return { ...(lastAudit() ?? empty), running: auditRunning(), progress: auditProgress() };
  });
  // nightly at about 04:10 server time, with whichever admin session is signed in (a page build needs one)
  // (a 10-minute window checked every 5 min: once per night, not twice)
  let auditNight = '';
  setInterval(() => {
    const now = new Date();
    if (now.getHours() !== 4 || now.getMinutes() < 10 || now.getMinutes() >= 20 || auditNight === now.toDateString() || auditRunning()) return;
    auditNight = now.toDateString();
    const admin = [...catalog.sessions.values()].find((x) => x.profile.isAdmin);
    void (admin ? Promise.resolve(admin) : catalog.auditSession().catch(() => undefined)).then((who) => (who ? runCatalogAudit(catalog, who) : undefined)).then((r) => { if (r) app.log.info({ audit: r.summary, recallIssues: r.recallIssues }, 'catalog audit'); }).catch(() => undefined);
  }, 5 * 60_000).unref();
  // and once after every start, as soon as an admin is signed in: a new build's collections are read the same night, with the seasonal
  // tiles' titles written to the log (what each holiday page shows, checkable without a screen)
  let bootAudit = false;
  const startedAt = Date.now();
  setInterval(() => {
    if (bootAudit || lastAudit()) return;
    bootAudit = true;
    // an admin who is signed in is used; otherwise (after the first 90 s) the server's own audit session, so nobody has to open the app
    const admin = [...catalog.sessions.values()].find((x) => x.profile.isAdmin);
    void (admin ? Promise.resolve(admin) : Date.now() - startedAt < 90_000 ? Promise.resolve(undefined) : catalog.auditSession().catch(() => undefined)).then((who) => {
      if (!who) { bootAudit = false; return undefined; }
      return runCatalogAudit(catalog, who);
    }).then((r) => {
      if (!r) return;
      app.log.info({ pageSizes: r.pages.map((x) => `${x.page}: ${x.rows} rows, ${x.titles} titles`) }, 'catalog audit pages');
      app.log.info({ audit: r.summary, recallIssues: r.recallIssues, thinSeasonal: r.thinSeasonal, seeAllIssues: r.seeAllIssues, searchIssues: r.searchIssues, serviceTotals: r.serviceTotals.map((x) => `${x.service}: TMDB ${x.tmdbMovies} movies + ${x.tmdbShows} shows; page ${x.onPage}; See all ${x.reachable ? 'ok' : 'EMPTY'} (${x.seeAllTotal} titles; search says ${x.searchTotal})`), library: r.library, findable: (catalog as unknown as { findableStats?: () => unknown }).findableStats?.(), collectionCounts: r.collections.filter((c) => /^(bbc|hbo|nat|fx|amc|show|starz|adult|nick|cartoon|disney|pixar|marvel|ghibli|a24)/.test(c.id)).map((c) => `${c.id}: ${c.titles}`), thinCollections: r.thinCollections, badPages: r.pages.filter((x) => x.error || x.problems.length).map((x) => ({ page: x.page, error: x.error, thinRows: x.thinRows, problems: x.problems.slice(0, 8) })) }, 'catalog audit (boot)');
      for (const c of r.seasonal) app.log.info({ seasonal: c.id, day: c.day, n: c.titles, sample: c.sample.join(' | ') }, 'seasonal tile');
    }).catch(() => undefined);
  }, 60_000).unref();
  // and every six hours after that: the pages are rebuilt from live data all day, so the check is repeated, not run once
  setInterval(() => {
    if (!lastAudit() || Date.now() - Date.parse(lastAudit()!.at) < 6 * 3_600_000 || auditRunning()) return;
    const admin = [...catalog.sessions.values()].find((x) => x.profile.isAdmin);
    void (admin ? Promise.resolve(admin) : catalog.auditSession().catch(() => undefined)).then((who) => (who ? runCatalogAudit(catalog, who) : undefined)).then((r) => { if (r) app.log.info({ audit: r.summary, seeAllIssues: r.seeAllIssues, thinCollections: r.thinCollections, badPages: r.pages.filter((x) => x.error || x.problems.length).map((x) => x.page) }, 'catalog audit (6 h)'); }).catch(() => undefined);
  }, 10 * 60_000).unref();
  app.get('/api/admin/stack', async (req) => {
    const s = d.session(req);
    if (!s.profile.isAdmin) throw new HttpError(403, 'Admins only');
    const [services, ...disks] = await Promise.all([
      d.services?.all() ?? Promise.resolve([]),
      probe('Media mount', async () => `${(await readdir('/media')).length} folders readable`),
      probe('Cache disk', async () => {
        const st = statfsSync(cfg.cacheDir);
        const freeGb = (Number(st.bavail) * Number(st.bsize)) / 1e9;
        if (freeGb < 15) throw new Error(`only ${freeGb.toFixed(0)} GB free`);
        return `${freeGb.toFixed(0)} GB free`;
      }),
    ]);
    const all = [...services.map((x) => ({ name: x.label, ok: x.state !== 'bad', warn: x.state === 'warn', ms: x.ms, detail: x.detail })), ...disks];
    return { at: Date.now(), ok: all.every((x) => x.ok), services: all };
  });

  // ---------- routes ----------
  app.post<{ Body: { titleId?: string; season?: number; episodeId?: string; title?: string; kind?: TitleKind } }>(API8.notify, async (req) => {
    const s = d.session(req);
    const b = req.body ?? {};
    if (!b.titleId || !parseTitleId(b.titleId)) throw new HttpError(400, 'Bad title id');
    store.addWatch({ profile: s.userId, titleId: b.titleId, season: Number.isInteger(b.season) ? b.season : undefined, episodeId: typeof b.episodeId === 'string' ? b.episodeId.slice(0, 120) : undefined, name: typeof b.title === 'string' ? b.title.slice(0, 200) : undefined, kind: kindFor(b.titleId, b.kind), seerrUser: s.seerrUserId, createdAt: Date.now() });
    return { ok: true, push: pushOn };
  });
  app.delete<{ Params: { id: string } }>('/api/notify/:id', async (req) => (store.removeWatch(d.session(req).userId, req.params.id), { ok: true }));
  app.get(API8.notifications, async (req) => store.notifications(d.session(req).userId));
  app.post(API8.notificationsRead, async (req) => (store.markRead(d.session(req).userId), { ok: true }));
  app.get(API8.pushKey, async (req, reply) => {
    d.session(req);
    if (!pushOn) return reply.code(404).send({ error: 'Web Push is off (WEB_PUSH=off)' });
    return { publicKey: keys().publicKey };
  });
  app.post<{ Body: PushSubscriptionJson }>(API8.pushSubscribe, async (req) => {
    const s = d.session(req);
    const b = req.body;
    if (!pushOn) throw new HttpError(404, 'Web Push is off');
    if (!b?.endpoint || !b.keys?.p256dh || !b.keys?.auth || b.endpoint.length > 1000 || b.keys.p256dh.length > 200 || b.keys.auth.length > 100) throw new HttpError(400, 'Bad push subscription');
    if (!allowedPushEndpoint(b.endpoint, pushHosts)) throw new HttpError(400, 'Push endpoint is not a known browser push service');
    store.addPush(s.userId, { endpoint: b.endpoint, keys: { p256dh: b.keys.p256dh, auth: b.keys.auth } });
    return { ok: true };
  });
  app.delete<{ Body: { endpoint?: string } }>(API8.pushSubscribe, async (req) => {
    const s = d.session(req);
    if (req.body?.endpoint) store.removePush(req.body.endpoint, s.userId);
    return { ok: true };
  });

  const leavingRow = async (s: Session): Promise<Row | null> => {
    if (!maintainerr) return null;
    const items = await maintainerr.leaving(14).catch(() => []);
    if (!items.length) return null;
    const byId = new Map(items.map((i) => [i.mediaServerId.replace(/-/g, '').toLowerCase(), i]));
    const found = await catalog.jf.items(s.token, s.userId, { ids: items.map((i) => i.mediaServerId).slice(0, 100), kinds: [BaseItemKind.Movie, BaseItemKind.Series, BaseItemKind.Season, BaseItemKind.Episode], limit: 100 }).catch(() => []);
    // a season / episode collection leaves part of a show: list the show, dated by its earliest leaving part
    const seriesFor = new Map<string, string>();
    for (const it of found) if ((it.Type === BaseItemKind.Season || it.Type === BaseItemKind.Episode) && it.SeriesId) seriesFor.set(it.Id!, it.SeriesId);
    const series = seriesFor.size ? await catalog.jf.items(s.token, s.userId, { ids: [...new Set(seriesFor.values())], kinds: [BaseItemKind.Series], limit: 100 }).catch(() => []) : [];
    const seriesById = new Map(series.map((x) => [x.Id!, x]));
    const out = new Map<string, { t: TitleSummary; at: string; part: boolean }>();
    for (const it of found) {
      const li = byId.get((it.Id ?? '').replace(/-/g, '').toLowerCase());
      if (!li) continue;
      const top = seriesFor.has(it.Id!) ? seriesById.get(seriesFor.get(it.Id!)!) : it;
      if (!top) continue;
      const t = fromJellyfin(top);
      if (s.profile.isKids && !KIDS_SAFE.has((top.OfficialRating ?? '').toUpperCase())) continue;
      const prev = out.get(t.id);
      if (!prev || li.leavingOn < prev.at) out.set(t.id, { t: { ...t, leavingOn: li.leavingOn }, at: li.leavingOn, part: top !== it });
    }
    const list = [...out.values()].sort((a, b) => a.at.localeCompare(b.at));
    if (!list.length) return null;
    const day = (iso: string) => new Date(iso).toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
    return { id: 'leaving', title: 'Leaving Soon', layout: 'poster', note: 'Removed by Maintainerr on the date shown', items: list.map((x) => ({ title: x.t, caption: `${x.part ? 'Part leaving' : 'Leaving'} ${day(x.at)}` })) };
  };

  // Leaving Soon is built alongside the rest of Home (inside the Home snapshot), not after it
  catalog.homeExtra = (s) => leavingRow(s).catch(() => null);

  return {
    store,
    arr,
    status,
    episodeStatus,
    timings,
    setReadyProbe: (p) => { readyProbe = p; readyGate = p ? new ReadyGate(p, Number(env.READY_VERIFY_WAIT_MS ?? 1200)) : undefined; },
    searchAgain: watchRound,
    trackStart: (titleId, episodeId) => {
      const key = trackKey(titleId, episodeId);
      gate.begin(key); // background AltMount work (verifier, proven re-checks, blocklist probes, healer sweeps) yields until this one is Ready
      tracker.start(key);
    },
    trackForget: (profile, titleId, episodeId) => {
      const k = trackKey(titleId, episodeId);
      gate.end(k);
      if (timings.isOpen(k)) timings.finish(k, 'cancelled');
      tracker.forget(k);
      store.removeWatch(profile, titleId, episodeId);
    },
    async rate(s, titleId, rating) {
      // Jellyfin keeps the rating of anything on the NAS (likes); everything else — and a copy of everything — lives here
      await catalog.rate(s, titleId, rating);
      store.setRating(s.userId, titleId, rating);
    },
    title(s, t) {
      const r = store.rating(s.userId, t.id);
      const rated = r && !t.user?.rating ? { ...t, user: { ...t.user, rating: r } } : t;
      // a pending "Notify me": the title page offers Cancel (DELETE /api/notify/:id)
      return store.watching(s.userId, t.id) ? { ...rated, user: { ...rated.user, notify: true } } : rated;
    },
    async home(s, h) {
      const row = await leavingRow(s).catch(() => null);
      if (!row) return h;
      const rows = h.rows.filter((r) => r.id !== 'leaving');
      return { ...h, rows: [...rows, row] };
    },
    async sports(s, jf) {
      if (!sportarr || s.profile.isKids) return jf;
      const fx = await sportarr.calendar(7).then((e) => sportsFromSportarr(e, Date.now())).catch(() => [] as SportsEvent[]);
      if (!fx.length) return jf;
      const guide = await catalog.live(s, 24).catch(() => []);
      return linkSportsToGuide(mergeSports(jf, fx), guide, Date.now());
    },
    checkWatches,
    stop: () => clearInterval(tick),
  };
}


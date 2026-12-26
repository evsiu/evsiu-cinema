// Honest "Preparing" states from Radarr / Sonarr (pure; unit + contract tested in tests/unit/prepare.test.ts and
// tests/contract/arr.test.ts). Seerr only says "processing" with a download percentage; Radarr/Sonarr know more:
//
//   queue      GET /api/v3/queue?movieIds= | seriesIds=   status, trackedDownloadState, sizeleft/size, timeleft
//   history    GET /api/v3/history/movie?movieId= | /history/series?seriesId=   grabbed / downloadFailed / imported
//   search     GET /api/v3/command   the latest MoviesSearch / SeriesSearch / EpisodeSearch / SeasonSearch for it:
//              "Completed search for 1 movies. 0 reports downloaded." (MovieSearchService) = no releases found
//   health     GET /api/v3/health    IndexerStatusCheck / IndexerLongTermStatusCheck / IndexerSearchCheck (error),
//              DownloadClientCheck / DownloadClientStatusCheck (error)
//
// Field names and enums are the published OpenAPI specs' (contracts/radarr-openapi.json, sonarr-openapi.json).
import type { PrepareEvent, PrepareSource, PrepareStage, PrepareStageId, PrepareStep, PrepareSub } from './types';
import { parseTimeLeft } from './availability';
import { notReleasedMessage } from './release-gate';

export interface ArrQueueItem {
  /** Sonarr: the episode this queue item is for (episode-scoped snapshots filter on it) */
  episodeId?: number;
  status?: string | null;
  trackedDownloadState?: string | null;
  trackedDownloadStatus?: string | null;
  size?: number;
  sizeleft?: number;
  timeleft?: string | null;
  protocol?: string | null;
  errorMessage?: string | null;
  statusMessages?: { title?: string | null; messages?: string[] | null }[] | null;
  title?: string | null;
  /** QueueResource fields (both arrs): the indexer, the download client's name and its id for the item (AltMount's nzo_id) */
  indexer?: string | null;
  downloadClient?: string | null;
  downloadId?: string | null;
}

export interface ArrHistoryItem {
  episodeId?: number;
  eventType?: string | null;
  date?: string;
  sourceTitle?: string | null;
  downloadId?: string | null;
  /** HistoryResource.data: indexer, releaseGroup, size, protocol ... (strings) */
  data?: Record<string, string | null | undefined> | null;
}

export interface ArrCommand {
  name?: string | null;
  status?: string | null;
  message?: string | null;
  queued?: string;
  started?: string | null;
  ended?: string | null;
}

export interface ArrHealth {
  source?: string | null;
  type?: string | null;
  message?: string | null;
}

export interface ArrSnapshot {
  app: 'radarr' | 'sonarr';
  /** the movie / series exists in Radarr / Sonarr (Seerr has sent it) */
  known: boolean;
  hasFile?: boolean;
  queue: ArrQueueItem[];
  history: ArrHistoryItem[];
  /** the latest search command that covers this movie / series (episode scope: this episode) */
  search?: ArrCommand;
  /** the title / episode cannot exist on any indexer yet (release-gate.ts): Radarr isAvailable=false, or a Sonarr air day ahead */
  unreleased?: { date?: string; label?: string };
  /** the snapshot is scoped to one episode (queue / history / search were filtered to it) */
  episodeScoped?: boolean;
  /** the BFF is grabbing the next live copy right now, after this one failed (grab-follow.ts): never "no copy" meanwhile */
  failover?: boolean;
  health: ArrHealth[];
  now: number;
}

export interface StageResult {
  stage: PrepareStage;
  message: string;
  progress?: number;
  etaSec?: number;
  sizeBytes?: number;
  leftBytes?: number;
  stalled: boolean;
  /** additive detail for the honest-progress payload (stage id, sub-progress, retries, source, indexers, items) */
  detail?: PrepareDetail;
}

/** the optional PrepareEvent fields stageFromArr can fill from the arr alone */
export type PrepareDetail = Partial<Pick<PrepareEvent, 'stageId' | 'sub' | 'retries' | 'source' | 'indexers' | 'items'>>;

const t = (s?: string | null) => (s ? Date.parse(s) || 0 : 0);

/**
 * After a release failed (AltMount's fast-fail segment check) or a search came back empty, the arr has nothing left to try
 * unless a new search is running. This long after the last event with nothing queued / grabbed / searching, the title is
 * "no-release": a terminal, honest state (the UI says so and offers a retry) instead of "Searching indexers" forever.
 */
export const NO_RELEASE_AFTER_MS = 30_000;
const RANK: Record<string, number> = { importing: 6, importPending: 6, imported: 6, importBlocked: 5, downloading: 3, failedPending: 1, failed: 1, ignored: 0 };

/** "Completed search for 1 movies. 0 reports downloaded." / "Episode search completed. 0 reports downloaded." */
export function reportsDownloaded(message?: string | null): number | null {
  const m = /(\d+)\s+reports?\s+downloaded/i.exec(message ?? '');
  return m ? Number(m[1]) : null;
}

/** "Searching indexers for [Title]. 3 active indexers" */
export function activeIndexers(message?: string | null): number | null {
  const m = /(\d+)\s+active indexers?/i.exec(message ?? '');
  return m ? Number(m[1]) : null;
}

const INDEXER_DOWN = /^(IndexerStatusCheck|IndexerLongTermStatusCheck|IndexerSearchCheck|IndexerRssCheck)$/;
const CLIENT_DOWN = /^(DownloadClientCheck|DownloadClientStatusCheck)$/;

export function indexersDown(health: ArrHealth[]): ArrHealth | undefined {
  // "warning" = some indexers failing (others still search); "error" = all of them, or none can search
  // Sonarr / Radarr report "All search-capable indexers are temporarily unavailable due to recent indexer errors" as a WARNING; a search
  // run in that state sees 0 indexers and "completes" with 0 reports, which is not "no release exists" (2026-11-02 false negatives)
  return health.find((h) => INDEXER_DOWN.test(h.source ?? '') && (h.type === 'error' || /all indexers|all (search|rss)-capable indexers|temporarily unavailable/i.test(h.message ?? '')));
}
export function clientDown(health: ArrHealth[]): ArrHealth | undefined {
  return health.find((h) => CLIENT_DOWN.test(h.source ?? '') && (h.type === 'error' || /all download clients/i.test(h.message ?? '')));
}

/** why the arr cannot find or fetch anything right now (health only); undefined = nothing known to be down */
export function pipelineDown(health: ArrHealth[]): 'indexers-down' | 'downloader-down' | undefined {
  if (indexersDown(health)) return 'indexers-down';
  if (clientDown(health)) return 'downloader-down';
  return undefined;
}

/** .NET TimeSpan as Radarr/Sonarr send `timeleft`: "00:12:30", or with days "1.02:03:04" */
export function arrTimeLeft(s?: string | null): number | undefined {
  const d = /^(\d+)\.(\d+):(\d+):(\d+)/.exec(s ?? '');
  if (d) return Number(d[1]) * 86400 + Number(d[2]) * 3600 + Number(d[3]) * 60 + Number(d[4]);
  return parseTimeLeft((s ?? undefined)?.replace(/\.\d+$/, ''));
}

const app = (s: ArrSnapshot) => (s.app === 'radarr' ? 'Radarr' : 'Sonarr');

function stageFromArrCore(s: ArrSnapshot): StageResult | null {
  if (!s.known) return null;
  // ---- something is in the download queue: the most advanced item speaks ----
  const q = [...s.queue].sort((a, b) => (RANK[b.trackedDownloadState ?? ''] ?? 2) - (RANK[a.trackedDownloadState ?? ''] ?? 2))[0];
  if (q) {
    const st = q.trackedDownloadState ?? '';
    const why = q.statusMessages?.flatMap((m) => m.messages ?? []).find(Boolean) ?? q.errorMessage ?? '';
    if (st === 'importing' || st === 'importPending' || st === 'imported') return { stage: 'importing', message: 'Almost there · adding it to your library', progress: 0.9, stalled: false };
    if (st === 'importBlocked') return { stage: 'import-blocked', message: `Found, but ${app(s)} can’t add it to the library${why ? `: ${why}` : ''}`, progress: 0.88, stalled: true };
    if (st === 'failedPending' || st === 'failed' || q.status === 'failed')
      return { stage: 'failed-download', message: `That release failed${why ? ` (${why})` : ''} · ${app(s)} is trying another`, progress: 0.3, stalled: false };
    if (q.status === 'downloadClientUnavailable') return { stage: 'downloader-down', message: 'The download service (AltMount) isn’t answering · it resumes when it’s back', progress: 0.3, stalled: true };
    if (q.status === 'delay') return { stage: 'delayed', message: 'Waiting a little for a better source', progress: 0.25, stalled: false };
    if (q.status === 'queued' || q.status === 'paused') return { stage: 'queued', message: q.status === 'paused' ? 'Source found · paused' : 'Source found · waiting its turn', progress: 0.3, stalled: q.status === 'paused' };
    const size = q.size ?? 0;
    const pct = size > 0 ? Math.max(0, Math.min(1, 1 - (q.sizeleft ?? size) / size)) : 0;
    const eta = arrTimeLeft(q.timeleft);
    return {
      stage: 'downloading',
      message: `Loading · ${Math.round(pct * 100)}%${q.status === 'warning' && why ? ` · ${why}` : ''}`,
      progress: 0.3 + pct * 0.55,
      etaSec: eta,
      sizeBytes: size > 0 ? size : undefined,
      leftBytes: size > 0 ? Math.max(0, q.sizeleft ?? size) : undefined,
      stalled: false,
    };
  }
  // the copy failed and the next live one is being searched for and grabbed now: that is what is happening, not "no copy found"
  if (s.failover && !s.unreleased) return { stage: 'searching', message: 'That copy was taken down · getting the next one', progress: 0.22, stalled: false };
  const since = Math.max(t(s.search?.queued), t(s.search?.started)) || s.now - 15 * 60_000;
  const grabbed = s.history.filter((h) => h.eventType === 'grabbed' && t(h.date) >= since - 60_000).sort((a, b) => t(b.date) - t(a.date))[0];
  const failed = s.history.find((h) => h.eventType === 'downloadFailed' && t(h.date) >= since - 60_000);
  // grabbed, not in the queue yet (the download client is taking it)
  if (grabbed && (!failed || t(failed.date) < t(grabbed.date))) return { stage: 'grabbed', message: 'Source chosen · starting', progress: 0.28, stalled: false };
  // not released yet: nothing to look for, nothing failed, nothing to retry by hand. Honest and calm; it moves on by itself on the day
  if (s.unreleased) return { stage: 'not-released', message: s.unreleased.label ?? notReleasedMessage(s.unreleased.date), progress: 0.1, stalled: false };
  // a copy came up incomplete on Usenet and Sonarr/Radarr has not queued the next one yet: say so, with the real count
  const searchRunning = !!s.search && (s.search.status === 'queued' || s.search.status === 'started');
  if (failed && !searchRunning && s.now - Math.max(t(failed.date), t(s.search?.ended)) > NO_RELEASE_AFTER_MS) {
    const n = s.history.filter((h) => h.eventType === 'downloadFailed' && t(h.date) >= since - 60_000).length;
    return { stage: 'no-release', message: `${n === 1 ? 'The only copy' : `All ${n} copies`} found came up incomplete on Usenet and nothing else is available · not available right now, ${app(s)} will try again when new uploads appear`, progress: 0.18, stalled: true };
  }
  if (failed) {
    const n = s.history.filter((h) => h.eventType === 'downloadFailed' && t(h.date) >= since - 60_000).length;
    return { stage: 'failed-download', message: `${n === 1 ? 'A copy' : `${n} copies`} came up incomplete on Usenet · ${app(s)} is trying the next release`, progress: 0.3, stalled: false };
  }
  // ---- nothing downloading: why? ----
  const down = indexersDown(s.health);
  if (down) return { stage: 'indexers-down', message: 'The search service is waking up · retrying in a moment (this is not a missing title)', progress: 0.18, stalled: true };
  const dc = clientDown(s.health);
  if (dc) return { stage: 'downloader-down', message: `The download service (AltMount) isn’t answering${dc.message ? ` (${dc.message})` : ''}`, progress: 0.18, stalled: true };
  const c = s.search;
  // health lags (cached 30 s, errors swallowed as []): a search that ran with "0 active indexers" found nothing because it could not look
  if (c && c.status === 'completed' && activeIndexers(c.message) === 0) return { stage: 'indexers-down', message: 'The search service is waking up · retrying in a moment (this is not a missing title)', progress: 0.18, stalled: true };
  if (c && (c.status === 'queued' || c.status === 'started')) {
    const n = activeIndexers(c.message);
    if (n === 0) return { stage: 'indexers-down', message: 'No indexer is enabled for searching', progress: 0.15, stalled: true };
    // a new search starts after every failed copy: the earlier failures (older than this search) are the real story, not "Searching" from scratch
    const earlier = s.history.filter((h) => h.eventType === 'downloadFailed' && t(h.date) >= s.now - 30 * 60_000).length;
    if (earlier > 0) return { stage: 'searching', message: `${earlier} cop${earlier === 1 ? 'y' : 'ies'} found so far had been taken down from Usenet · searching for another${n ? ` (${n} indexer${n === 1 ? '' : 's'})` : ''}`, progress: 0.2, stalled: false };
    return { stage: 'searching', message: n ? `Searching ${n} indexer${n === 1 ? '' : 's'}` : 'Searching indexers', progress: 0.18, stalled: false };
  }
  if (c && c.status === 'completed' && reportsDownloaded(c.message) === 0) {
    // the search found copies (they are blocklisted now) but every one was incomplete on Usenet: say that, not "nothing found"
    const gone = s.history.filter((h) => h.eventType === 'downloadFailed' && t(h.date) >= s.now - 24 * 3600_000).length;
    if (s.episodeScoped) return { stage: 'no-release', message: gone > 0 ? `Every copy of this episode found had been taken down from Usenet (${gone} tried) · not available right now` : 'No release of this episode found on your indexers · not available right now', progress: 0.18, stalled: true };
    if (gone > 0) return { stage: 'no-releases', message: `Every copy found had been taken down from Usenet (${gone} tried) · ${app(s)} keeps checking for new uploads`, progress: 0.18, stalled: true };
    return { stage: 'no-releases', message: `No release found on your indexers yet · ${app(s)} keeps checking new uploads`, progress: 0.18, stalled: true };
  }
  if (c && (c.status === 'failed' || c.status === 'aborted')) return { stage: 'no-releases', message: `The search didn’t finish (${c.message ?? c.status}) · ${app(s)} retries on its schedule`, progress: 0.18, stalled: true };
  // an episode with no running search, nothing queued, grabbed or failed since the last search (or no search known at all) and no
  // history in the last minutes: the arr is not looking, so "Searching indexers" would be a lie
  if (s.episodeScoped && !searchRunning && !!c && s.now - Math.max(t(c.ended), t(c.queued)) >= NO_RELEASE_AFTER_MS) {
    return { stage: 'no-release', message: `Not available right now · ${app(s)} has no release to download and will try again when new uploads appear`, progress: 0.18, stalled: true };
  }
  return { stage: 'searching', message: 'Searching indexers', progress: 0.18, stalled: false };
}

/** the queue row that speaks (the most advanced one), as stageFromArr picks it */
export function topQueueItem(s: Pick<ArrSnapshot, 'queue'>): ArrQueueItem | undefined {
  return [...s.queue].sort((a, b) => (RANK[b.trackedDownloadState ?? ''] ?? 2) - (RANK[a.trackedDownloadState ?? ''] ?? 2))[0];
}

/** PrepareStage -> the finer stage id (the failed ones map to where the pipeline is working again: the search) */
export const STAGE_ID: Record<PrepareStage, PrepareStageId> = {
  searching: 'searching',
  grabbed: 'chosen',
  queued: 'fetching',
  delayed: 'searching',
  downloading: 'fetching',
  importing: 'importing',
  'import-blocked': 'importing',
  'failed-download': 'searching',
  'no-releases': 'searching',
  'no-release': 'searching',
  'not-released': 'searching',
  'indexers-down': 'searching',
  'downloader-down': 'fetching',
  verifying: 'verifying',
};

const num = (v: unknown): number | undefined => {
  const n = typeof v === 'string' ? Number(v) : typeof v === 'number' ? v : NaN;
  return Number.isFinite(n) && n > 0 ? n : undefined;
};

/** what the arr alone can say beyond the stage: see PrepareEvent's optional fields. Pure; never throws. */
export function detailFromArr(s: ArrSnapshot, r: StageResult): PrepareDetail {
  const d: PrepareDetail = { stageId: STAGE_ID[r.stage] };
  const since = Math.max(t(s.search?.queued), t(s.search?.started)) || s.now - 15 * 60_000;
  const failedRows = s.history.filter((h) => h.eventType === 'downloadFailed' && t(h.date) >= since - 60_000);
  // (the same 30 min window as the "N copies found so far had been taken down" message, so the number and the sentence agree)
  const retries = Math.max(failedRows.length, s.history.filter((h) => h.eventType === 'downloadFailed' && t(h.date) >= s.now - 30 * 60_000).length);
  if (retries) d.retries = retries;
  const q = topQueueItem(s);
  const grabbed = s.history.filter((h) => h.eventType === 'grabbed' && t(h.date) >= since - 60_000).sort((a, b) => t(b.date) - t(a.date))[0];
  const src: PrepareSource = {};
  const indexer = q?.indexer ?? grabbed?.data?.indexer;
  if (indexer) src.indexer = String(indexer);
  const size = q?.size && q.size > 0 ? q.size : num(grabbed?.data?.size);
  if (size) src.sizeBytes = size;
  const group = grabbed?.data?.releaseGroup;
  if (group) src.group = String(group);
  const protocol = q?.protocol ?? grabbed?.data?.protocol;
  if (protocol) src.protocol = String(protocol).toLowerCase().replace(/^releaseprotocol\./, '');
  if (Object.keys(src).length && (q || grabbed)) d.source = src;
  const n = s.search && (s.search.status === 'queued' || s.search.status === 'started') ? activeIndexers(s.search.message) : null;
  if (n) d.indexers = n;
  if (r.stage === 'downloading' && r.sizeBytes && r.leftBytes !== undefined) {
    const sub: PrepareSub = { kind: 'bytes', done: Math.max(0, r.sizeBytes - r.leftBytes), total: r.sizeBytes };
    d.sub = sub;
  }
  // a season / whole show: how many of its episodes are in the queue / imported / failed in this request
  if (s.app === 'sonarr' && !s.episodeScoped) {
    const queued = new Set(s.queue.map((x) => x.episodeId).filter((x): x is number => x !== undefined));
    const imported = new Set(s.history.filter((h) => /^(downloadFolderImported|episodeFileImported)$/i.test(h.eventType ?? '') && t(h.date) >= since - 60_000).map((h) => h.episodeId).filter((x): x is number => x !== undefined));
    const failed = new Set(failedRows.map((h) => h.episodeId).filter((x): x is number => x !== undefined));
    if (queued.size || imported.size || failed.size) d.items = { queued: queued.size, imported: imported.size, failed: failed.size };
  }
  return d;
}

export function stageFromArr(s: ArrSnapshot): StageResult | null {
  const r = stageFromArrCore(s);
  if (!r) return null;
  try {
    return { ...r, detail: detailFromArr(s, r) };
  } catch {
    return r; // the detail is a bonus: it never breaks the stage
  }
}

/** the stage means "nothing can be had right now" and the UI offers a retry (terminal, but a later grab moves it on) */
export const isNoRelease = (stage?: string | null): boolean => stage === 'no-release' || stage === 'no-releases';
/**
 * The arr is already working on a release for this item (grabbed, queued, downloading, importing, verifying, or the step says a source
 * was found). A "not found" the search ladder noted earlier is then stale and must not be shown: on 6 Dec 2026 a whole-show search grabbed
 * an episode while the person's own Get ran the ladder, and the screen said "Not found on your indexers" for the 40 s the episode was
 * importing (routes8 withNotFound).
 */
const LIVE_STAGES = new Set<string>(['grabbed', 'queued', 'downloading', 'importing', 'verifying']);
export function arrHasRelease(ev: Pick<PrepareEvent, 'step' | 'stage' | 'stageId'>): boolean {
  if (ev.step === 'found' || ev.step === 'mounted' || ev.step === 'library') return true;
  if (ev.stage && LIVE_STAGES.has(ev.stage)) return true;
  return ev.stageId === 'chosen' || ev.stageId === 'fetching' || ev.stageId === 'importing' || ev.stageId === 'library' || ev.stageId === 'verifying';
}
/** the title is not out yet (a date, or none known): not an error, and the UI says when */
export const isNotReleased = (stage?: string | null): boolean => stage === 'not-released';

/**
 * Two states of the Preparing screen that used to read as plain "Getting it ready":
 *   - `importing`: the file is here and the arr is adding it to the library (a short, honest "Importing" with its own line, not a stall);
 *   - `try-another`: the source that was found did not work (an incomplete copy, a failed download, an import it cannot make); the arr
 *     is moving on by itself and the person may ask for another source at once ("Try another source").
 */
export type PrepareNotice = 'importing' | 'try-another' | null;
export function prepareNotice(stage?: string | null): PrepareNotice {
  if (stage === 'importing') return 'importing';
  if (stage === 'failed-download' || stage === 'import-blocked') return 'try-another';
  return null;
}

const RANK_STEP: Record<PrepareStep, number> = { requested: 0, searching: 1, found: 2, mounted: 3, library: 4, ready: 5, failed: 5 };

const STEP: Record<PrepareStage, PrepareStep | null> = {
  searching: 'searching',
  grabbed: 'found',
  queued: 'found',
  delayed: 'searching',
  downloading: 'found',
  importing: 'library',
  'import-blocked': 'library',
  'failed-download': null,
  'no-releases': 'searching',
  'no-release': 'searching',
  'not-released': 'searching',
  'indexers-down': 'searching',
  'downloader-down': null,
  verifying: 'library',
};

/** Overlay the arr stage on the event Seerr + Jellyfin produced (never downgrades a ready/failed/requested event). */
export function withStage(ev: PrepareEvent, st: StageResult | null): PrepareEvent {
  if (!st || ev.step === 'ready' || ev.step === 'failed' || ev.step === 'requested') return ev;
  let step = STEP[st.stage] ?? ev.step;
  // NzbDav: a "download" is the release being mounted; a usenet item at ~100 % is streamable already
  if (st.stage === 'downloading') step = (st.progress ?? 0) >= 0.84 ? 'mounted' : 'found';
  // never step backwards: Seerr already saw a download / the library scan (Radarr's queue can lag or be cleared)
  if (RANK_STEP[step] < RANK_STEP[ev.step]) return ev;
  return { ...ev, ...(st.detail ?? {}), step, stage: st.stage, stalled: st.stalled, message: st.message, progress: Math.max(ev.progress, st.progress ?? 0), etaSec: st.etaSec ?? ev.etaSec, sizeBytes: st.sizeBytes, leftBytes: st.leftBytes };
}

/**
 * The long-poll change signature of GET /api/status/:id?wait&sig= (server and client compute it with THIS function, so they always agree).
 * A held request is released as soon as it differs from what the client last saw. It covers the old `step|progress|message` and now also the
 * stage id, the sub-progress in whole percent of its total (`sub`, bytes), the queue position (`queue`), the retry count and the degraded flag:
 * a bytes or queue change wakes the poll instead of waiting for the hold to lapse. (Percent buckets, not raw bytes: a transfer moving every
 * second must not turn every held poll into an immediate answer.)
 */
export function statusSig(ev: Pick<PrepareEvent, 'step' | 'progress' | 'message'> & Partial<Pick<PrepareEvent, 'stageId' | 'sub' | 'queue' | 'retries' | 'degraded'>>): string {
  const sub = ev.sub && ev.sub.total > 0 ? Math.round((ev.sub.done / ev.sub.total) * 100) : '';
  const queue = ev.queue ? `${ev.queue.ahead}/${ev.queue.total}` : '';
  return `${ev.step}|${Math.round(ev.progress * 100)}|${ev.message}|${ev.stageId ?? ''}|${sub}|${queue}|${ev.retries ?? ''}|${ev.degraded ? 1 : ''}`;
}

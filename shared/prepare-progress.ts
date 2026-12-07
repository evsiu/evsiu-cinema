// An honest model of "how far along is this preparation" (pure; tests/unit/prepare-progress.test.ts).
// Design and numbers: docs/pipeline-assessment-2026-11-05.md. The rules:
//
//   1. The bar only moves forward. A retry (the arr dropped a copy and searches again), a stage that reports an earlier id, a smaller
//      reading from a different queue item: none of them pull it back. They set `retrying` instead.
//   2. A stage with a real measurement (the arr queue's bytes) is drawn from that measurement (`mode: 'measured'`). A stage without one
//      creeps along an asymptote that never reaches the end of the stage on time alone (`mode: 'staged'`), and stops creeping when
//      nothing has changed for a while (a stall), so the bar never keeps walking while nothing happens.
//   3. A time left is only given when it is earned: from the measured download speed, or from finished preparations on this server
//      (>= 3). From the built-in seed weights there is no time left (`etaBasis: 'none'`): the screen says so instead of counting down a guess.
//   4. Nothing known about the stage (an old server, no event yet): `mode: 'unknown'`, no fraction.
//
// The stage weights are seconds per stage. `weightsFromTimings` derives them from the server's persisted timings
// (GET /api/admin/prepare-timings records); `seedWeights` is the fallback and is NOT a measurement: see SEED_BASIS.
import type { PrepareEvent, PrepareStageId } from './types';
import { STAGE_ID } from './prepare-stage';

export type PrepareKind = 'movie' | 'episode' | 'season' | 'show';
export type WorkStage = Exclude<PrepareStageId, 'ready'>;
export const WORK_STAGES: readonly WorkStage[] = ['request', 'adding', 'searching', 'chosen', 'fetching', 'importing', 'library', 'verifying'];
export const STAGE_ORDER: readonly PrepareStageId[] = [...WORK_STAGES, 'ready'];

/**
 * The caption of each stage on the Preparing screen. `verifying` is its own honest stage: the file is in the library and the Ready probe is
 * checking that it really plays (3 ranged reads through the mount, <= 8 s). It is never "Ready" and never 100 %: the held fraction is capped
 * below 1 until the probe has passed and the server says `ready` (nextProgress caps every non-ready stage at 0.99).
 */
export const STAGE_CAPTION: Record<PrepareStageId, string> = {
  request: 'Requested',
  adding: 'Adding it',
  searching: 'Finding a source',
  chosen: 'Source found',
  fetching: 'Loading',
  importing: 'Importing',
  library: 'Adding to your library',
  verifying: 'Checking it plays',
  ready: 'Ready',
};
/** the message the server sends while the Ready probe runs (PrepareEvent.message, stage 'verifying') */
export const VERIFYING_MESSAGE = STAGE_CAPTION.verifying;

export type StageSeconds = Record<WorkStage, number>;
export interface StageWeights {
  sec: StageSeconds;
  /** 'history': derived from finished preparations on this server. 'seed': built-in, not a measurement (no time left is derived from it) */
  from: 'history' | 'seed';
  samples: number;
  /** median / p90 of whole finished preparations, seconds (history only) */
  totalP50Sec?: number;
  totalP90Sec?: number;
}

/**
 * Seed seconds per stage. They sum to the tracker's built-in typical totals (episode 45 s, movie 75 s, server/src/prepare-track.ts), which
 * are themselves unmeasured defaults. Only three entries are anchored in a measurement:
 *   fetching  8 s   Sonarr grab -> symlink, two episodes (8.2 s, 7.7 s), docs/jellyfin-add-delay-2026-11-03.md
 *   library  15 s   Jellyfin's library monitor delay (15.3 s, 15.5 s in the same document)
 *   verifying 8 s   READY_PROBE_CAP_SEC, an upper bound, not a typical value
 * Everything else is an apportioning of the remainder and only fixes the bar's geometry before the server has history.
 */
export const SEED_BASIS = 'median of 18 finished preparations on the NAS (7 Nov to 6 Dec 2026: movie p50 17 s, episode p50 13 s); request is a guess';
const SEED: Record<'movie' | 'episode', StageSeconds> = {
  episode: { request: 1, adding: 3.8, searching: 0.5, chosen: 1.1, fetching: 4.6, importing: 0.7, library: 3.3, verifying: 1.1 },
  movie: { request: 1, adding: 0.5, searching: 6.1, chosen: 3.3, fetching: 4.4, importing: 0.5, library: 1.9, verifying: 1 },
};
export const seedWeights = (kind: PrepareKind): StageWeights => ({ sec: { ...SEED[kind === 'movie' ? 'movie' : 'episode'] }, from: 'seed', samples: 0 });

/** the stage names the pipeline may be quiet in before a stall is declared: max(floor, 4 x the stage's typical time) */
export const STALL_FLOOR_SEC: Record<WorkStage, number> = { request: 10, adding: 25, searching: 40, chosen: 20, fetching: 40, importing: 25, library: 40, verifying: 15 };

// ---------- weights from the persisted timings ----------
/** the fields of prepare-timings.ts TimingRecord this needs (kept structural so shared/ does not import server/) */
export interface TimingLike {
  kind: 'movie' | 'episode';
  titleId?: string;
  episodeId?: string;
  outcome: string;
  totalMs?: number;
  stages: Partial<Record<'request' | 'search' | 'sourceChosen' | 'grab' | 'import' | 'refresh' | 'ready', number>>;
  flags?: string[];
}

const median = (a: number[]): number | undefined => {
  if (!a.length) return undefined;
  const s = [...a].sort((x, y) => x - y);
  return s[Math.floor(s.length / 2)];
};
const pct = (a: number[], p: number): number | undefined => {
  if (!a.length) return undefined;
  const s = [...a].sort((x, y) => x - y);
  return s[Math.min(s.length - 1, Math.floor(p * s.length))];
};

/** which timing records describe this kind: a film, one episode, or a season / show (an episode-kind record without an episode id) */
function matches(r: TimingLike, kind: PrepareKind): boolean {
  if (kind === 'movie') return r.kind === 'movie';
  if (kind === 'episode') return r.kind === 'episode' && !!r.episodeId;
  return r.kind === 'episode' && !r.episodeId;
}

/**
 * Per-stage seconds from finished preparations (needs >= `minSamples`, else the seed). The recorded offsets only separate:
 *   request -> search          = adding        search -> sourceChosen = searching     sourceChosen -> grab = chosen
 *   grab -> refresh            = fetching      refresh -> ready      = importing + library + verifying (split by the seed's shares)
 * A stage whose two offsets are missing keeps its seed. `request` keeps its seed (it is not separable). A record that was replaced,
 * restarted or failed is left out: its offsets describe a different path.
 */
export function weightsFromTimings(records: TimingLike[], kind: PrepareKind, minSamples = 3): StageWeights {
  const base = seedWeights(kind);
  const ok = records.filter((r) => matches(r, kind) && r.outcome === 'ready' && r.stages.ready !== undefined && !(r.flags ?? []).some((f) => f === 'replacing' || f === 'process-restarted' || f === 'ready-probe-failed'));
  if (ok.length < minSamples) return base;
  const seg = (a: (r: TimingLike) => number | undefined, b: (r: TimingLike) => number | undefined): number | undefined =>
    median(ok.map((r) => { const x = a(r); const y = b(r); return x !== undefined && y !== undefined && y >= x ? (y - x) / 1000 : NaN; }).filter((n) => Number.isFinite(n)));
  const st = (k: keyof TimingLike['stages']) => (r: TimingLike) => r.stages[k];
  const adding = seg(() => 0, st('search'));
  const searching = seg(st('search'), st('sourceChosen'));
  const chosen = seg(st('sourceChosen'), st('grab'));
  const fetching = seg(st('grab'), st('refresh'));
  const tail = seg(st('refresh'), st('ready'));
  const sec = { ...base.sec };
  const floor = 0.5;
  if (adding !== undefined) sec.adding = Math.max(floor, adding);
  if (searching !== undefined) sec.searching = Math.max(floor, searching);
  if (chosen !== undefined) sec.chosen = Math.max(floor, chosen);
  if (fetching !== undefined) sec.fetching = Math.max(floor, fetching);
  if (tail !== undefined) {
    const seedTail = base.sec.importing + base.sec.library + base.sec.verifying;
    for (const k of ['importing', 'library', 'verifying'] as const) sec[k] = Math.max(floor, tail * (base.sec[k] / seedTail));
  }
  const totals = ok.map((r) => (r.totalMs ?? r.stages.ready ?? 0) / 1000).filter((n) => n > 0);
  return { sec, from: 'history', samples: ok.length, totalP50Sec: median(totals), totalP90Sec: pct(totals, 0.9) };
}

// ---------- which stage is an event in ----------
/** the event's stage id: the server's `stageId`, else derived from `stage` / `step` / the message (an older server) */
export function stageIdFor(ev: Pick<PrepareEvent, 'step' | 'stage' | 'stageId' | 'message'>): PrepareStageId | undefined {
  if (ev.stageId) return ev.stageId;
  if (ev.step === 'ready') return 'ready';
  if (ev.step === 'failed') return undefined;
  if (ev.stage) return STAGE_ID[ev.stage];
  switch (ev.step) {
    case 'requested': return 'request';
    case 'searching': return /pick it up|asking .* again|waiting for/i.test(ev.message ?? '') ? 'adding' : 'searching';
    case 'found': return 'chosen';
    case 'mounted': return 'importing';
    case 'library': return 'library';
    default: return undefined;
  }
}

// ---------- the model ----------
export interface ProgressState {
  /** held fraction 0..1, never decreases */
  fraction: number;
  stageId?: PrepareStageId;
  /** when this stage was first seen (the caller's clock) */
  stageSince: number;
  /** when anything visible last changed */
  changedAt: number;
  sig: string;
  retries: number;
}

export type ProgressEvent = Pick<PrepareEvent, 'step' | 'message'> & Partial<Pick<PrepareEvent, 'stage' | 'stageId' | 'sub' | 'queue' | 'retries' | 'stalled' | 'idleMs'>>;

export interface ProgressInput {
  kind: PrepareKind;
  now: number;
  event?: ProgressEvent;
  /** bytes per second measured from successive sub-progress readings (shared/prepare-eta.ts measure().speedBps) */
  speedBps?: number;
}

export interface ProgressView {
  /** 0..1, or undefined while nothing is known */
  fraction?: number;
  /** measured: a real reading drives the stage. staged: stage known, movement inside it is estimated. unknown: nothing known. done / failed: terminal */
  mode: 'measured' | 'staged' | 'unknown' | 'done' | 'failed';
  stageId?: PrepareStageId;
  /** 1-based position among the work stages, and their count (for "step 3 of 8") */
  stageIndex: number;
  stageCount: number;
  /** nothing has changed for longer than this stage is allowed to be quiet, or the server says nothing will move */
  stalled: boolean;
  stallReason?: 'server' | 'no-signal';
  idleSec: number;
  /** a copy failed and the pipeline is looking for / choosing the next one (the bar holds, the stage is an earlier one) */
  retrying: boolean;
  retries: number;
  /** the stage is past twice its typical time (and not stalled): "taking longer than usual" */
  slow: boolean;
  etaSec?: number;
  etaBasis: 'speed' | 'history' | 'none';
}

const rankOf = (id: PrepareStageId): number => STAGE_ORDER.indexOf(id);
const clamp01 = (n: number): number => Math.min(1, Math.max(0, n));
/** the share of a stage the clock alone may cover */
const CREEP_CAP = 0.9;

export function stallAfterSec(w: StageWeights, id: WorkStage): number {
  return Math.max(STALL_FLOOR_SEC[id], 4 * w.sec[id]);
}

export function nextProgress(prev: ProgressState | undefined, input: ProgressInput, weights: StageWeights = seedWeights(input.kind)): { state: ProgressState; view: ProgressView } {
  const { now, event: ev } = input;
  const idle = (s: ProgressState | undefined): number => (s ? Math.max(0, Math.round((now - s.changedAt) / 1000)) : 0);
  const base: Pick<ProgressView, 'stageCount' | 'etaBasis' | 'retries' | 'retrying' | 'slow' | 'stalled'> = { stageCount: WORK_STAGES.length, etaBasis: 'none', retries: prev?.retries ?? 0, retrying: false, slow: false, stalled: false };
  const empty: ProgressState = prev ?? { fraction: 0, stageSince: now, changedAt: now, sig: '', retries: 0 };
  if (!ev) return { state: empty, view: { ...base, mode: 'unknown', fraction: prev?.fraction, stageIndex: prev?.stageId ? Math.min(rankOf(prev.stageId) + 1, WORK_STAGES.length) : 0, idleSec: idle(prev) } };
  if (ev.step === 'ready') {
    const state = { ...empty, fraction: 1, stageId: 'ready' as const, changedAt: now, sig: 'ready' };
    return { state, view: { ...base, mode: 'done', fraction: 1, stageId: 'ready', stageIndex: WORK_STAGES.length, idleSec: 0, etaSec: 0 } };
  }
  if (ev.step === 'failed') return { state: empty, view: { ...base, mode: 'failed', fraction: prev?.fraction, stageId: prev?.stageId, stageIndex: prev?.stageId ? Math.min(rankOf(prev.stageId) + 1, WORK_STAGES.length) : 0, idleSec: idle(prev) } };
  const id = stageIdFor(ev);
  if (!id || id === 'ready') return { state: empty, view: { ...base, mode: 'unknown', fraction: prev?.fraction, stageIndex: 0, idleSec: idle(prev) } };
  const stage = id as WorkStage;
  const w = weights.sec;
  const total = WORK_STAGES.reduce((a, k) => a + w[k], 0);
  const before = WORK_STAGES.slice(0, rankOf(stage)).reduce((a, k) => a + w[k], 0);

  const retries = Math.max(prev?.retries ?? 0, ev.retries ?? 0);
  const sig = `${stage}|${ev.sub?.done ?? ''}|${ev.queue?.ahead ?? ''}|${retries}`;
  const sameStage = prev?.stageId === stage;
  const stageSince = sameStage ? prev!.stageSince : now;
  // the first sighting after a re-opened screen: the server's idle time says how long nothing has changed already
  const changedAt = prev ? (prev.sig === sig ? prev.changedAt : now) : now - Math.max(0, ev.idleMs ?? 0);
  const idleSec = Math.max(0, Math.round((now - changedAt) / 1000));
  const stageSec = Math.max(0, (now - stageSince) / 1000);

  const serverStall = ev.stalled === true;
  const quietFor = stallAfterSec(weights, stage);
  const waitingInQueue = stage === 'fetching' && (ev.queue?.ahead ?? 0) > 0;
  // waiting its turn behind other imports is not a stall while the queue moves (its position is part of `sig`)
  const noSignalStall = !serverStall && idleSec > quietFor;
  const stalled = serverStall || noSignalStall;

  const measured = stage === 'fetching' && !!ev.sub && ev.sub.total > 0;
  let within: number;
  if (measured) within = clamp01(ev.sub!.done / ev.sub!.total);
  else if (stalled || waitingInQueue) within = 0;
  else within = CREEP_CAP * (1 - Math.exp(-Math.min(stageSec, quietFor) / Math.max(1, w[stage])));
  const raw = total > 0 ? (before + w[stage] * within) / total : 0;
  const fraction = Math.min(0.99, Math.max(prev?.fraction ?? 0, raw));

  const retrying = retries > 0 && rankOf(stage) <= rankOf('chosen');
  const slow = !stalled && stageSec > Math.max(15, 2 * w[stage]);

  let etaSec: number | undefined;
  let etaBasis: ProgressView['etaBasis'] = 'none';
  if (!stalled) {
    const after = WORK_STAGES.slice(rankOf(stage) + 1).reduce((a, k) => a + w[k], 0);
    if (measured && input.speedBps && input.speedBps > 0 && ev.sub!.total > ev.sub!.done) {
      etaSec = Math.ceil((ev.sub!.total - ev.sub!.done) / input.speedBps + after);
      etaBasis = 'speed';
    } else if (weights.from === 'history') {
      etaSec = Math.ceil(Math.max(0.25 * w[stage], w[stage] - stageSec) + after);
      etaBasis = 'history';
    }
  }
  const state: ProgressState = { fraction, stageId: stage, stageSince, changedAt, sig, retries };
  return {
    state,
    view: { mode: measured ? 'measured' : 'staged', fraction, stageId: stage, stageIndex: rankOf(stage) + 1, stageCount: WORK_STAGES.length, stalled, ...(stalled ? { stallReason: serverStall ? ('server' as const) : ('no-signal' as const) } : {}), idleSec, retrying, retries, slow, etaSec, etaBasis },
  };
}

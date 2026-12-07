// shared/prepare-progress.ts: the honest progress model (docs/notes/pipeline-assessment-2026-11-05.md).
import { describe, expect, it } from 'vitest';
import { STALL_FLOOR_SEC, WORK_STAGES, nextProgress, seedWeights, stageIdFor, weightsFromTimings, type ProgressEvent, type ProgressState, type StageWeights, type TimingLike } from '../../shared/prepare-progress';
import type { PrepareStageId } from '../../shared/types';

const T0 = 1_000_000;
const ev = (stageId: PrepareStageId, o: Partial<ProgressEvent> = {}): ProgressEvent => ({ step: 'searching', message: '', stageId, ...o });
/** run a script of [secondsSinceStart, event] through the model; returns every view */
function run(script: [number, ProgressEvent | undefined][], kind: 'movie' | 'episode' = 'episode', w: StageWeights = seedWeights(kind), speed?: Record<number, number>) {
  let st: ProgressState | undefined;
  return script.map(([sec, e]) => {
    const r = nextProgress(st, { kind, now: T0 + sec * 1000, event: e, speedBps: speed?.[sec] }, w);
    st = r.state;
    return r.view;
  });
}

describe('stageIdFor: older servers send no stageId', () => {
  it('prefers the server\'s id, then stage, then step + message', () => {
    expect(stageIdFor({ step: 'searching', message: '', stageId: 'chosen' })).toBe('chosen');
    expect(stageIdFor({ step: 'found', message: '', stage: 'downloading' })).toBe('fetching');
    expect(stageIdFor({ step: 'found', message: '', stage: 'grabbed' })).toBe('chosen');
    expect(stageIdFor({ step: 'library', message: '', stage: 'importing' })).toBe('importing');
    expect(stageIdFor({ step: 'requested', message: '' })).toBe('request');
    expect(stageIdFor({ step: 'searching', message: 'Waiting for Radarr to pick it up' })).toBe('adding');
    expect(stageIdFor({ step: 'searching', message: 'Finding a source' })).toBe('searching');
    expect(stageIdFor({ step: 'mounted', message: '' })).toBe('importing');
    expect(stageIdFor({ step: 'library', message: '' })).toBe('library');
    expect(stageIdFor({ step: 'ready', message: '' })).toBe('ready');
    expect(stageIdFor({ step: 'failed', message: '' })).toBeUndefined();
  });
});

describe('monotonic fraction', () => {
  it('never decreases across stages, retries, stage regressions and smaller sub readings', () => {
    const views = run([
      [0, ev('request')], [2, ev('adding')], [8, ev('searching')], [20, ev('chosen')],
      [25, ev('fetching', { sub: { kind: 'bytes', done: 800, total: 1000 } })],
      // the copy failed: the arr searches again (stage goes BACK, the retry count goes up)
      [30, ev('searching', { retries: 1 })], [40, ev('chosen', { retries: 1 })],
      // a second queue item reports a smaller reading
      [45, ev('fetching', { sub: { kind: 'bytes', done: 10, total: 1000 }, retries: 1 })],
      [60, ev('importing', { retries: 1 })], [70, ev('library', { retries: 1 })],
    ]);
    const f = views.map((v) => v.fraction!);
    for (let i = 1; i < f.length; i++) expect(f[i], `step ${i}`).toBeGreaterThanOrEqual(f[i - 1]!);
    expect(Math.max(...f)).toBeLessThan(1); // 1 is only for Ready
    expect(views[5]).toMatchObject({ stageId: 'searching', retrying: true, retries: 1 });
    expect(views[5]!.fraction).toBe(views[4]!.fraction); // held, not walked back
    expect(views[7]).toMatchObject({ retrying: false, mode: 'measured' });
  });

  it('Ready is 1, mode done; failed keeps the held fraction', () => {
    const [a, b, c] = run([[0, ev('fetching', { sub: { kind: 'bytes', done: 500, total: 1000 } })], [5, { step: 'failed', message: 'x' }], [6, { step: 'ready', message: 'Ready' }]]);
    expect(b).toMatchObject({ mode: 'failed', fraction: a!.fraction });
    expect(c).toMatchObject({ mode: 'done', fraction: 1, etaSec: 0 });
  });

  it('a measured stage is drawn from the measurement, inside the stage\'s own slice', () => {
    const w = seedWeights('episode');
    const total = WORK_STAGES.reduce((s, k) => s + w.sec[k], 0);
    const before = WORK_STAGES.slice(0, WORK_STAGES.indexOf('fetching')).reduce((s, k) => s + w.sec[k], 0);
    const [half] = run([[0, ev('fetching', { sub: { kind: 'bytes', done: 500, total: 1000 } })]]);
    expect(half!.mode).toBe('measured');
    expect(half!.fraction).toBeCloseTo((before + w.sec.fetching * 0.5) / total, 6);
  });
});

describe('creep without a signal', () => {
  it('moves inside a stage but never reaches the end of it on time alone', () => {
    const w = seedWeights('episode');
    const total = WORK_STAGES.reduce((s, k) => s + w.sec[k], 0);
    const upTo = WORK_STAGES.slice(0, WORK_STAGES.indexOf('searching') + 1).reduce((s, k) => s + w.sec[k], 0) / total;
    // keep the stage changing (retries bump the signature) so this is about creep, not a stall
    const v = run([[0, ev('searching')], [2, ev('searching')], [30, ev('searching')]]).map((x) => x.fraction!);
    expect(v[1]).toBeGreaterThan(v[0]!);
    expect(v[2]).toBeLessThan(upTo);
  });

  it('waiting its turn behind other imports does not creep and is not a stall while the queue moves', () => {
    const views = run([
      [0, ev('fetching', { queue: { ahead: 3, total: 4 } })],
      [30, ev('fetching', { queue: { ahead: 2, total: 4 } })],
      [60, ev('fetching', { queue: { ahead: 1, total: 4 } })],
    ]);
    expect(views[0]!.fraction).toBe(views[2]!.fraction);
    expect(views.every((v) => !v.stalled)).toBe(true);
  });
});

describe('stall detector', () => {
  it('quiet for longer than max(floor, 4 x the stage) = stalled (no-signal); the bar stops creeping', () => {
    const w = seedWeights('episode');
    const limit = Math.max(STALL_FLOOR_SEC.searching, 4 * w.sec.searching);
    const views = run([[0, ev('searching')], [limit - 1, ev('searching')], [limit + 2, ev('searching')], [limit + 40, ev('searching')]]);
    expect(views[1]!.stalled).toBe(false);
    expect(views[2]).toMatchObject({ stalled: true, stallReason: 'no-signal' });
    expect(views[3]!.fraction).toBe(views[2]!.fraction);
    expect(views[3]!.etaSec).toBeUndefined();
  });

  it('any visible change resets the quiet clock (a download tick, a queue move, a retry)', () => {
    const w = seedWeights('episode');
    const limit = Math.max(STALL_FLOOR_SEC.fetching, 4 * w.sec.fetching);
    const views = run([
      [0, ev('fetching', { sub: { kind: 'bytes', done: 1, total: 100 } })],
      [limit - 5, ev('fetching', { sub: { kind: 'bytes', done: 2, total: 100 } })],
      [limit + 5, ev('fetching', { sub: { kind: 'bytes', done: 2, total: 100 } })],
    ]);
    expect(views.map((v) => v.stalled)).toEqual([false, false, false]);
  });

  it('the server flag stalls at once (no releases, indexers or client down), reason "server"', () => {
    const [v] = run([[0, ev('searching', { stalled: true })]]);
    expect(v).toMatchObject({ stalled: true, stallReason: 'server' });
  });

  it('a re-opened screen: the server\'s idleMs says the quiet time already spent', () => {
    const [v] = run([[0, ev('searching', { idleMs: 300_000 })]]);
    expect(v).toMatchObject({ stalled: true, stallReason: 'no-signal' });
  });
});

describe('unknown mode', () => {
  it('no event yet, or a stage nobody can place: no fraction, mode unknown', () => {
    const [a, b] = run([[0, undefined], [1, { step: 'searching', message: '', stage: undefined, stageId: undefined } as ProgressEvent]]);
    expect(a).toMatchObject({ mode: 'unknown', fraction: undefined });
    expect(b!.mode).toBe('staged'); // step 'searching' alone is placeable: an old server still gets a staged bar
    const [c] = run([[0, { step: 'failed', message: '' }]]);
    expect(c!.mode).toBe('failed');
  });

  it('an unknown reading after a known one holds the last fraction', () => {
    const views = run([[0, ev('library')], [5, undefined]]);
    expect(views[1]).toMatchObject({ mode: 'unknown', fraction: views[0]!.fraction });
  });
});

describe('time left is only given when it is earned', () => {
  it('seed weights: no ETA at all', () => {
    const [v] = run([[0, ev('searching')]]);
    expect(v).toMatchObject({ etaSec: undefined, etaBasis: 'none' });
  });

  it('measured download speed: bytes left / speed + the stages after it', () => {
    const w = seedWeights('episode');
    const after = w.sec.importing + w.sec.library + w.sec.verifying;
    const [v] = run([[0, ev('fetching', { sub: { kind: 'bytes', done: 400, total: 1000 } })]], 'episode', w, { 0: 100 });
    expect(v).toMatchObject({ etaBasis: 'speed', etaSec: Math.ceil(6 + after) });
  });

  it('history weights: the stage\'s remaining typical time plus the later stages', () => {
    const w: StageWeights = { ...seedWeights('episode'), from: 'history', samples: 5 };
    const [v] = run([[0, ev('searching')]], 'episode', w);
    const later = WORK_STAGES.slice(WORK_STAGES.indexOf('searching') + 1).reduce((s, k) => s + w.sec[k], 0);
    expect(v).toMatchObject({ etaBasis: 'history', etaSec: Math.ceil(w.sec.searching + later) });
  });
});

describe('slow', () => {
  it('past twice the stage\'s typical time (and at least 15 s) while still changing: slow, not stalled', () => {
    const views = run([[0, ev('fetching', { sub: { kind: 'bytes', done: 1, total: 100 } })], [14, ev('fetching', { sub: { kind: 'bytes', done: 2, total: 100 } })], [20, ev('fetching', { sub: { kind: 'bytes', done: 3, total: 100 } })]]);
    expect(views[2]).toMatchObject({ slow: true, stalled: false });
  });
});

describe('weightsFromTimings', () => {
  const rec = (o: Partial<TimingLike> & { s: number; c: number; g: number; r: number; d: number }): TimingLike => ({
    kind: 'episode', episodeId: 'tmdbep-1-1-1', outcome: 'ready', totalMs: o.d * 1000, flags: o.flags,
    stages: { request: 0, search: o.s * 1000, sourceChosen: o.c * 1000, grab: o.g * 1000, import: o.r * 1000, refresh: o.r * 1000, ready: o.d * 1000 },
  });
  it('fewer than 3 finished records: the seed, flagged as such', () => {
    expect(weightsFromTimings([rec({ s: 2, c: 10, g: 11, r: 20, d: 40 })], 'episode')).toMatchObject({ from: 'seed', samples: 0 });
  });
  it('3+ records: per-stage medians; the refresh -> ready tail is split by the seed\'s shares; outliers and replaced runs are left out', () => {
    const rows = [rec({ s: 2, c: 10, g: 11, r: 20, d: 44 }), rec({ s: 3, c: 12, g: 13, r: 22, d: 46 }), rec({ s: 4, c: 14, g: 15, r: 24, d: 48 }), rec({ s: 2, c: 10, g: 99, r: 150, d: 400, flags: ['replacing'] }), { ...rec({ s: 1, c: 2, g: 3, r: 4, d: 9 }), outcome: 'failed' }, { ...rec({ s: 1, c: 2, g: 3, r: 4, d: 9 }), kind: 'movie' as const }];
    const w = weightsFromTimings(rows, 'episode');
    expect(w).toMatchObject({ from: 'history', samples: 3 });
    expect(w.sec.adding).toBe(3); // median of 2,3,4
    expect(w.sec.searching).toBe(9); // c - s: 8, 9, 10
    expect(w.sec.chosen).toBe(1);
    expect(w.sec.fetching).toBe(9); // r - g: 9, 9, 9
    const tail = w.sec.importing + w.sec.library + w.sec.verifying;
    expect(tail).toBeCloseTo(24, 6); // d - r: 24, 24, 24
    expect(w.totalP50Sec).toBe(46);
  });
  it('a season / show uses the records without an episode id, a film the movie ones', () => {
    const show = { ...rec({ s: 2, c: 10, g: 11, r: 20, d: 40 }), episodeId: undefined };
    expect(weightsFromTimings([show, show, show], 'season').from).toBe('history');
    expect(weightsFromTimings([show, show, show], 'episode').from).toBe('seed');
    const film = { ...rec({ s: 2, c: 10, g: 11, r: 20, d: 40 }), kind: 'movie' as const, episodeId: undefined };
    expect(weightsFromTimings([film, film, film], 'movie').from).toBe('history');
  });
});

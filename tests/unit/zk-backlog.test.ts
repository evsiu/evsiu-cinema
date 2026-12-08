// The 6 Nov backlog (docs/notes/backlog-zk-2026-11-06.md): verifying stage, transient arr failures, long-poll signature, channel down flag,
// weights derivation, first-episode id, flags.
import { describe, expect, it } from 'vitest';
import type { StatusResponse } from '../../shared/api';
import { ChannelHealth, DEFAULT_CHANNEL_HEALTH, markDeadChannels } from '../../shared/channel-health';
import { STAGE_CAPTION, VERIFYING_MESSAGE, nextProgress, seedWeights, type ProgressEvent } from '../../shared/prepare-progress';
import { STAGE_ID, statusSig } from '../../shared/prepare-stage';
import { deriveReport, formatReport, recordsOf } from '../../shared/prepare-weights-report';
import type { LiveChannel, PrepareEvent } from '../../shared/types';
import { AltMountQueue, ALT_STALE_MS } from '../../server/src/pipeline/altmount-queue';
import { ArrDegraded } from '../../server/src/arr/arr-degraded';
import { ArrReadError, ArrStatus } from '../../server/src/arr/arrstatus';
import { ArrTruth } from '../../server/src/arr/arrtruth';
import { firstEpisodeIdFor } from '../../server/src/pipeline/episodeget';
import { flagOn } from '../../server/src/flags';
import { PrepareTracker } from '../../server/src/pipeline/prepare-track';
import { ReadyGate, verifyingStatus } from '../../server/src/pipeline/ready-gate';
import type { ReadyVerdict } from '../../server/src/pipeline/ready-probe';

const ready = (): StatusResponse => ({ titleId: 'tmdb-movie-1', availability: { state: 'ready' }, event: { step: 'ready', progress: 1, message: 'Ready' }, jellyfinId: 'jf1' });
const T0 = 1_000_000;
const json = (body: unknown, status = 200): Response => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

describe('1 · verifying: its own honest stage', () => {
  it('the status while the probe runs is not Ready, not 100 %, has no jellyfinId, and says "Checking it plays"', () => {
    const v = verifyingStatus(ready());
    expect(v.event).toMatchObject({ step: 'library', stage: 'verifying', stageId: 'verifying', message: 'Checking it plays', stalled: false });
    expect(v.event.progress).toBeLessThan(1);
    expect(v.availability.state).toBe('preparing');
    expect(v.jellyfinId).toBeUndefined();
    expect(VERIFYING_MESSAGE).toBe(STAGE_CAPTION.verifying);
    expect(STAGE_ID.verifying).toBe('verifying');
  });

  it('the model puts it at stage 8 of 8, below 100 %, until the server says ready', () => {
    const ev: ProgressEvent = { step: 'library', message: VERIFYING_MESSAGE, stage: 'verifying', stageId: 'verifying' };
    let st;
    let view;
    for (const sec of [0, 3, 6, 40, 200]) ({ state: st, view } = nextProgress(st, { kind: 'movie', now: T0 + sec * 1000, event: ev }));
    expect(view!.stageId).toBe('verifying');
    expect(view!.stageIndex).toBe(8);
    expect(view!.fraction!).toBeLessThan(1);
    expect(view!.mode).not.toBe('done');
    const done = nextProgress(st, { kind: 'movie', now: T0 + 201_000, event: { step: 'ready', message: 'Ready' } });
    expect(done.view).toMatchObject({ mode: 'done', fraction: 1 });
  });

  it('the tracker keeps the verifying stage id (not clamped to the library step) and the step never reaches ready on its own', () => {
    const tr = new PrepareTracker(undefined, () => T0);
    tr.start('k|now|');
    const out = tr.observe('k|now|', 'movie', verifyingStatus(ready()).event);
    expect(out).toMatchObject({ step: 'library', stageId: 'verifying' });
    expect(tr.pendingReady('k|now|')).toBe(true); // not done: the probe is still pending
  });

  it('ReadyGate: the verdict within the wait is returned; a slow probe answers "verifying" first, then the verdict, with ONE check in flight', async () => {
    let release!: (v: ReadyVerdict) => void;
    let checks = 0;
    const gate = new ReadyGate({ check: () => { checks++; return new Promise<ReadyVerdict>((r) => (release = r)); } }, 20);
    const q = { kind: 'movie' as const, tmdbId: 1, lane: 'now' as const };
    expect(await gate.verdict('k', q)).toBeUndefined(); // 20 ms passed, still probing
    expect(await gate.verdict('k', q)).toBeUndefined();
    expect(checks).toBe(1);
    expect(gate.inFlight()).toBe(1);
    release({ verdict: 'ok', ms: 50 });
    await new Promise((r) => setTimeout(r, 5));
    expect(gate.inFlight()).toBe(0);
    // a fast probe answers inside the same request
    const fast = new ReadyGate({ check: async () => ({ verdict: 'bad', reason: 'short read' }) }, 200);
    expect(await fast.verdict('k', q)).toMatchObject({ verdict: 'bad' });
    // a probe that throws fails open
    const boom = new ReadyGate({ check: async () => { throw new Error('mount gone'); } }, 200);
    expect(await boom.verdict('k', q)).toMatchObject({ verdict: 'skip' });
  });
});

describe('2 · transient arr failures hold the last good state', () => {
  const good = (): StatusResponse['event'] => ({ step: 'found', progress: 0.55, message: 'Loading · 40%', stage: 'downloading', stageId: 'fetching', sub: { kind: 'bytes', done: 400, total: 1000 } });
  const seerrSays = (): StatusResponse => ({ titleId: 't', availability: { state: 'preparing' }, event: { step: 'searching', progress: 0.18, message: 'Searching' } });

  it('a failed read returns the last good event (stage, progress and sub kept), marked degraded + stale, never failed or reset', () => {
    let t = T0;
    const d = new ArrDegraded(undefined, () => t);
    d.ok('k', good());
    d.fail('k', 'Radarr', 'Radarr answered 503');
    const r = d.hold('k', seerrSays());
    expect(r.event).toMatchObject({ step: 'found', progress: 0.55, stage: 'downloading', stageId: 'fetching', sub: { done: 400 }, stale: true, degraded: { source: 'arr', reason: 'Radarr answered 503' } });
    expect(r.event.degraded!.failsInSec).toBe(120);
    t += 30_000;
    expect(d.hold('k', seerrSays()).event.degraded!.failsInSec).toBe(90);
  });

  it('with no good state yet, the caller\'s own event is flagged degraded (nothing invented)', () => {
    const d = new ArrDegraded(undefined, () => T0);
    d.fail('k', 'Sonarr', 'Sonarr timed out');
    expect(d.hold('k', seerrSays()).event).toMatchObject({ step: 'searching', progress: 0.18, stale: true, degraded: { reason: 'Sonarr timed out' } });
  });

  it('retries with backoff 1, 2, 4, 8, 15, 15 s: polls in between do not touch the arr', () => {
    let t = T0;
    const d = new ArrDegraded(undefined, () => t);
    const due: number[] = [];
    let at = 0;
    for (let i = 0; i < 6; i++) {
      d.fail('k', 'Radarr', 'x');
      const failedAt = t;
      t += 500;
      expect(d.due('k')).toBe(false);
      while (!d.due('k')) t += 250;
      due.push(t - failedAt);
      at = t;
    }
    expect(due).toEqual([1000, 2000, 4000, 8000, 15000, 15000]);
    expect(at).toBeGreaterThan(T0);
    expect(d.counters.skippedReads).toBeGreaterThan(0);
  });

  it('only after the bounded window it fails, with a clear reason; the next good read clears it', () => {
    let t = T0;
    const d = new ArrDegraded({ failAfterMs: 60_000, backoffMs: [1000] }, () => t);
    d.ok('k', good());
    d.fail('k', 'Sonarr', 'Sonarr answered 503');
    t += 59_000;
    expect(d.hold('k', seerrSays()).event.step).toBe('found');
    t += 2000;
    d.fail('k', 'Sonarr', 'Sonarr answered 503');
    const failed = d.hold('k', seerrSays());
    expect(failed.event.step).toBe('failed');
    expect(failed.event.message).toMatch(/Sonarr hasn’t answered for 61 seconds \(Sonarr answered 503\)/);
    expect(failed.event.progress).toBe(0.55);
    expect(failed.availability.state).toBe('unavailable');
    d.ok('k', good());
    expect(d.degraded('k')).toBeUndefined();
    expect(d.hold('k', seerrSays()).event.step).toBe('searching'); // not in a failure run: the caller's event passes untouched
    expect(d.counters).toMatchObject({ failed: 1, recovered: 1 });
  });

  describe('fault injection on the real readers', () => {
    const cfg = { radarr: { url: 'http://radarr', apiKey: 'k' } };
    const movie = { id: 31, tmdbId: 7, hasFile: false };
    const serve = (mode: { v: 'ok' | '503' | 'timeout' | 'drop' | 'queue503' }) => (async (input: Parameters<typeof fetch>[0]) => {
      const u = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
      if (mode.v === 'drop') throw new TypeError('fetch failed');
      if (mode.v === 'timeout') throw Object.assign(new Error('The operation was aborted due to timeout'), { name: 'TimeoutError' });
      if (mode.v === '503') return json({ error: 'unavailable' }, 503);
      if (u.pathname.endsWith('/health')) return json([]);
      if (u.pathname.endsWith('/command')) return json([]);
      if (u.pathname.endsWith('/movie')) return json([movie]);
      if (u.pathname.endsWith('/queue')) return mode.v === 'queue503' ? json({}, 502) : json({ records: [{ status: 'downloading', size: 100, sizeleft: 40 }] });
      if (u.pathname.includes('/history/')) return json([]);
      return json({}, 404);
    }) as typeof fetch;

    it.each(['503', 'timeout', 'drop', 'queue503'] as const)('%s on a core read makes snapshot() throw ArrReadError (unknown), never an empty queue', async (v) => {
      const mode = { v: 'ok' as 'ok' | '503' | 'timeout' | 'drop' | 'queue503' };
      let t = T0;
      const arr = new ArrStatus(cfg, serve(mode), () => t);
      expect((await arr.snapshot('movie', 7))!.queue).toHaveLength(1);
      t += 20_000;
      mode.v = v;
      await expect(arr.snapshot('movie', 7)).rejects.toBeInstanceOf(ArrReadError);
      expect(arr.counters.coreErrors).toBe(1);
      mode.v = 'ok';
      expect((await arr.snapshot('movie', 7))!.queue).toHaveLength(1); // recovers on the next good read
    });

    it('a failed health read keeps the previous health (indexers down stays down) for a few minutes', async () => {
      let t = T0;
      let healthOk = true;
      const f = (async (input: Parameters<typeof fetch>[0]) => {
        const u = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
        if (u.pathname.endsWith('/health')) return healthOk ? json([{ source: 'IndexerStatusCheck', type: 'error', message: 'All indexers are unavailable' }]) : json({}, 500);
        return serve({ v: 'ok' })(input);
      }) as typeof fetch;
      const arr = new ArrStatus(cfg, f, () => t);
      expect((await arr.snapshot('movie', 7))!.health).toHaveLength(1);
      t += 40_000;
      healthOk = false;
      expect((await arr.snapshot('movie', 7))!.health).toHaveLength(1);
      expect(arr.counters.softErrors).toBe(1);
    });

    it('ArrReadError reasons are plain language', () => {
      expect(new ArrReadError('Sonarr', new Error('/queue → HTTP 503')).reason).toBe('Sonarr answered 503');
      expect(new ArrReadError('Radarr', new Error('The operation was aborted due to timeout')).reason).toBe('Radarr timed out');
      expect(new ArrReadError('Radarr', new TypeError('fetch failed')).reason).toBe('Radarr is not reachable');
    });
  });

  it('AltMount queue: the last good queue is served through a blip (position kept), asked again with a backoff, and dropped after the stale window', async () => {
    let t = T0;
    let down = false;
    let calls = 0;
    const q = new AltMountQueue({ url: 'http://alt', apiKey: 'k', timeoutMs: 1000 }, (async () => {
      calls++;
      if (down) return json({}, 503);
      return json({ queue: { slots: [{ nzo_id: 'a', status: 'Downloading', percentage: '10', mb: '100', mbleft: '90', index: 0 }, { nzo_id: 'b', status: 'Queued', index: 1 }] } });
    }) as typeof fetch, () => t);
    expect((await q.position('b'))!.ahead).toBe(1);
    expect(q.degraded()).toBeUndefined();
    t += 2000;
    down = true;
    expect((await q.position('b'))!.ahead).toBe(1); // stale but kept
    expect(q.degraded()).toMatchObject({ reason: 'answered 503' });
    const c = calls;
    t += 500;
    await q.position('b');
    expect(calls).toBe(c); // backing off: no new request
    t += ALT_STALE_MS + 5000;
    expect(await q.position('b')).toBeUndefined(); // past the stale window: nothing known
    down = false;
    t += 20_000;
    expect((await q.position('b'))!.ahead).toBe(1);
    expect(q.degraded()).toBeUndefined();
  });

  it('ArrTruth: a failed rebuild keeps every previous verdict (no "back to Get") and retries sooner than the full TTL', async () => {
    let t = T0;
    let fail = false;
    let rebuildsAt: number[] = [];
    const f = (async (input: Parameters<typeof fetch>[0]) => {
      const u = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
      if (fail) { rebuildsAt.push(t - T0); return json({}, 503); }
      if (u.pathname.endsWith('/movie')) return json([{ id: 1, tmdbId: 7, monitored: true, hasFile: false }]);
      return json({ records: [] });
    }) as typeof fetch;
    const truth = new ArrTruth({ radarr: { url: 'http://r', apiKey: 'k' } }, f, 30_000, () => t);
    expect((await truth.index())!.movies!.get(7)).toBe('active');
    fail = true;
    t += 31_000;
    expect((await truth.index())!.movies!.get(7)).toBe('active'); // kept
    expect(truth.degraded()).toMatchObject({ failedReads: 1 });
    rebuildsAt = [];
    t += 2500; // the retry is due after ~2 s, not 30 s
    await truth.index();
    expect(rebuildsAt.length).toBeGreaterThan(0);
    t += 1000;
    const n = rebuildsAt.length;
    await truth.index(); // second failure: backoff 4 s, nothing yet
    expect(rebuildsAt.length).toBe(n);
    fail = false;
    t += 5000;
    expect((await truth.index())!.movies!.get(7)).toBe('active');
    expect(truth.degraded()).toBeUndefined();
  });
});

describe('3 · the long-poll signature covers sub (bytes) and queue', () => {
  const base: PrepareEvent = { step: 'found', progress: 0.5, message: 'Loading', stageId: 'fetching' };
  it('a bytes change (whole percent of the total) or a queue change gives a different signature; the old three fields alone do not', () => {
    const a = statusSig({ ...base, sub: { kind: 'bytes', done: 400, total: 1000 }, queue: { ahead: 2, total: 5 } });
    expect(statusSig({ ...base, sub: { kind: 'bytes', done: 400, total: 1000 }, queue: { ahead: 2, total: 5 } })).toBe(a);
    expect(statusSig({ ...base, sub: { kind: 'bytes', done: 420, total: 1000 }, queue: { ahead: 2, total: 5 } })).not.toBe(a);
    expect(statusSig({ ...base, sub: { kind: 'bytes', done: 400, total: 1000 }, queue: { ahead: 1, total: 5 } })).not.toBe(a);
    expect(statusSig({ ...base, sub: { kind: 'bytes', done: 400, total: 1000 }, queue: { ahead: 2, total: 4 } })).not.toBe(a);
    // sub-percent movement does not turn every held poll into an immediate answer
    expect(statusSig({ ...base, sub: { kind: 'bytes', done: 403, total: 1000 }, queue: { ahead: 2, total: 5 } })).toBe(a);
    // the old fields are still part of it, and so are the stage, retries and the degraded flag
    expect(statusSig({ ...base, progress: 0.6, sub: { kind: 'bytes', done: 400, total: 1000 }, queue: { ahead: 2, total: 5 } })).not.toBe(a);
    expect(statusSig({ ...base, message: 'x', sub: { kind: 'bytes', done: 400, total: 1000 }, queue: { ahead: 2, total: 5 } })).not.toBe(a);
    expect(statusSig({ ...base, stageId: 'importing', sub: { kind: 'bytes', done: 400, total: 1000 }, queue: { ahead: 2, total: 5 } })).not.toBe(a);
    expect(statusSig({ ...base, retries: 1, sub: { kind: 'bytes', done: 400, total: 1000 }, queue: { ahead: 2, total: 5 } })).not.toBe(a);
    expect(statusSig({ ...base, degraded: { source: 'arr', since: 1, reason: 'x' }, sub: { kind: 'bytes', done: 400, total: 1000 }, queue: { ahead: 2, total: 5 } })).not.toBe(a);
    // an event without them (old server, searching) is stable and total 0 does not divide by zero
    expect(statusSig(base)).toBe(statusSig({ ...base, sub: { kind: 'bytes', done: 0, total: 0 } }));
  });
});

describe('4 · a channel whose retry failed is DOWN for a short while', () => {
  it('down() flags it at once (no two-strike rule), lapses by itself after downMs, never doubles, and ok() clears it', () => {
    let t = 0;
    const h = new ChannelHealth(DEFAULT_CHANNEL_HEALTH, () => t);
    expect(h.isDown('DreamWorks Latin')).toBe(false);
    expect(h.down('DreamWorks Latin', 'segment-404')).toBe(true);
    expect(h.isDown(' dreamworks latin ')).toBe(true);
    expect(h.isDead('DreamWorks Latin')).toBe(true);
    expect(h.why('DreamWorks Latin')).toBe('segment-404');
    expect(h.down('DreamWorks Latin', 'segment-404')).toBe(false); // already down: no new version
    t += DEFAULT_CHANNEL_HEALTH.downMs - 1;
    expect(h.isDown('DreamWorks Latin')).toBe(true);
    t += 2;
    expect(h.isDown('DreamWorks Latin')).toBe(false);
    expect(h.isDead('DreamWorks Latin')).toBe(false);
    // again: the same short time, not doubled
    h.down('DreamWorks Latin', 'play-500');
    t += DEFAULT_CHANNEL_HEALTH.downMs + 1;
    expect(h.isDead('DreamWorks Latin')).toBe(false);
    h.down('X', 'play-500');
    const v = h.version;
    h.ok('X');
    expect(h.isDead('X')).toBe(false);
    expect(h.version).toBe(v + 1);
  });
  it('the guide marks a down channel dead (greyed, "Unavailable right now") until the flag lapses', () => {
    let t = 0;
    const h = new ChannelHealth(DEFAULT_CHANNEL_HEALTH, () => t);
    const list = [{ id: 'a', name: 'DreamWorks Latin' }, { id: 'b', name: 'Other' }] as unknown as LiveChannel[];
    h.down('DreamWorks Latin', 'segment-404');
    expect(markDeadChannels(list, h).map((c) => !!c.dead)).toEqual([true, false]);
    t += DEFAULT_CHANNEL_HEALTH.downMs + 1;
    expect(markDeadChannels(list, h)).toBe(list);
  });
});

describe('5 · deriving the seed weights from the NAS timings', () => {
  const rec = (s: number, c: number, g: number, r: number, d: number, kind: 'episode' | 'movie' = 'episode') => ({
    kind, episodeId: kind === 'episode' ? 'tmdbep-1-1-1' : undefined, outcome: 'ready', totalMs: d * 1000,
    stages: { request: 0, search: s * 1000, sourceChosen: c * 1000, grab: g * 1000, import: r * 1000, refresh: r * 1000, ready: d * 1000 },
  });
  it('too few records: keep the seed, print no numbers to paste', () => {
    const rep = deriveReport({ records: [rec(2, 10, 11, 20, 40)] });
    const text = formatReport(rep);
    expect(text).toContain('episode: KEEP THE SEED (1 finished record usable, 3 needed)');
    expect(text).toContain('Nothing to paste');
    expect(text).not.toMatch(/\bepisode: \{/);
    expect(rep.find((k) => k.kind === 'episode')!.replaces).toBe(false);
  });
  it('enough records: medians per stage, what changed against the seed, and a paste-ready SEED line (movie / episode only)', () => {
    const rows = [rec(2, 10, 11, 20, 44), rec(3, 12, 13, 22, 46), rec(4, 14, 15, 24, 48)];
    const rep = deriveReport(rows);
    const ep = rep.find((k) => k.kind === 'episode')!;
    expect(ep).toMatchObject({ replaces: true, usable: 3 });
    expect(ep.weights.sec.adding).toBe(3);
    expect(ep.changes.adding).toEqual([seedWeights('episode').sec.adding, 3]); // differs from the seed: listed as a change
    expect(ep.changes.request).toBeUndefined(); // request keeps its seed: never a change
    expect(ep.changes.searching).toEqual([seedWeights('episode').sec.searching, 9]);
    const text = formatReport(rep);
    expect(text).toMatch(/episode: 3 finished preparations, total p50 46 s, p90 48 s/);
    expect(text).toMatch(/\n {2}episode: \{ request: 1, adding: 3, searching: 9, chosen: 1, fetching: 9, /);
    expect(text).not.toMatch(/\n {2}season: \{/);
    expect(text).toContain('movie: KEEP THE SEED (0 finished records usable, 3 needed)');
  });
  it('accepts the endpoint body or a bare array and rejects anything else', () => {
    expect(recordsOf([rec(1, 2, 3, 4, 5)])).toHaveLength(1);
    expect(recordsOf({ summary: {}, records: [rec(1, 2, 3, 4, 5)] })).toHaveLength(1);
    expect(() => recordsOf({ nope: 1 })).toThrow(/prepare-timings/);
  });
});

describe('6 / 7 · switches default OFF', () => {
  it('flagOn is false unless set to on / 1 / true / yes', () => {
    expect(flagOn('SEERR_WITHDRAW_ON_CANCEL', {})).toBe(false);
    expect(flagOn('SEERR_WITHDRAW_ON_CANCEL', { SEERR_WITHDRAW_ON_CANCEL: 'off' })).toBe(false);
    expect(flagOn('SEERR_WITHDRAW_ON_CANCEL', { SEERR_WITHDRAW_ON_CANCEL: '' })).toBe(false);
    for (const v of ['on', 'ON', '1', 'true', 'yes']) expect(flagOn('SEERR_WITHDRAW_ON_CANCEL', { SEERR_WITHDRAW_ON_CANCEL: v })).toBe(true);
  });
  it('the first episode of a request: episode 1 of the lowest asked season (season 1 for the whole show; never the specials)', () => {
    expect(firstEpisodeIdFor(55)).toBe('tmdbep-55-1-1');
    expect(firstEpisodeIdFor(55, 'all')).toBe('tmdbep-55-1-1');
    expect(firstEpisodeIdFor(55, [])).toBe('tmdbep-55-1-1');
    expect(firstEpisodeIdFor(55, [3, 2, 5])).toBe('tmdbep-55-2-1');
    expect(firstEpisodeIdFor(55, [0, 4])).toBe('tmdbep-55-4-1');
    expect(firstEpisodeIdFor(55, [0])).toBe('tmdbep-55-1-1');
  });
});

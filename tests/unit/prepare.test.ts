// Round 8 (8C) · honest "Preparing": Radarr/Sonarr stages (shared/prepare-stage.ts) and the time budget
// (shared/prepare-budget.ts)
import { describe, expect, it } from 'vitest';
import { lastChange, pollBackoffMs, prepareVerdict, transientPollError, type Stamped } from '../../shared/prepare-budget';
import { activeIndexers, arrTimeLeft, reportsDownloaded, stageFromArr, withStage, type ArrSnapshot } from '../../shared/prepare-stage';
import type { PrepareEvent } from '../../shared/types';

const NOW = Date.parse('2026-10-17T20:00:00Z');
const snap = (o: Partial<ArrSnapshot> = {}): ArrSnapshot => ({ app: 'radarr', known: true, queue: [], history: [], health: [], now: NOW, ...o });
const iso = (msAgo: number) => new Date(NOW - msAgo).toISOString();
const searching: PrepareEvent = { step: 'searching', progress: 0.18, message: 'Searching indexers' };

describe('Radarr / Sonarr → stage', () => {
  it('unknown to the arr (Seerr has not sent it yet) → nothing to add', () => {
    expect(stageFromArr(snap({ known: false }))).toBeNull();
  });

  it('downloading with percentage and a .NET TimeSpan ETA', () => {
    const st = stageFromArr(snap({ queue: [{ status: 'downloading', trackedDownloadState: 'downloading', size: 1000, sizeleft: 250, timeleft: '00:02:30', protocol: 'torrent' }] }))!;
    expect(st).toMatchObject({ stage: 'downloading', etaSec: 150, stalled: false });
    expect(st.message).toContain('75%');
    expect(arrTimeLeft('1.02:03:04')).toBe(86400 + 7384);
  });

  it('import states, import blocked, failed release, client down, delay, paused', () => {
    expect(stageFromArr(snap({ queue: [{ status: 'completed', trackedDownloadState: 'importPending' }] }))!.stage).toBe('importing');
    const blocked = stageFromArr(snap({ queue: [{ status: 'completed', trackedDownloadState: 'importBlocked', statusMessages: [{ title: 'x', messages: ['Not an upgrade for existing movie file'] }] }] }))!;
    expect(blocked).toMatchObject({ stage: 'import-blocked', stalled: true });
    expect(blocked.message).toContain('Not an upgrade');
    expect(stageFromArr(snap({ queue: [{ status: 'failed', trackedDownloadState: 'failedPending', errorMessage: 'CRC error' }] }))).toMatchObject({ stage: 'failed-download', stalled: false });
    expect(stageFromArr(snap({ queue: [{ status: 'downloadClientUnavailable' }] }))).toMatchObject({ stage: 'downloader-down', stalled: true });
    expect(stageFromArr(snap({ queue: [{ status: 'delay' }] }))).toMatchObject({ stage: 'delayed', stalled: false });
    expect(stageFromArr(snap({ queue: [{ status: 'paused' }] }))).toMatchObject({ stage: 'queued', stalled: true });
  });

  it('the most advanced queue item speaks (an import beats a failed one)', () => {
    expect(stageFromArr(snap({ queue: [{ status: 'failed', trackedDownloadState: 'failed' }, { status: 'completed', trackedDownloadState: 'importing' }] }))!.stage).toBe('importing');
  });

  it('grabbed but not in the queue yet', () => {
    expect(stageFromArr(snap({ history: [{ eventType: 'grabbed', date: iso(20_000) }], search: { name: 'MoviesSearch', status: 'completed', queued: iso(60_000), message: 'Completed search for 1 movies. 1 reports downloaded.' } }))!.stage).toBe('grabbed');
  });

  it('search completed with 0 reports → no releases (stalled)', () => {
    const st = stageFromArr(snap({ search: { name: 'MoviesSearch', status: 'completed', queued: iso(90_000), started: iso(89_000), ended: iso(80_000), message: 'Completed search for 1 movies. 0 reports downloaded.' } }))!;
    expect(st).toMatchObject({ stage: 'no-releases', stalled: true });
    expect(reportsDownloaded('Episode search completed. 0 reports downloaded.')).toBe(0);
  });

  it('search found copies but every one failed on Usenet → says they were taken down, not "nothing found"', () => {
    const done = { name: 'EpisodeSearch', status: 'completed', queued: iso(90_000), started: iso(89_000), ended: iso(80_000), message: 'Episode search completed. 0 reports downloaded.' };
    const failed = snap({ app: 'sonarr', search: done, history: [{ eventType: 'downloadFailed', date: iso(3_600_000) }, { eventType: 'downloadFailed', date: iso(3_660_000) }] });
    const st = stageFromArr(failed)!;
    expect(st).toMatchObject({ stage: 'no-releases', stalled: true });
    expect(st.message).toMatch(/taken down from Usenet \(2 tried\)/);
    // a failure from days ago does not count
    expect(stageFromArr(snap({ app: 'sonarr', search: done, history: [{ eventType: 'downloadFailed', date: iso(3 * 86_400_000) }] }))!.message).toMatch(/^No release found/);
  });

  it('search running → "Searching N indexers"; 0 active indexers → indexers down', () => {
    expect(stageFromArr(snap({ search: { status: 'started', message: 'Searching indexers for [Ashfall]. 3 active indexers' } }))!.message).toBe('Searching 3 indexers');
    expect(stageFromArr(snap({ search: { status: 'started', message: 'Searching indexers for [Ashfall]. 0 active indexers' } }))).toMatchObject({ stage: 'indexers-down', stalled: true });
    expect(activeIndexers('x. 1 active indexer')).toBe(1);
  });

  it('a fresh search after failed copies says so, with the count', () => {
    const iso = (min: number) => new Date(NOW - min * 60_000).toISOString();
    const r = stageFromArr(snap({ search: { status: 'started', message: 'Searching indexers for [X]. 1 active indexers', queued: iso(0.2), started: iso(0.2) }, history: [{ eventType: 'downloadFailed', date: iso(6) }, { eventType: 'downloadFailed', date: iso(7) }] as never }))!;
    expect(r.stage).toBe('searching');
    expect(r.message).toMatch(/2 copies .* taken down .* searching for another/);
    const none = stageFromArr(snap({ search: { status: 'started', message: 'Searching indexers for [X]. 1 active indexers', queued: iso(0.2), started: iso(0.2) } }))!;
    expect(none.message).toBe('Searching 1 indexer');
  });
  it('health: all indexers failing (error) → indexers down; some failing (warning) → still searching', () => {
    expect(stageFromArr(snap({ health: [{ source: 'IndexerStatusCheck', type: 'error', message: 'All indexers are unavailable due to failures' }] }))).toMatchObject({ stage: 'indexers-down', stalled: true });
    expect(stageFromArr(snap({ health: [{ source: 'IndexerStatusCheck', type: 'warning', message: 'Indexers unavailable due to failures: NZBgeek' }] }))!.stage).toBe('searching');
    expect(stageFromArr(snap({ health: [{ source: 'DownloadClientCheck', type: 'error', message: 'Unable to communicate with NzbDav' }] }))).toMatchObject({ stage: 'downloader-down', stalled: true });
  });

  it('a download in the queue wins over indexer health', () => {
    expect(stageFromArr(snap({ queue: [{ status: 'downloading', size: 10, sizeleft: 5 }], health: [{ source: 'IndexerStatusCheck', type: 'error' }] }))!.stage).toBe('downloading');
  });

  it('withStage overlays the stage, maps NzbDav near-complete to mounted, and never steps backwards', () => {
    const e = withStage(searching, stageFromArr(snap({ queue: [{ status: 'downloading', size: 100, sizeleft: 1, protocol: 'usenet' }] })));
    expect(e).toMatchObject({ step: 'mounted', stage: 'downloading' });
    const noRel = withStage(searching, stageFromArr(snap({ search: { status: 'completed', message: '0 reports downloaded' } })));
    expect(noRel).toMatchObject({ step: 'searching', stage: 'no-releases', stalled: true });
    const found: PrepareEvent = { step: 'found', progress: 0.5, message: 'Release found · 40%' };
    expect(withStage(found, stageFromArr(snap()))).toBe(found);
    const ready: PrepareEvent = { step: 'ready', progress: 1, message: 'Ready' };
    expect(withStage(ready, stageFromArr(snap({ queue: [{ status: 'downloadClientUnavailable' }] })))).toBe(ready);
    // client down while Seerr shows the download: keeps the step, says why
    expect(withStage(found, stageFromArr(snap({ queue: [{ status: 'downloadClientUnavailable' }] })))).toMatchObject({ step: 'found', stage: 'downloader-down', stalled: true });
  });
});

describe('time budget', () => {
  const at = (e: PrepareEvent, min: number): Stamped => ({ e, at: NOW + min * 60_000 });

  it('ok while moving; slow after 3 min searching with no change; stuck as soon as the server says stalled', () => {
    const ev = [at(searching, 0), at(searching, 1), at(searching, 2)];
    expect(prepareVerdict(ev, NOW + 2.5 * 60_000).state).toBe('ok');
    const v = prepareVerdict(ev, NOW + 3.5 * 60_000);
    expect(v.state).toBe('slow');
    const stuck = prepareVerdict([at({ ...searching, stage: 'no-releases', stalled: true, message: 'No release found' }, 0)], NOW);
    expect(stuck).toEqual({ state: 'stuck', reason: 'No release found' });
  });

  it('progress resets the clock; downloads get 5 min', () => {
    const d = (p: number): PrepareEvent => ({ step: 'found', progress: p, message: '' });
    const ev = [at(d(0.3), 0), at(d(0.31), 4), at(d(0.31), 8)];
    expect(lastChange(ev)).toBe(NOW + 4 * 60_000);
    expect(prepareVerdict(ev, NOW + 8.5 * 60_000).state).toBe('ok');
    expect(prepareVerdict(ev, NOW + 9.5 * 60_000).state).toBe('slow');
  });

  it('ready / failed are never slow', () => {
    expect(prepareVerdict([at({ step: 'ready', progress: 1, message: 'Ready' }, 0)], NOW + 3600_000).state).toBe('ok');
  });

  it('poll errors: network/408/429/5xx are transient; 4xx answers are not; backoff 2 → 30 s', () => {
    expect([undefined, 0, 408, 429, 500, 502, 503].every(transientPollError)).toBe(true);
    expect([400, 401, 403, 404].some(transientPollError)).toBe(false);
    expect([1, 2, 3, 4, 5, 6].map((n) => pollBackoffMs(n, 503))).toEqual([2000, 4000, 8000, 16000, 30000, 30000]);
    // no status = the line broke: it may be back any second
    expect([1, 2, 3, 6].map((n) => pollBackoffMs(n))).toEqual([2000, 4000, 5000, 5000]);
  });
});

import { stageFromArr as stageFromArrR35 } from '../../shared/prepare-stage';
describe('r35: failed copies are reported from history', () => {
  it('says how many copies failed while the next one is not queued yet', () => {
    const now = Date.now();
    const iso = (ms: number) => new Date(ms).toISOString();
    const r = stageFromArrR35({ app: 'sonarr', known: true, queue: [], health: [], now, search: { name: 'EpisodeSearch', status: 'completed', queued: iso(now - 90_000) }, history: [{ eventType: 'downloadFailed', date: iso(now - 30_000) }, { eventType: 'downloadFailed', date: iso(now - 60_000) }] });
    expect(r?.stage).toBe('failed-download');
    expect(r?.message).toMatch(/2 copies came up incomplete/);
  });
});

describe('indexers-down when health lags', () => {
  it('a completed search with 0 active indexers is indexers-down, not no-releases', () => {
    const r = stageFromArr(snap({ search: { status: 'completed', message: 'Completed search for 1 movies. 0 active indexers, 0 reports downloaded.' } }));
    expect(r).toMatchObject({ stage: 'indexers-down', stalled: true });
    expect(r!.message).toMatch(/^Search is down/);
  });
  it('a completed search with active indexers and 0 reports is still no-releases', () => {
    expect(stageFromArr(snap({ search: { status: 'completed', message: 'Completed search for 1 movies. 3 active indexers, 0 reports downloaded.' } }))!.stage).toBe('no-releases');
  });
  it('the downloader-down wording names AltMount, not NzbDav', () => {
    const a = stageFromArr(snap({ health: [{ source: 'DownloadClientCheck', type: 'error', message: 'Unable to communicate' }] }))!;
    const b = stageFromArr(snap({ queue: [{ status: 'downloadClientUnavailable' }] }))!;
    for (const x of [a, b]) {
      expect(x.message).toMatch(/download service \(AltMount\)/);
      expect(x.message).not.toMatch(/NzbDav/);
    }
  });
});

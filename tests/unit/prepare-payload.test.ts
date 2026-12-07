// The honest-progress payload (docs/notes/pipeline-assessment-2026-11-05.md): the optional PrepareEvent fields the server adds.
// Backward compatibility is the contract: every field is additive, and the pre-existing ones keep their values.
import { describe, expect, it } from 'vitest';
import { detailFromArr, stageFromArr, withStage, type ArrSnapshot } from '../../shared/prepare-stage';
import type { PrepareEvent } from '../../shared/types';
import { AltMountQueue, normNzo } from '../../server/src/pipeline/altmount-queue';
import { PrepareTracker } from '../../server/src/pipeline/prepare-track';

const NOW = Date.parse('2026-11-05T20:00:00Z');
const iso = (msAgo: number) => new Date(NOW - msAgo).toISOString();
const snap = (o: Partial<ArrSnapshot> = {}): ArrSnapshot => ({ app: 'sonarr', known: true, queue: [], history: [], health: [], now: NOW, ...o });
const searching: PrepareEvent = { step: 'searching', progress: 0.18, message: 'Searching indexers' };

describe('stageFromArr detail', () => {
  it('downloading: stage id, byte sub-progress, source (indexer, size, protocol), no old field changes', () => {
    const st = stageFromArr(snap({ app: 'radarr', queue: [{ status: 'downloading', trackedDownloadState: 'downloading', size: 4_000_000_000, sizeleft: 1_000_000_000, timeleft: '00:01:00', indexer: 'NZBgeek', protocol: 'usenet', downloadId: 'SABnzbd_nzo_1' }] }))!;
    expect(st).toMatchObject({ stage: 'downloading', sizeBytes: 4_000_000_000, leftBytes: 1_000_000_000, etaSec: 60 });
    expect(st.detail).toEqual({ stageId: 'fetching', sub: { kind: 'bytes', done: 3_000_000_000, total: 4_000_000_000 }, source: { indexer: 'NZBgeek', sizeBytes: 4_000_000_000, protocol: 'usenet' } });
    const ev = withStage(searching, st);
    expect(ev).toMatchObject({ step: 'found', stage: 'downloading', stageId: 'fetching', sub: { done: 3_000_000_000 }, source: { indexer: 'NZBgeek' } });
  });

  it('retries: copies that failed since the search began; indexers: from the running search', () => {
    const st = stageFromArr(snap({ search: { status: 'started', queued: iso(40_000), started: iso(39_000), message: 'Searching indexers for [X]. 3 active indexers' }, history: [{ eventType: 'downloadFailed', date: iso(20_000), episodeId: 1 }, { eventType: 'downloadFailed', date: iso(10_000), episodeId: 1 }], episodeScoped: true }))!;
    expect(st.stage).toBe('failed-download'); // (a copy failed, the arr is on the next: the existing stage name)
    expect(st.detail).toMatchObject({ stageId: 'searching', retries: 2, indexers: 3 });
    // the same failures from before this search began: stage 'searching', the count still says how many copies were lost
    const later = stageFromArr(snap({ search: { status: 'started', queued: iso(5_000), started: iso(4_000), message: 'Searching indexers for [X]. 3 active indexers' }, history: [{ eventType: 'downloadFailed', date: iso(300_000), episodeId: 1 }], episodeScoped: true }))!;
    expect(later.stage).toBe('searching');
    expect(later.detail).toMatchObject({ stageId: 'searching', retries: 1, indexers: 3 });
  });

  it('grabbed, not queued yet: the source comes from the grab\'s history data (no URL, guid or key)', () => {
    const st = stageFromArr(snap({ search: { status: 'completed', queued: iso(30_000), started: iso(29_000), ended: iso(20_000) }, history: [{ eventType: 'grabbed', date: iso(10_000), data: { indexer: 'NZBgeek', releaseGroup: 'GRP', size: '1500000000', protocol: 'ReleaseProtocol.usenet', downloadUrl: 'http://x/?apikey=SECRET', guid: 'g' } }] }))!;
    expect(st.stage).toBe('grabbed');
    expect(st.detail).toMatchObject({ stageId: 'chosen', source: { indexer: 'NZBgeek', group: 'GRP', sizeBytes: 1_500_000_000, protocol: 'usenet' } });
    expect(JSON.stringify(st.detail)).not.toMatch(/SECRET|apikey|guid/);
  });

  it('a season / show: how many of its episodes are queued, imported or failed in this request', () => {
    const st = stageFromArr(snap({
      queue: [{ status: 'downloading', size: 100, sizeleft: 50, episodeId: 11 }, { status: 'queued', episodeId: 12 }],
      history: [{ eventType: 'downloadFolderImported', date: iso(5000), episodeId: 10 }, { eventType: 'downloadFailed', date: iso(6000), episodeId: 13 }],
    }))!;
    expect(st.detail?.items).toEqual({ queued: 2, imported: 1, failed: 1 });
    // an episode-scoped snapshot has no items
    expect(detailFromArr(snap({ episodeScoped: true, queue: [{ status: 'queued', episodeId: 12 }] }), { stage: 'queued', message: '', stalled: false })).not.toHaveProperty('items');
  });

  it('stage ids follow the stages (failed copies map to the search again)', () => {
    const id = (q: ArrSnapshot['queue']) => stageFromArr(snap({ queue: q }))!.detail!.stageId;
    expect(id([{ status: 'queued' }])).toBe('fetching');
    expect(id([{ status: 'completed', trackedDownloadState: 'importing' }])).toBe('importing');
    expect(id([{ status: 'failed', trackedDownloadState: 'failedPending' }])).toBe('searching');
    expect(id([{ status: 'downloadClientUnavailable' }])).toBe('fetching');
  });

  it('never throws on odd input: a damaged row costs the detail, not the stage', () => {
    const bad = snap({ queue: [{ status: 'downloading', size: 100, sizeleft: 50, indexer: undefined }], history: [{ eventType: 'grabbed', date: 'not a date', data: null }] });
    expect(stageFromArr(bad)).toMatchObject({ stage: 'downloading' });
  });
});

describe('PrepareTracker: stageId and idleMs', () => {
  const mk = () => {
    let t = 1_000_000;
    const tr = new PrepareTracker(undefined, () => t);
    return { tr, advance: (ms: number) => { t += ms; } };
  };
  const ev = (o: Partial<PrepareEvent>): PrepareEvent => ({ step: 'searching', progress: 0.18, message: 'm', ...o });

  it('adds the stage id (derived when the event carries none) and counts quiet time; any change resets it', () => {
    const { tr, advance } = mk();
    tr.start('k');
    const a = tr.observe('k', 'episode', ev({}));
    expect(a).toMatchObject({ stageId: 'searching', idleMs: 0 });
    advance(30_000);
    expect(tr.observe('k', 'episode', ev({})).idleMs).toBe(30_000);
    advance(5_000);
    // a download tick is a change
    const b = tr.observe('k', 'episode', ev({ step: 'found', stage: 'downloading', progress: 0.4, sub: { kind: 'bytes', done: 10, total: 100 } }));
    expect(b).toMatchObject({ stageId: 'fetching', idleMs: 0, step: 'found' });
    advance(8_000);
    expect(tr.observe('k', 'episode', ev({ step: 'found', stage: 'downloading', progress: 0.4, sub: { kind: 'bytes', done: 10, total: 100 } })).idleMs).toBe(8_000);
  });

  it('a retry reports the real stage again while `step` stays on the furthest one; the extra fields pass through', () => {
    const { tr } = mk();
    tr.start('k');
    tr.observe('k', 'episode', ev({ step: 'found', stage: 'downloading', progress: 0.5 }));
    const r = tr.observe('k', 'episode', ev({ step: 'searching', stage: 'searching', retries: 1, indexers: 3, source: { indexer: 'NZBgeek' } }));
    expect(r.step).toBe('found'); // forward only, as before
    expect(r).toMatchObject({ stageId: 'searching', retries: 1, indexers: 3, source: { indexer: 'NZBgeek' } });
  });
});

describe('AltMountQueue', () => {
  const body = { queue: { slots: [{ nzo_id: 'nzo_a', filename: 'a', status: 'Downloading', percentage: '40', mb: '1000', mbleft: '600', index: 0, cat: 'tv' }, { nzo_id: 'nzo_b', status: 'Queued', percentage: '0', mb: '500', mbleft: '500', index: 1 }, { nzo_id: 'nzo_c', status: 'Queued', index: 2 }] } };
  const make = () => {
    const calls: string[] = [];
    let slots = body.queue.slots;
    const f = (async (url: string) => {
      calls.push(url);
      const u = new URL(url);
      if (u.searchParams.get('name') === 'delete') slots = slots.filter((s) => !u.searchParams.get('value')!.split(',').includes(s.nzo_id));
      return new Response(JSON.stringify({ queue: { slots } }), { status: 200 });
    }) as unknown as typeof fetch;
    let t = 0;
    return { q: new AltMountQueue({ url: 'http://alt:8080', apiKey: 'KEY', timeoutMs: 1000 }, f, () => t), calls, tick: (ms: number) => { t += ms; } };
  };

  it('position: releases in front, queue length, percentage; reads are cached 1.5 s; the SAB prefix is ignored', async () => {
    const { q, calls, tick } = make();
    expect(await q.position('SABnzbd_nzo_b')).toMatchObject({ ahead: 1, total: 3, slot: { pct: 0, mb: 500 } });
    expect((await q.position('nzo_a'))!.slot.pct).toBeCloseTo(0.4);
    expect(await q.position('nzo_missing')).toBeUndefined();
    expect(calls).toHaveLength(1);
    tick(2000);
    await q.position('nzo_a');
    expect(calls).toHaveLength(2);
    expect(calls[0]).toContain('mode=queue');
    expect(normNzo('SABnzbd_NZO_X')).toBe('nzo_x');
  });

  it('remove: deletes only the slots it is given and that it still lists; a dead AltMount is "nothing known"', async () => {
    const { q, calls } = make();
    expect(await q.remove(['nzo_b', 'SABnzbd_nzo_c', 'nzo_unknown'])).toBe(2);
    const del = calls.find((c) => c.includes('name=delete'))!;
    expect(new URL(del).searchParams.get('value')).toBe('nzo_b,nzo_c');
    expect((await q.slots(true)).map((s) => s.nzoId)).toEqual(['nzo_a']);
    expect(await q.remove([])).toBe(0);
    const dead = new AltMountQueue({ url: 'http://x', apiKey: 'k', timeoutMs: 100 }, (async () => { throw new Error('down'); }) as unknown as typeof fetch);
    expect(await dead.position('nzo_a')).toBeUndefined();
    expect(await dead.remove(['nzo_a'])).toBe(0);
  });

  it('fromEnv: needs the URL and key; ALTMOUNT_QUEUE=off disables it', () => {
    expect(AltMountQueue.fromEnv({})).toBeUndefined();
    expect(AltMountQueue.fromEnv({ ALTMOUNT_URL: 'http://a/', ALTMOUNT_API_KEY: 'k' })?.cfg.url).toBe('http://a');
    expect(AltMountQueue.fromEnv({ ALTMOUNT_URL: 'http://a', ALTMOUNT_API_KEY: 'k', ALTMOUNT_QUEUE: 'off' })).toBeUndefined();
  });
});

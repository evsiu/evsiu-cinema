// Watched / resume state: reliable, never wiped, never zeroed by a late report; credits finish an episode; retention knows what to keep.
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
import { ProgressService, type PlayMeta } from '../../server/src/catalog/progress';
import { StateDb } from '../../server/src/state';
import { acceptReport, configureResume, keepEntries, mergeProgress, resumable, type LedgerEvent } from '../../shared/ledger';
import { resumeStart } from '../../shared/resume';
import { ackReport, newest, pending, queueReport, type KV, type QueuedReport } from '../../web/src/data/progress-queue';

const DAY = 86_400_000;
const T0 = Date.UTC(2026, 10, 5, 12);
const ep = (s: number, e: number, tmdb = 100): PlayMeta => ({ key: `ep:tmdb:${tmdb}:s${s}e${e}`, keys: [`ep:tmdb:${tmdb}:s${s}e${e}`], kind: 'episode', tmdb, season: s, episode: e, title: 'Show', durationSec: 2400 });
const film: PlayMeta = { key: 'movie:tmdb:7', keys: ['movie:tmdb:7'], kind: 'movie', tmdb: 7, title: 'Film', durationSec: 6000 };

let clock = T0;
let st: StateDb;
let svc: ProgressService;
beforeEach(() => { clock = T0; st = new StateDb(join(mkdtempSync(join(tmpdir(), 'pr-')), 's.db')); svc = new ProgressService({} as never, st.ledger, 'k', () => clock); });

describe('late and zero reports', () => {
  it('a 0 from a player that has not started never resets a saved position', () => {
    svc.begin('a', 'u', 'i1', ep(1, 2));
    svc.report('u', 'a', 900, 'progress'); // not reported yet in this session: this one is real
    svc.begin('b', 'u', 'i1', ep(1, 2));
    clock += 1000;
    svc.report('u', 'b', 0, 'progress');
    svc.report('u', 'b', 0, 'pause');
    expect(st.ledger.get('u', ep(1, 2).key)?.positionSec).toBe(900);
  });
  it("one profile's play session is never filed under another profile", () => {
    svc.begin('a', 'kid', 'i1', ep(1, 2));
    expect(svc.ownedByOther('a', 'mum')).toBe(true);
    expect(svc.ownedByOther('a', 'kid')).toBe(false);
    expect(svc.ownedByOther('gone', 'mum')).toBe(false); // unknown session: the late path decides by the item
    clock += 1000;
    expect(svc.reportChecked('mum', 'a', 900, 'progress').row).toBeNull();
    expect(st.ledger.get('mum', ep(1, 2).key)).toBeUndefined();
  });
  it('a real seek back to the start after playing is accepted', () => {
    svc.begin('a', 'u', 'i1', ep(1, 2));
    clock += 1000; svc.report('u', 'a', 900, 'progress');
    clock += 1000; svc.report('u', 'a', 5, 'progress'); // >= 1 s
    expect(st.ledger.get('u', ep(1, 2).key)?.positionSec).toBe(5);
  });
  it('a queued report keeps its own time: an older one cannot overwrite a newer position', () => {
    svc.begin('a', 'u', 'i1', ep(1, 2));
    clock += 60_000; svc.report('u', 'a', 1200, 'progress');
    const late = svc.reportLate('u', ep(1, 2), 'i1', 300, T0 + 5000); // held on the device, delivered now
    expect(late?.positionSec).toBe(1200);
    expect(st.ledger.get('u', ep(1, 2).key)?.positionSec).toBe(1200);
  });
  it('a queued report newer than the server copy wins, with no play session (the server restarted)', () => {
    const r = svc.reportLate('u', ep(1, 2), 'i9', 700, T0 - 1000);
    expect(r?.positionSec).toBe(700);
    clock += 10_000;
    expect(svc.reportLate('u', ep(1, 2), 'i9', 800, T0 + 5000)?.positionSec).toBe(800);
    expect(svc.reportLate('u', ep(1, 2), 'i9', 0, T0 + 9000)?.positionSec).toBe(800); // a 0 is not "back to the start"
  });
  it('acceptReport rules', () => {
    expect(acceptReport(undefined, 0, 1, false)).toBe(false);
    expect(acceptReport(undefined, 30, 1, false)).toBe(true);
    expect(acceptReport({ updatedAt: 10, positionSec: 5 }, 30, 10, true)).toBe(false);
    expect(acceptReport({ updatedAt: 10, positionSec: 5 }, 30, 11, true)).toBe(true);
  });
  it('a report timestamp in the future is clamped to now; older than a week to a week ago', () => {
    const r = svc.reportLate('u', ep(1, 2), 'i', 100, T0 + 99 * DAY);
    expect(r?.updatedAt).toBe(T0);
    const r2 = svc.reportLate('u', ep(1, 3), 'i', 100, T0 - 99 * DAY);
    expect(r2?.updatedAt).toBe(T0 - 7 * DAY);
  });
});

describe('finished: credits marker and the configurable threshold', () => {
  const base = (over: Partial<LedgerEvent>): LedgerEvent => ({ key: 'ep:tmdb:1:s1e1', kind: 'episode', durationSec: 2400, at: 1000, source: 'report', ...over });
  it('reaching the credits marker finishes the episode even at 80 %', () => {
    const r = mergeProgress(undefined, 'u', base({ positionSec: 1930, creditsAtSec: 1900 }));
    expect(r.played).toBe(true);
    expect(r.positionSec).toBe(0);
  });
  it('before the credits marker the episode stays in progress (and resumable)', () => {
    const r = mergeProgress(undefined, 'u', base({ positionSec: 1500, creditsAtSec: 1900 }));
    expect(r.played).toBe(false);
    expect(resumable(r)).toBe(true);
  });
  it('a bogus marker (before half way) is not trusted', () => {
    expect(mergeProgress(undefined, 'u', base({ positionSec: 700, creditsAtSec: 600 })).played).toBe(false);
  });
  it('without a marker 90 % finishes it; the threshold is configurable', () => {
    expect(mergeProgress(undefined, 'u', base({ positionSec: 2200 })).played).toBe(true);
    configureResume({ maxPct: 0.95 });
    try {
      expect(mergeProgress(undefined, 'u', base({ positionSec: 2200 })).played).toBe(false);
      expect(mergeProgress(undefined, 'u', base({ positionSec: 2330 })).played).toBe(true);
    } finally { configureResume({ maxPct: 0.9 }); }
  });
  it('a finished item never comes back from a rewatch position update (played is sticky)', () => {
    const done = mergeProgress(undefined, 'u', base({ positionSec: 2300, at: 1000 }));
    const again = mergeProgress(done, 'u', base({ positionSec: 100, at: 2000 }));
    expect(again.played).toBe(true);
  });
});

describe('the keep set for retention', () => {
  it('keeps an episode in progress and the next episode after a finished one; drops finished movies and finished last episodes', () => {
    svc.begin('a', 'u', 'i1', ep(1, 4)); clock += 1000; svc.report('u', 'a', 900, 'progress'); // S1E4 in progress
    svc.begin('b', 'u', 'i2', ep(1, 1, 200)); clock += 1000; svc.report('u', 'b', 2300, 'stop'); // another show: S1E1 finished -> S1E2 queued
    svc.begin('c', 'u', 'i3', film); clock += 1000; svc.report('u', 'c', 5900, 'stop'); // a film at its credits: dequeued
    const keep = svc.keepSet();
    const key = (k: { key: string; reason: string }) => `${k.reason}:${k.key}`;
    expect(keep.map(key)).toContain('in-progress:ep:tmdb:100:s1e4');
    expect(keep.map(key)).toContain('up-next:ep:tmdb:200:s1e2');
    expect(keep.some((k) => k.key === film.key)).toBe(false);
  });
  it('keepEntries is empty for finished, hidden or unstarted rows', () => {
    expect(keepEntries([], [])).toEqual([]);
  });
});

describe('resume start', () => {
  it('rewinds a few seconds, never near the very start', () => {
    expect(resumeStart(600)).toBe(596);
    expect(resumeStart(10)).toBe(10);
    expect(resumeStart(17)).toBe(13);
  });
});

describe('device queue', () => {
  const mem = (): KV & { m: Map<string, string> } => { const m = new Map<string, string>(); return { m, getItem: (k) => m.get(k) ?? null, setItem: (k, v) => void m.set(k, v), removeItem: (k) => void m.delete(k) }; };
  const r = (over: Partial<QueuedReport>): QueuedReport => ({ itemId: 'i1', mediaSourceId: 'ms', playSessionId: 'p1', positionSec: 100, event: 'progress', at: 1000, ...over });
  it('keeps the newest per item, acks when delivered, keeps a newer one queued meanwhile', () => {
    const kv = mem();
    queueReport(kv, r({ at: 1000, positionSec: 100 }));
    queueReport(kv, r({ at: 2000, positionSec: 200 }));
    queueReport(kv, r({ at: 1500, positionSec: 150 })); // older: ignored
    expect(pending(kv, 3000)).toHaveLength(1);
    expect(pending(kv, 3000)[0]).toMatchObject({ positionSec: 200, at: 2000 });
    ackReport(kv, 'i1', 1000); // an older delivery acks nothing
    expect(pending(kv, 3000)).toHaveLength(1);
    ackReport(kv, 'i1', 2000);
    expect(pending(kv, 3000)).toHaveLength(0);
  });
  it('a 0 does not replace a real position of the same session', () => {
    const kv = mem();
    queueReport(kv, r({ at: 1000, positionSec: 400 }));
    queueReport(kv, r({ at: 2000, positionSec: 0 }));
    expect(pending(kv, 3000)[0]?.positionSec).toBe(400);
  });
  it('drops anything older than a week; survives broken storage', () => {
    const kv = mem();
    queueReport(kv, r({ at: 1000 }));
    expect(pending(kv, 1000 + 8 * DAY)).toHaveLength(0);
    kv.m.set('evsiu-pos-queue', '{nope');
    expect(pending(kv)).toEqual([]);
  });
  it('keeps each profile apart on a shared device: a held report is only delivered under the profile that watched', () => {
    const kv = mem();
    queueReport(kv, r({ at: 1000, positionSec: 300, profile: 'kid' }));
    queueReport(kv, r({ at: 2000, positionSec: 40, profile: 'mum', playSessionId: 'p2' }));
    // same title, two profiles: neither replaces the other
    expect(pending(kv, 3000)).toHaveLength(2);
    expect(pending(kv, 3000, 'kid').map((x) => x.positionSec)).toEqual([300]);
    expect(pending(kv, 3000, 'mum').map((x) => x.positionSec)).toEqual([40]);
    expect(pending(kv, 3000, 'guest')).toEqual([]);
    // an ack for one profile leaves the other waiting
    ackReport(kv, 'i1', 2000, 'mum');
    expect(pending(kv, 3000, 'mum')).toEqual([]);
    expect(pending(kv, 3000, 'kid')).toHaveLength(1);
    // an entry from before profiles were recorded still goes out (with whoever flushes first, as it did before)
    queueReport(kv, r({ itemId: 'old', at: 2500 }));
    expect(pending(kv, 3000, 'guest').map((x) => x.itemId)).toEqual(['old']);
  });
  it('the later timestamp wins between device and server, not the bigger number', () => {
    expect(newest({ at: 5, p: 900 }, { at: 9, p: 30 })?.p).toBe(30);
    expect(newest(undefined, { at: 1, p: 1 })?.p).toBe(1);
  });
});

describe('next up uses the most recent play, a stale stop is ignored (Fire TV)', () => {
  it('finishing E12 after E13 was played earlier queues E13, not E14', () => {
    svc.begin('a', 'u', 'i', ep(1, 13, 300)); clock += 1000; svc.report('u', 'a', 2300, 'stop'); // E13 played first
    svc.begin('b', 'u', 'j', ep(1, 12, 300)); clock += 60_000; svc.report('u', 'b', 2300, 'stop'); // E12 finished later
    const n = svc.nextUpRows('u').find((x) => x.last.tmdb === 300);
    expect([n?.season, n?.episode]).toEqual([1, 13]);
  });
  it('a stop at ~0 s within a minute of a later position is dropped', () => {
    svc.begin('a', 'u', 'i', ep(1, 2, 400)); clock += 1000; svc.report('u', 'a', 900, 'progress');
    svc.begin('b', 'u', 'i', ep(1, 2, 400)); clock += 20_000; svc.report('u', 'b', 3, 'progress'); // real >=1 s: accepted as a seek...
    expect(acceptReport({ updatedAt: clock, positionSec: 900 }, 2, clock + 5000, true, 'stop')).toBe(false);
    expect(acceptReport({ updatedAt: clock, positionSec: 900 }, 2, clock + 5000, true, 'progress')).toBe(true);
    expect(acceptReport({ updatedAt: clock, positionSec: 900 }, 2, clock + 120_000, true, 'stop')).toBe(true);
  });
});

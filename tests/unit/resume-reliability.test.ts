// Resume reliability (docs/notes/resume-reliability-2026-11-05.md): the pure rules and the ProgressService behaviour behind them.
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
import type { BaseItemDto } from '../../server/src/upstream/jellyfin';
import { ProgressService, type PlayMeta } from '../../server/src/catalog/progress';
import { StateDb } from '../../server/src/state';
import { mergeProgress } from '../../shared/ledger';
import { resumeStart } from '../../shared/resume';
import { describeAge, holdResumePoint, mapResumePosition, positionTrusted, reachedResumePoint, serverStamp } from '../../shared/resume-guard';
import { lastReport, noteReport, type KV } from '../../web/src/data/progress-queue';

const T0 = Date.UTC(2026, 10, 5, 12);
const film: PlayMeta = { key: 'movie:tmdb:7', keys: ['movie:tmdb:7'], kind: 'movie', tmdb: 7, title: 'Film', durationSec: 6000 };
let clock = T0;
let st: StateDb;
let svc: ProgressService;
const mem = (): KV => { const m = new Map<string, string>(); return { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => void m.set(k, v), removeItem: (k) => void m.delete(k) }; };
beforeEach(() => { clock = T0; st = new StateDb(join(mkdtempSync(join(tmpdir(), 'rr-')), 's.db')); svc = new ProgressService({ writeUserData: async () => undefined } as never, st.ledger, 'k', () => clock); });
const saved = () => st.ledger.get('u', film.key)?.positionSec;

describe('holdResumePoint: opening and closing a title must not creep the resume point backwards', () => {
  it('pure rule', () => {
    expect(holdResumePoint(1797, { startSec: 1796, from: 1800 })).toBe(1800); // still on the way back to where it stopped
    expect(holdResumePoint(1801, { startSec: 1796, from: 1800 })).toBe(1801);
    expect(holdResumePoint(1797, { startSec: 1796, from: 1800, passed: true })).toBe(1797); // after passing it, a seek back is real
    expect(holdResumePoint(20, { startSec: 1796, from: 1800 })).toBe(20);                    // Start over / a seek far back is real
    expect(holdResumePoint(30, { startSec: 0 })).toBe(30);                                     // a play that did not resume
    expect(reachedResumePoint(1800, 1800)).toBe(true);
    expect(reachedResumePoint(1799, 1800)).toBe(false);
  });
  it('open + close ten times: the saved point stays put', () => {
    svc.begin('s0', 'u', 'i', film);
    clock += 1000; svc.report('u', 's0', 1800, 'progress');
    for (let n = 0; n < 10; n++) {
      const start = resumeStart(saved()!);
      svc.begin(`s${n + 1}`, 'u', 'i', film, { startSec: start, resumed: true });
      clock += 1000; svc.report('u', `s${n + 1}`, start + 1.2, 'stop'); // the person leaves before the playhead is back at the saved point
    }
    expect(saved()).toBe(1800);
  });
  it('once the playhead passed the saved point, a later seek back is saved as it is', () => {
    svc.begin('a', 'u', 'i', film); clock += 1000; svc.report('u', 'a', 1800, 'progress');
    svc.begin('b', 'u', 'i', film, { startSec: 1796, resumed: true });
    clock += 1000; svc.report('u', 'b', 1810, 'progress');
    clock += 1000; svc.report('u', 'b', 1797, 'progress'); // rewound by the person
    expect(saved()).toBe(1797);
  });
  it('Start over from a resumed play is saved', () => {
    svc.begin('a', 'u', 'i', film); clock += 1000; svc.report('u', 'a', 1800, 'progress');
    svc.begin('b', 'u', 'i', film, { startSec: 1796, resumed: true });
    clock += 1000; svc.report('u', 'b', 12, 'progress');
    expect(saved()).toBe(12);
  });
});

describe('a refused report says so (the BFF then keeps it away from Jellyfin)', () => {
  it('a 0 / stale stop is refused and carries the ledger position', () => {
    svc.begin('a', 'u', 'i', film); clock += 1000; svc.report('u', 'a', 1800, 'progress');
    svc.begin('b', 'u', 'i', film);
    clock += 1000;
    const zero = svc.reportChecked('u', 'b', 0.3, 'progress');
    expect(zero.accepted).toBe(false);
    expect(zero.position).toBe(1800);
    const stop = svc.reportChecked('u', 'b', 2, 'stop'); // a shell flushing a stale state right after
    expect(stop.accepted).toBe(false);
    expect(stop.position).toBe(1800);
    expect(saved()).toBe(1800);
  });
  it('a late report with an old timestamp is refused, a newer one accepted', () => {
    svc.begin('a', 'u', 'i', film); clock += 60_000; svc.report('u', 'a', 1800, 'progress');
    expect(svc.reportLateChecked('u', film, 'i', 900, T0 + 5000).accepted).toBe(false);
    expect(svc.reportLateChecked('u', film, 'i', 1900, T0 + 70_000, { event: 'progress' }).accepted).toBe(false); // still in the future of the server clock -> clamped to now = T0 + 60 000 (not newer)
    clock += 120_000;
    expect(svc.reportLateChecked('u', film, 'i', 1900, T0 + 100_000).accepted).toBe(true);
  });
  it('a late stop near 0 right after a real position is not "back to the start"', () => {
    svc.begin('a', 'u', 'i', film); clock += 1000; svc.report('u', 'a', 1800, 'progress');
    clock += 10_000;
    expect(svc.reportLateChecked('u', film, 'i', 1.5, clock, { event: 'stop' }).accepted).toBe(false);
    expect(saved()).toBe(1800);
  });
});

describe('serverStamp: device clock skew', () => {
  const now = T0;
  it('no timestamp -> now', () => expect(serverStamp(now)).toBe(now));
  it('a TV clock 10 minutes behind: live report lands at server time', () => expect(serverStamp(now, now - 600_000, now - 600_000)).toBe(now));
  it('a queued report keeps its age on the server clock', () => expect(serverStamp(now, now - 600_000 - 3_600_000, now - 600_000)).toBe(now - 3_600_000));
  it('a clock far in the future is clamped to now', () => expect(serverStamp(now, now + 3_600_000)).toBe(now));
  it('never older than a week', () => expect(serverStamp(now, now - 30 * 86_400_000, now)).toBe(now - 7 * 86_400_000));
  it('behind clock beats an older report from another device', () => {
    // the TV's clock is 10 min slow; Swiftfin wrote 5 min ago on real time. The TV's live report must win.
    const swiftfinAt = now - 300_000;
    const tvAt = serverStamp(now, now - 600_000, now - 600_000);
    expect(tvAt).toBeGreaterThan(swiftfinAt);
  });
});

describe('mapResumePosition: a replaced file', () => {
  it('same cut (within 1.5 % / 30 s): the seconds stay', () => {
    expect(mapResumePosition(1800, 6000, 6040)).toBe(1800);
    expect(mapResumePosition(1800, 6000, 5990)).toBe(1800);
  });
  it('another cut: mapped by fraction', () => {
    expect(mapResumePosition(1800, 6000, 7200)).toBeCloseTo(2160, 5);
    expect(mapResumePosition(1800, 6000, 3000)).toBeCloseTo(900, 5);
  });
  it('unknown durations keep the seconds', () => {
    expect(mapResumePosition(1800, undefined, 7200)).toBe(1800);
    expect(mapResumePosition(1800, 6000, undefined)).toBe(1800);
  });
  it('beforePlay maps the saved point onto the new file', async () => {
    svc.begin('a', 'u', 'i', film); clock += 1000; svc.report('u', 'a', 1800, 'progress');
    const item = { Id: 'new-item', UserData: {} } as BaseItemDto;
    clock += 1000;
    const start = await svc.beforePlay('u', 'tok', { ...film, durationSec: 7200 }, item);
    expect(saved()).toBeCloseTo(2160, 5);
    expect(start).toBeCloseTo(resumeStart(2160), 5);
  });
  it('an import that only knows the CURRENT file does not erase which file the position belongs to', () => {
    svc.begin('a', 'u', 'i', film); clock += 1000; svc.report('u', 'a', 1800, 'progress');
    const row = st.ledger.get('u', film.key)!;
    const after = mergeProgress(row, 'u', { key: film.key, kind: 'movie', durationSec: 7200, at: row.updatedAt - 500, source: 'jellyfin', positionSec: 0 });
    expect(after.durationSec).toBe(6000);
    expect(after.positionSec).toBe(1800);
  });
});

describe('positionTrusted: no report while the seek to the resume point is in flight', () => {
  it('0.x s before the seek landed is not trusted when the play should start at 30:00', () => {
    expect(positionTrusted(0.3, { startSec: 1796, reached: false })).toBe(false);
    expect(positionTrusted(1796, { startSec: 1796, reached: false })).toBe(true);
    expect(positionTrusted(1790, { startSec: 1796, reached: false })).toBe(true);
  });
  it('a stream that really plays from the start is trusted after 8 s, so nothing stays unsaved', () => {
    expect(positionTrusted(9, { startSec: 1796, reached: false })).toBe(true);
  });
  it('a play from the start, or after the person sought, is always trusted', () => {
    expect(positionTrusted(0.2, { startSec: 0, reached: false })).toBe(true);
    expect(positionTrusted(12, { startSec: 1796, reached: true })).toBe(true);
  });
});

describe('diagnostics helpers', () => {
  it('describeAge', () => {
    expect(describeAge(12_000)).toBe('12 s ago');
    expect(describeAge(5 * 60_000)).toBe('5 min ago');
    expect(describeAge(3 * 3_600_000)).toBe('3 h ago');
    expect(describeAge(5 * 86_400_000)).toBe('5 d ago');
  });
  it('the last report is remembered, a 0 before the player got going is not', () => {
    const kv = mem();
    noteReport(kv, { itemId: 'a', positionSec: 0.2, event: 'progress', at: 1 });
    expect(lastReport(kv)).toBeUndefined();
    noteReport(kv, { itemId: 'a', positionSec: 1800, event: 'stop', at: 2 });
    expect(lastReport(kv)).toMatchObject({ itemId: 'a', positionSec: 1800, event: 'stop' });
  });
});

describe('beforePlay: what the ledger knows is not lost to Jellyfin', () => {
  const T = 10_000_000;
  const item = (ud: Record<string, unknown>) => ({ Id: 'i', Type: 'Movie', UserData: ud }) as unknown as BaseItemDto;
  const later = () => new Date(clock + 5 * 3_600_000).toISOString();
  const watched = (jf: Record<string, unknown>) => {
    svc = new ProgressService(jf as never, st.ledger, 'k', () => clock);
    svc.begin('a', 'u', 'i', film); clock += 1000; svc.report('u', 'a', 2322, 'progress');
  };
  it('Jellyfin refuses the write-back, or never answers: the play still resumes', async () => {
    watched({ writeUserData: async () => { throw new Error('500'); } });
    expect(await svc.beforePlay('u', 't', film, item({}))).toBe(2318);
    watched({ writeUserData: () => new Promise(() => undefined) });
    expect(await svc.beforePlay('u', 't', film, item({}))).toBe(2318);
  });
  it('a newer Jellyfin copy with no place in it does not wipe ours, and gets ours back', async () => {
    const wrote: number[] = [];
    watched({ writeUserData: async (_t: string, _u: string, _i: string, d: { PlaybackPositionTicks?: number }) => void wrote.push((d.PlaybackPositionTicks ?? 0) / T) });
    expect(await svc.beforePlay('u', 't', film, item({ PlaybackPositionTicks: 0, Played: false, LastPlayedDate: later() }))).toBe(2318);
    expect(wrote).toEqual([2322]);
    expect(saved()).toBe(2322);
  });
  it('a newer real position (another Jellyfin app) is taken', async () => {
    watched({ writeUserData: async () => undefined });
    expect(await svc.beforePlay('u', 't', film, item({ PlaybackPositionTicks: 3000 * T, LastPlayedDate: later() }))).toBe(2996);
  });
  it('a newer Played: kept out when only this app’s own plays stopped, taken when another app finished it', async () => {
    const jf = (c: { app: number; other: number }) => ({ writeUserData: async () => undefined, playbackStops: async () => new Map([['i', c]]) });
    watched(jf({ app: 1, other: 0 }));
    expect(await svc.beforePlay('u', 't', film, item({ PlaybackPositionTicks: 0, Played: true, LastPlayedDate: later() }))).toBe(2318);
    watched(jf({ app: 0, other: 1 }));
    expect(await svc.beforePlay('u', 't', film, item({ PlaybackPositionTicks: 0, Played: true, LastPlayedDate: later() }))).toBe(0);
  });
});

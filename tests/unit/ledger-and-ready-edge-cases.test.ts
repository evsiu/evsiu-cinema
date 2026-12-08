// Batch 16 · batch 5 leftovers: creditsAtSec lives on the ledger row, the janitor asks the ledger's keep list (keepEntries), a series-only
// match never makes an episode Ready, undated Jellyfin "Played" counts as watched but never feeds Up Next / Recently played.
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { keepEntries, keepEntriesHold, mergeProgress, type LedgerEvent, type LedgerRow } from '../../shared/ledger';
import { ProgressService } from '../../server/src/catalog/progress';
import { StateDb } from '../../server/src/state';
import { seriesOnlyEpisodeAvailability } from '../../server/src/catalog/catalog';
import { Coalescer } from '../../server/src/pipeline/prepare-gate';

const ev = (o: Partial<LedgerEvent>): LedgerEvent => ({ key: 'movie:tmdb:1', kind: 'movie', tmdb: 1, at: 1000, source: 'report', durationSec: 6000, ...o });

describe('creditsAtSec is stored on the ledger row', () => {
  it('mergeProgress keeps it, and a later event without one still finishes at the stored marker', () => {
    const a = mergeProgress(undefined, 'u', ev({ positionSec: 100, creditsAtSec: 5400 }));
    expect(a.creditsAtSec).toBe(5400);
    expect(a.played).toBe(false);
    const b = mergeProgress(a, 'u', ev({ at: 2000, positionSec: 5450 }));
    expect(b.played).toBe(true);
    expect(b.creditsAtSec).toBe(5400);
  });

  it('survives the database (a column of its own, added to an older file)', () => {
    const st = new StateDb(join(mkdtempSync(join(tmpdir(), 'b16-')), 's.db'));
    st.ledger.record('u', ev({ positionSec: 100, creditsAtSec: 5400 }));
    expect(st.ledger.get('u', 'movie:tmdb:1')?.creditsAtSec).toBe(5400);
    st.ledger.record('u', ev({ at: 2000, positionSec: 200 }));
    expect(st.ledger.get('u', 'movie:tmdb:1')?.creditsAtSec).toBe(5400);
  });

  it('past a trusted credits marker the title is watched; an untrusted (early) marker never makes it watched', () => {
    expect(mergeProgress(undefined, 'u', ev({ positionSec: 5410, creditsAtSec: 5400 })).played).toBe(true);
    // an Outro at 55 % is a mis-detection the players ignore (shared/up-next-rules.ts): 56 % in is still in progress
    const early = mergeProgress(undefined, 'u', ev({ positionSec: 3360, creditsAtSec: 3300 }));
    expect(early.played).toBe(false);
    expect(early.positionSec).toBe(3360);
  });

  it('a stored marker of 0 or junk is ignored', () => {
    const a = mergeProgress(undefined, 'u', ev({ positionSec: 100, creditsAtSec: 0 }));
    expect(a.creditsAtSec).toBeUndefined();
  });
});

const row = (o: Partial<LedgerRow>): LedgerRow => ({ profile: 'u', key: 'movie:tmdb:1', kind: 'movie', tmdb: 1, positionSec: 3000, durationSec: 6000, played: false, updatedAt: 1, source: 'report', hidden: false, ...o });

describe('the janitor asks keepEntries()', () => {
  const entries = keepEntries(
    [row({}), row({ key: 'ep:tmdb:7:s2e3', kind: 'episode', tmdb: 7, tvdb: 70, season: 2, episode: 3 })],
    [{ last: row({ key: 'ep:tmdb:9:s1e1', kind: 'episode', tmdb: 9, tvdb: 90, season: 1, episode: 1 }), season: 1, episode: 2 }],
  );

  it('holds a film in progress, a series with an episode in progress or queued next', () => {
    expect(keepEntriesHold(entries, { kind: 'movie', tmdbId: 1 })?.reason).toBe('in-progress');
    expect(keepEntriesHold(entries, { kind: 'series', tmdbId: 7 })).toBeTruthy();
    expect(keepEntriesHold(entries, { kind: 'series', tvdbId: 90 })?.reason).toBe('up-next');
  });
  it('an episode file is held only when one of its own episodes is', () => {
    expect(keepEntriesHold(entries, { kind: 'episode', tmdbId: 7, season: 2, episodes: [3] })).toBeTruthy();
    expect(keepEntriesHold(entries, { kind: 'episode', tmdbId: 7, season: 2, episodes: [4, 5] })).toBeUndefined();
    expect(keepEntriesHold(entries, { kind: 'episode', tmdbId: 7, season: 1, episodes: [3] })).toBeUndefined();
  });
  it('lets go of what nobody holds, and never confuses a film with a series of the same id', () => {
    expect(keepEntriesHold(entries, { kind: 'movie', tmdbId: 2 })).toBeUndefined();
    expect(keepEntriesHold(entries, { kind: 'series', tmdbId: 1 })).toBeUndefined();
    expect(keepEntriesHold(entries, { kind: 'movie', tmdbId: 7 })).toBeUndefined();
  });
});

describe('a series-only match is not an episode being Ready', () => {
  it('ready / partial become on demand; the other states keep their meaning', () => {
    expect(seriesOnlyEpisodeAvailability({ state: 'ready' })).toEqual({ state: 'ondemand' });
    expect(seriesOnlyEpisodeAvailability({ state: 'partial' })).toEqual({ state: 'ondemand' });
    expect(seriesOnlyEpisodeAvailability({ state: 'preparing', progress: 0.4 })).toEqual({ state: 'preparing', progress: 0.4 });
    expect(seriesOnlyEpisodeAvailability({ state: 'ondemand' })).toEqual({ state: 'ondemand' });
  });
});

describe('Played / Up Next are scoped to real activity', () => {
  it('an undated Jellyfin Played counts as watched but does not make an Up Next or Recently played entry', async () => {
    const st = new StateDb(join(mkdtempSync(join(tmpdir(), 'b16p-')), 's.db'));
    const now = Date.parse('2026-11-05T12:00:00Z');
    const undated = { Id: 'e1', Type: 'Episode', Name: 'Pilot', SeriesId: 's1', ParentIndexNumber: 1, IndexNumber: 1, UserData: { Played: true } };
    const dated = { Id: 'e2', Type: 'Episode', Name: 'Pilot', SeriesId: 's2', ParentIndexNumber: 1, IndexNumber: 1, UserData: { Played: true, LastPlayedDate: '2026-11-04T10:00:00Z' } };
    const series = new Map([['s1', { tmdb: 11, name: 'Old Show' }], ['s2', { tmdb: 22, name: 'New Show' }]]);
    const jf = { progressItems: async (_t: string, _u: string, f: string) => (f === 'played' ? [undated, dated] : []), providerIds: async () => series };
    const svc = new ProgressService(jf as never, st.ledger, 'key', () => now);
    await svc.importFromJellyfin('u1', 'key', true);
    expect(st.ledger.get('u1', 'ep:tmdb:11:s1e1')?.played).toBe(true);
    expect(st.ledger.get('u1', 'ep:tmdb:22:s1e1')?.played).toBe(true);
    const next = svc.nextUpRows('u1').map((n) => n.last.tmdb);
    expect(next).toEqual([22]);
    expect(svc.recentRows('u1').map((r) => r.tmdb)).not.toContain(11);
  });
});

describe('one Get per episode per moment', () => {
  it('a prewarm and a Play that arrive together share one run', async () => {
    const c = new Coalescer<number>(3000);
    let runs = 0;
    const a = c.run('ep|u|t|now|e', async () => ++runs);
    const b = c.run('ep|u|t|now|e', async () => ++runs);
    expect(b.shared).toBe(true);
    expect(await a.p).toBe(1);
    expect(await b.p).toBe(1);
    expect(runs).toBe(1);
  });
});

// Up Next = the shows you watch, MOST RECENTLY PLAYED FIRST; each shows the episode to resume (the most recent episode played: resume it if
// unfinished, else the one after it), never the highest episode played or downloaded. Recently played = play history that expires.
// Scenarios: out-of-order watching, rewatch of an earlier episode, finished last episode, season boundary, partially watched, later episodes downloaded.
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
import { ProgressService, type PlayMeta } from '../../server/src/catalog/progress';
import { StateDb } from '../../server/src/state';
import { resolveNext } from '../../shared/next-episode';
import { rowActivity, showPlace, type LedgerRow } from '../../shared/ledger';
import { upNextRow, withoutKnownShows } from '../../shared/upnext';
import type { Episode, TitleSummary } from '../../shared/types';

const DAY = 86_400_000;
const T0 = Date.UTC(2026, 10, 5, 12);
const LEN = 2400;
const ep = (tmdb: number, s: number, e: number): PlayMeta => ({ key: `ep:tmdb:${tmdb}:s${s}e${e}`, keys: [`ep:tmdb:${tmdb}:s${s}e${e}`], kind: 'episode', tmdb, season: s, episode: e, title: `Show ${tmdb}`, durationSec: LEN });
const film = (tmdb: number): PlayMeta => ({ key: `movie:tmdb:${tmdb}`, keys: [`movie:tmdb:${tmdb}`], kind: 'movie', tmdb, title: `Film ${tmdb}`, durationSec: 6000 });

let clock = T0;
let st: StateDb;
let svc: ProgressService;
let n = 0;
beforeEach(() => { clock = T0; n = 0; st = new StateDb(join(mkdtempSync(join(tmpdir(), 'uno-')), 's.db')); svc = new ProgressService({} as never, st.ledger, 'k', () => clock); });
/** one play session: start at `fromSec`, stop at `toSec`, `ago` days before T0 */
function play(m: PlayMeta, toSec: number, ago: number, profile = 'u'): void {
  clock = T0 - ago * DAY;
  const id = `p${++n}`;
  svc.begin(id, profile, `item-${m.key}`, m);
  clock += 1000; svc.report(profile, id, 5, 'progress');
  clock += 60_000; svc.report(profile, id, toSec, 'stop');
  clock = T0;
}
const done = (m: PlayMeta, ago: number) => play(m, LEN * 0.98, ago);
const places = (profile = 'u') => svc.showPlaces(profile).map((p) => [p.row.tmdb, p.kind, p.kind === 'next' ? `s${p.season}e${p.episode}` : `s${p.row.season}e${p.row.episode}`]);

describe('Up Next picks the episode from the MOST RECENT play of the show', () => {
  it('out of order: E5 finished days ago, then E2 finished yesterday -> E3 (not E6)', () => {
    done(ep(1, 1, 5), 4);
    done(ep(1, 1, 2), 1);
    expect(places()).toEqual([[1, 'next', 's1e3']]);
  });
  it('a later episode that was only downloaded (never played) does not matter: E3 finished -> E4, whatever else is on the NAS', () => {
    done(ep(1, 1, 3), 1);
    // Jellyfin says Next Up is E7 (the highest downloaded) with no date; the ledger knows the show, so Jellyfin's entry is dropped
    const jfNext = [{ title: { id: 'jf-1', title: 'Show 1', kind: 'show', availability: { state: 'ready' } } as unknown as TitleSummary, episode: { season: 1, number: 7 } as Episode }];
    const known = new Set(svc.knownShows('u'));
    expect(withoutKnownShows(jfNext, known)).toEqual([]);
    expect(places()).toEqual([[1, 'next', 's1e4']]);
  });
  it('a show the ledger has never seen still gets Jellyfin\'s Next Up (nothing is lost)', () => {
    done(ep(1, 1, 3), 1);
    const other = [{ title: { id: 'jf-9', title: 'Another Show', kind: 'show', availability: { state: 'ready' } } as unknown as TitleSummary, episode: { season: 1, number: 2 } as Episode }];
    expect(withoutKnownShows(other, new Set(svc.knownShows('u')))).toHaveLength(1);
  });
  it('partially watched: the most recent play is E3 at 40 % -> resume E3, even though E1 and E2 were finished before and E4 exists', () => {
    done(ep(1, 1, 1), 5);
    done(ep(1, 1, 2), 4);
    play(ep(1, 1, 3), LEN * 0.4, 1);
    expect(places()).toEqual([[1, 'resume', 's1e3']]);
  });
  it('partially watched E5, then a finished rewatch of E2 later -> the most recent play wins: E3', () => {
    done(ep(1, 1, 1), 9);
    play(ep(1, 1, 5), LEN * 0.5, 5);
    done(ep(1, 1, 2), 1);
    expect(places()).toEqual([[1, 'next', 's1e3']]);
  });
  it('rewatch of an earlier episode, in progress: E1 was played long ago, E4 finished last week; now E1 again at 30 % -> resume E1', () => {
    done(ep(1, 1, 1), 20);
    done(ep(1, 1, 4), 7);
    play(ep(1, 1, 1), LEN * 0.3, 0.2);
    expect(places()).toEqual([[1, 'resume', 's1e1']]);
  });
  it('rewatch finished: E1 again to the end -> E2 next (not E5)', () => {
    done(ep(1, 1, 1), 20);
    done(ep(1, 1, 4), 7);
    done(ep(1, 1, 1), 0.2);
    expect(places()).toEqual([[1, 'next', 's1e2']]);
  });
  it('a barely-started play (< 5 %) is that episode again, not the next one', () => {
    done(ep(1, 1, 3), 3);
    play(ep(1, 1, 4), LEN * 0.02, 1);
    expect(places()).toEqual([[1, 'again', 's1e4']]);
  });
  it('a show the person removed from Continue (hidden) is not offered until they play it again', () => {
    done(ep(1, 1, 3), 2);
    st.ledger.hide('u', 'ep:tmdb:1', T0);
    expect(places()).toEqual([]);
    clock = T0 + 1000;
    done(ep(1, 1, 3), -0.001);
    expect(places()).toEqual([[1, 'next', 's1e4']]);
  });
  it('showPlace with equal timestamps (a dateless import) leans on the higher season / episode', () => {
    const r = (s: number, e: number): LedgerRow => ({ profile: 'u', key: `ep:tmdb:1:s${s}e${e}`, kind: 'episode', season: s, episode: e, positionSec: 0, played: true, playedAt: 1, updatedAt: 1, source: 'jellyfin', hidden: false });
    expect(showPlace([r(1, 3), r(2, 1), r(1, 9)])).toMatchObject({ kind: 'next', season: 2, episode: 2 });
    expect(rowActivity(r(1, 1))).toBe(1);
  });
});

describe('what the finished episode leads to (shared/next-episode.ts, the same rule as the player)', () => {
  const seasons = [{ seasonNumber: 1, episodeCount: 3 }, { seasonNumber: 2, episodeCount: 2 }];
  const load = async (sn: number) => Array.from({ length: sn === 1 ? 3 : 2 }, (_, i) => ({ episodeNumber: i + 1, airDate: '2024-01-01', name: `E${i + 1}` }));
  it('season boundary: S1E3 finished -> S2E1', async () => {
    done(ep(1, 1, 3), 1);
    const p = svc.showPlaces('u')[0]!;
    expect(p.kind).toBe('next');
    const cur = { season: p.row.season!, episode: p.row.episode! };
    expect(await resolveNext(cur, seasons, load, T0)).toMatchObject({ kind: 'episode', season: 2, episode: 1 });
  });
  it('finished last episode: nothing is Up Next for the show', async () => {
    done(ep(1, 2, 2), 1);
    const p = svc.showPlaces('u')[0]!;
    expect(await resolveNext({ season: p.row.season!, episode: p.row.episode! }, seasons, load, T0)).toEqual({ kind: 'finale' });
  });
  it('an episode that has not aired yet is not offered', async () => {
    done(ep(1, 1, 3), 1);
    expect(await resolveNext({ season: 1, episode: 3 }, seasons, async (sn) => (sn === 1 ? load(1) : [{ episodeNumber: 1, airDate: '2099-01-01' }]), T0)).toMatchObject({ kind: 'unaired' });
  });
});

describe('Up Next order: the most recently played show is leftmost', () => {
  const t = (id: string, title: string, tmdbId: number): TitleSummary => ({ id, title, kind: 'show', tmdbId, availability: { state: 'ready' } }) as unknown as TitleSummary;
  const e = (n: number): Episode => ({ id: `e${n}`, showId: 's', season: 1, number: n, title: 'x', overview: '', runtimeMin: 30, availability: { state: 'ready' } }) as unknown as Episode;
  const iso = (ago: number) => new Date(T0 - ago * DAY).toISOString();
  it('in-progress and next-episode shows interleave by last play (a finished show watched yesterday is before a resume from last week)', () => {
    const row = upNextRow({
      inProgress: [{ title: t('a', 'A', 1), episode: e(3), progress: 0.4, lastPlayed: iso(7) }, { title: t('b', 'B', 2), episode: e(9), progress: 0.5, lastPlayed: iso(2) }],
      nextEpisodes: [{ title: t('c', 'C', 3), episode: e(2), lastPlayed: iso(1) }, { title: t('d', 'D', 4), episode: e(4), lastPlayed: iso(5), fresh: true }],
      readyRequests: [], myList: [],
    })!;
    expect(row.items.map((i) => [i.title.id, i.caption])).toEqual([['c', 'Next · S1 · E2'], ['b', 'Resume S1 · E9'], ['d', 'New · S1 · E4'], ['a', 'Resume S1 · E3']]);
  });
  it('the same show from two sources: the one with the newer play wins (the ledger\'s E3 over Jellyfin\'s older resume of E5)', () => {
    const row = upNextRow({
      inProgress: [{ title: t('jf-1', 'Show 1', 1), episode: e(5), progress: 0.5, lastPlayed: iso(5) }],
      nextEpisodes: [{ title: t('tmdb-tv-1', 'Show 1', 1), episode: e(3), lastPlayed: iso(1) }],
      readyRequests: [], myList: [],
    })!;
    expect(row.items).toHaveLength(1);
    expect(row.items[0]!.caption).toBe('Next · S1 · E3');
  });
  it('end to end through the ledger: three shows played on different days come out newest first', () => {
    done(ep(11, 1, 2), 6);
    play(ep(12, 1, 4), LEN * 0.3, 3);
    done(ep(13, 1, 1), 1);
    expect(svc.showPlaces('u').map((p) => p.row.tmdb)).toEqual([13, 12, 11]);
    expect(svc.showPlaces('u').map((p) => p.kind)).toEqual(['next', 'resume', 'next']);
  });
});

describe('Recently played (ProgressService.recentRows)', () => {
  it('lists each show once (its latest play), newest first, and a binge cannot push the other shows out', () => {
    for (let i = 1; i <= 30; i++) done(ep(1, 1, i), 10 - i / 10); // 30 episodes of one show
    done(ep(2, 1, 1), 2);
    done(film(7), 1);
    const rows = svc.recentRows('u');
    expect(rows.map((r) => r.key)).toEqual(['movie:tmdb:7', 'ep:tmdb:2:s1e1', 'ep:tmdb:1:s1e30']);
  });
  it('expires after 30 days (RECENT_PLAYED_DAYS); watched state and Up Next are untouched', () => {
    done(ep(1, 1, 1), 35);
    done(ep(2, 1, 1), 5);
    expect(svc.recentDays).toBe(30);
    expect(svc.recentRows('u').map((r) => r.tmdb)).toEqual([2]);
    svc.recentDays = 60;
    expect(svc.recentRows('u').map((r) => r.tmdb)).toEqual([2, 1]);
    expect(st.ledger.get('u', 'ep:tmdb:1:s1e1')).toMatchObject({ played: true }); // still watched
    expect(svc.showPlaces('u', 120).map((p) => p.row.tmdb).sort()).toEqual([1, 2]);
  });
  it('a play in progress and a finished one both count; a stopped-at-zero start does not create an entry', () => {
    play(ep(1, 1, 1), LEN * 0.3, 1);
    done(ep(2, 1, 1), 2);
    clock = T0; svc.begin('z', 'u', 'i', ep(3, 1, 1)); svc.report('u', 'z', 0, 'progress');
    expect(svc.recentRows('u').map((r) => r.tmdb)).toEqual([1, 2]);
  });
  it('"Clear Recently played" empties the row for this profile only and deletes nothing', () => {
    done(ep(1, 1, 1), 3);
    play(ep(2, 1, 1), LEN * 0.98, 2, 'other');
    play(ep(5, 1, 1), LEN * 0.4, 1);
    svc.clearRecent('u');
    expect(svc.recentRows('u')).toEqual([]);
    expect(svc.recentRows('other').map((r) => r.tmdb)).toEqual([2]);
    // nothing was deleted: the ledger rows, the resume point and Up Next survive
    expect(st.ledger.get('u', 'ep:tmdb:1:s1e1')).toMatchObject({ played: true });
    expect(st.ledger.get('u', 'ep:tmdb:5:s1e1')?.positionSec).toBeCloseTo(LEN * 0.4, 0);
    expect(svc.showPlaces('u').map((p) => p.row.tmdb).sort()).toEqual([1, 5]);
    // a new play brings its show back
    clock = T0 + 5000;
    done(ep(1, 1, 2), -0.01);
    expect(svc.recentRows('u').map((r) => r.tmdb)).toEqual([1]);
  });
  it('the clear survives a restart (stored, not in memory)', () => {
    done(ep(1, 1, 1), 3);
    svc.clearRecent('u');
    const again = new ProgressService({} as never, st.ledger, 'k', () => clock);
    expect(again.recentRows('u')).toEqual([]);
  });
  it('RECENT_PLAYED_DAYS is read from the environment (default 30, bad values fall back)', async () => {
    const { recentDaysFromEnv } = await import('../../server/src/catalog/progress');
    expect(recentDaysFromEnv({})).toBe(30);
    expect(recentDaysFromEnv({ RECENT_PLAYED_DAYS: '14' })).toBe(14);
    expect(recentDaysFromEnv({ RECENT_PLAYED_DAYS: '0' })).toBe(30);
    expect(recentDaysFromEnv({ RECENT_PLAYED_DAYS: 'abc' })).toBe(30);
  });
});

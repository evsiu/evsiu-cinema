// The ephemeral library's policy (shared/janitor-policy.ts): every rule and the edge cases — several profiles (one
// still watching protects), rewatch, kids, the next-2-episodes protection, unstarted after 7 days, idle after 14,
// in-progress downloads, root folders, re-imports.
import { describe, expect, it } from 'vitest';
import { insideRoots, janitorPlan, leavesPhrase, rowFinished, type JanitorEpisodeFileInput, type JanitorMovieInput, type JanitorSeriesInput } from '../../shared/janitor-policy';
import type { LedgerRow } from '../../shared/ledger';

const H = 3_600_000;
const D = 24 * H;
const NOW = Date.parse('2026-10-18T12:00:00Z');
const ROOTS = ['/media/movies', '/media/tv'];

const movieRow = (profile: string, tmdb: number, o: { pos?: number; dur?: number; played?: boolean; at: number; playedAt?: number }): LedgerRow => ({
  profile, key: `movie:tmdb:${tmdb}`, kind: 'movie', tmdb, title: `Film ${tmdb}`, positionSec: o.pos ?? 0, durationSec: o.dur ?? 6000, played: !!o.played, playedAt: o.played ? o.playedAt ?? o.at : undefined, updatedAt: o.at, source: 'report', hidden: false,
});
const epRow = (profile: string, tmdb: number, season: number, episode: number, o: { pos?: number; dur?: number; played?: boolean; at: number }): LedgerRow => ({
  profile, key: `ep:tmdb:${tmdb}:s${season}e${episode}`, kind: 'episode', tmdb, season, episode, title: `Show ${tmdb}`, positionSec: o.pos ?? 0, durationSec: o.dur ?? 3000, played: !!o.played, playedAt: o.played ? o.at : undefined, updatedAt: o.at, source: 'report', hidden: false,
});
const movie = (tmdb: number, o: Partial<JanitorMovieInput> = {}): JanitorMovieInput => ({
  app: 'radarr', arrId: tmdb, tmdbId: tmdb, title: `Film ${tmdb}`, path: `/media/movies/Film ${tmdb} (2025)`, filePath: `/media/movies/Film ${tmdb} (2025)/Film ${tmdb}.mkv`, sizeBytes: 8e9, importedAt: NOW - 3 * D, downloading: false, ...o,
});
const files = (tmdb: number, n: number, importedAt = NOW - 2 * D, season = 1): JanitorEpisodeFileInput[] =>
  Array.from({ length: n }, (_, i) => ({ fileId: season * 1000 + i + 1, season, episodes: [i + 1], episodeIds: [season * 100 + i + 1], path: `/media/tv/Show ${tmdb}/Season ${season}/S${season}E${i + 1}.mkv`, sizeBytes: 1e9, importedAt }));
const show = (tmdb: number, n: number, o: Partial<JanitorSeriesInput> = {}): JanitorSeriesInput => ({
  app: 'sonarr', arrId: tmdb, tmdbId: tmdb, title: `Show ${tmdb}`, path: `/media/tv/Show ${tmdb}`, downloading: false, wanted: false, files: files(tmdb, n), episodeCounts: { 1: n }, addedAt: NOW - 30 * D, ...o,
});
// the mechanics below are tested at the original long windows; the short production defaults have their own tests at the end of this file
const LONG = { finishedGraceH: 24, unstartedDays: 7, idleDays: 3, nextEpisodes: 2 };
const plan = (rows: LedgerRow[], movies: JanitorMovieInput[], series: JanitorSeriesInput[] = [], now = NOW) => janitorPlan(rows, movies, series, { now, roots: ROOTS, ...LONG });
const dueKeys = (p: ReturnType<typeof plan>) => p.due.map((i) => `${i.action}:${i.key}`);
const epDue = (p: ReturnType<typeof plan>) => p.due.filter((i) => i.action === 'delete-episode').map((i) => i.episodes![0]).sort((a, b) => a - b);

describe('movies', () => {
  // Edison, 8 Dec 2026: retention is time-based, never tied to finishing (a false Played mark had removed a film 2 h later)
  it('(a) finished by its only viewer: no finish rule, it leaves on the idle clock from the last play', () => {
    const rows = [movieRow('ed', 1, { played: true, at: NOW - 23 * H })];
    const p = plan(rows, [movie(1)]);
    expect(p.due).toEqual([]);
    expect(p.onNas[0]).toMatchObject({ reason: 'idle', why: 'Leaves if nobody plays it for 3 days', leavesAt: NOW - 23 * H + 3 * D });
    const later = plan(rows, [movie(1)], [], NOW + 50 * H);
    expect(dueKeys(later)).toEqual(['delete-movie:movie:tmdb:1']);
    expect(later.due[0]).toMatchObject({ reason: 'idle', app: 'radarr', arrId: 1, sizeBytes: 8e9 });
  });

  it('> 90 % watched counts as finished without a Played mark (a 60 s test reel at 57 s too)', () => {
    expect(rowFinished(movieRow('ed', 1, { pos: 5500, dur: 6000, at: NOW }))).toBe(true);
    expect(rowFinished(movieRow('ed', 1, { pos: 57, dur: 60, at: NOW }))).toBe(true);
    expect(rowFinished(movieRow('ed', 1, { pos: 5300, dur: 6000, at: NOW }))).toBe(false);
    expect(dueKeys(plan([movieRow('ed', 1, { pos: 5500, at: NOW - 4 * D })], [movie(1, { importedAt: NOW - 10 * D })]))).toEqual(['delete-movie:movie:tmdb:1']);
  });

  it('several profiles: one still watching protects it; once everyone is idle it goes', () => {
    const a = movieRow('ed', 1, { played: true, at: NOW - 5 * D });
    const b = movieRow('mia', 1, { pos: 1800, at: NOW - 2 * D });
    const p = plan([a, b], [movie(1, { importedAt: NOW - 10 * D })]);
    expect(p.due).toEqual([]);
    expect(p.onNas[0].reason).toBe('idle');
    expect(p.onNas[0].why).toMatch(/Someone is watching/);
    expect(p.onNas[0].leavesAt).toBe(NOW - 2 * D + 3 * D);
    // finished by everyone 30 h ago: still on the idle clock
    expect(plan([a, movieRow('mia', 1, { played: true, at: NOW - 30 * H })], [movie(1, { importedAt: NOW - 10 * D })]).due).toEqual([]);
    const b2 = movieRow('mia', 1, { played: true, at: NOW - 4 * D });
    const p2 = plan([a, b2], [movie(1, { importedAt: NOW - 10 * D })]);
    expect(dueKeys(p2)).toEqual(['delete-movie:movie:tmdb:1']);
    expect(p2.due[0].why).toBe('Nobody watched it for 3 days');
  });

  it('kids: a kids profile part-way through protects the film like anyone; kids + adult both done and idle → due', () => {
    const adult = movieRow('ed', 7, { played: true, at: NOW - 5 * D });
    const kidsMid = movieRow('kids', 7, { pos: 2000, at: NOW - 1 * D });
    expect(plan([adult, kidsMid], [movie(7)]).due).toEqual([]);
    const kidsDone = movieRow('kids', 7, { played: true, at: NOW - 4 * D });
    expect(dueKeys(plan([adult, kidsDone], [movie(7, { importedAt: NOW - 10 * D })]))).toEqual(['delete-movie:movie:tmdb:7']);
  });

  it('rewatch: Played, then part-way through again → not finished, kept until idle', () => {
    const rewatch = movieRow('ed', 2, { played: true, playedAt: NOW - 20 * D, pos: 1200, at: NOW - 1 * D });
    expect(rowFinished(rewatch)).toBe(false);
    const p = plan([rewatch], [movie(2, { importedAt: NOW - 30 * D })]);
    expect(p.due).toEqual([]);
    expect(p.onNas[0]).toMatchObject({ reason: 'idle', leavesAt: NOW - 1 * D + 3 * D });
    // the rewatch finished (position back to 0, Played) → the idle clock from that finish
    expect(plan([movieRow('ed', 2, { played: true, at: NOW - 2 * D })], [movie(2, { importedAt: NOW - 30 * D })]).due).toEqual([]);
    expect(dueKeys(plan([movieRow('ed', 2, { played: true, at: NOW - 4 * D })], [movie(2, { importedAt: NOW - 30 * D })]))).toEqual(['delete-movie:movie:tmdb:2']);
  });

  it('(b) nobody started it: kept for 7 days after the import, then due; unknown import date → kept', () => {
    expect(plan([], [movie(3, { importedAt: NOW - 6 * D })]).due).toEqual([]);
    expect(plan([], [movie(3, { importedAt: NOW - 6 * D })]).onNas[0]).toMatchObject({ reason: 'unstarted', why: 'Nobody started it', leavesAt: NOW + D });
    const p = plan([], [movie(3, { importedAt: NOW - 8 * D })]);
    expect(p.due[0]).toMatchObject({ reason: 'unstarted', at: NOW - D });
    expect(plan([], [movie(3, { importedAt: undefined })]).onNas[0]).toMatchObject({ reason: 'unknown-import', leavesAt: null });
    expect(plan([], [movie(3, { importedAt: undefined })]).due).toEqual([]);
    // a row that never started (position 0, not played: e.g. opened and closed) is not a start
    expect(plan([movieRow('ed', 3, { pos: 0, at: NOW })], [movie(3, { importedAt: NOW - 8 * D })]).due).toHaveLength(1);
  });

  it('(c) started but every starter idle for more than 3 days (Play is temporary) → due; 2 days → kept', () => {
    expect(plan([movieRow('ed', 4, { pos: 2400, at: NOW - 2 * D })], [movie(4, { importedAt: NOW - 20 * D })]).due).toEqual([]);
    const p = plan([movieRow('ed', 4, { pos: 2400, at: NOW - 4 * D }), movieRow('mia', 4, { played: true, at: NOW - 5 * D })], [movie(4, { importedAt: NOW - 20 * D })]);
    expect(p.due[0]).toMatchObject({ reason: 'idle', why: 'Nobody watched it for 3 days' });
  });

  it('a download in progress is skipped (shown as "Still downloading", never planned)', () => {
    const p = plan([movieRow('ed', 5, { played: true, at: NOW - 5 * D })], [movie(5, { downloading: true })]);
    expect(p.due).toEqual([]);
    expect(p.scheduled).toEqual([]);
    expect(p.onNas[0]).toMatchObject({ reason: 'downloading', leavesAt: null });
  });

  it('re-requested after everyone finished: the earlier finish doesn’t count — 7 days from the new import', () => {
    const rows = [movieRow('ed', 6, { played: true, at: NOW - 40 * D })];
    const p = plan(rows, [movie(6, { importedAt: NOW - 2 * D })]);
    expect(p.due).toEqual([]);
    expect(p.onNas[0]).toMatchObject({ reason: 'unstarted', leavesAt: NOW + 5 * D });
  });

  it('re-requested to continue: an old resume point counts from the import (not idle at once)', () => {
    const p = plan([movieRow('ed', 8, { pos: 2400, at: NOW - 30 * D })], [movie(8, { importedAt: NOW - D })]);
    expect(p.due).toEqual([]);
    expect(p.onNas[0]).toMatchObject({ reason: 'idle', leavesAt: NOW - D + 3 * D });
  });

  it('never outside the allowed roots: personal folders, sports, traversal, a file outside its movie folder', () => {
    const bad = [
      movie(10, { path: '/media/photos/Holiday', filePath: '/media/photos/Holiday/a.mkv' }),
      movie(11, { path: '/media/sports/Match', filePath: '/media/sports/Match/m.mkv' }),
      movie(12, { path: '/media/movies/../photos', filePath: '/media/movies/../photos/x.mkv' }),
      movie(13, { path: '/media/movies-4k/Film', filePath: '/media/movies-4k/Film/f.mkv' }),
      movie(14, { filePath: '/home/edison/f.mkv' }),
      movie(15, { arrRoots: ['/data/other'] }),
    ];
    const p = plan([], bad.map((m) => ({ ...m, importedAt: NOW - 30 * D })));
    expect(p.due).toEqual([]);
    expect(p.onNas).toEqual([]);
    expect(p.skipped).toHaveLength(6);
    expect(insideRoots('/media/movies/A/a.mkv', ROOTS)).toBe(true);
    expect(insideRoots('/media/movies', ROOTS)).toBe(false);
    expect(insideRoots('/media/moviesX/a', ROOTS)).toBe(false);
    expect(insideRoots('media/movies/a', ROOTS)).toBe(false);
    expect(insideRoots('/media/movies/./a', ROOTS)).toBe(false);
    expect(insideRoots('/media/movies/a', [])).toBe(false);
  });
});

describe('episodes and series', () => {
  it('next-2 protection: the viewer’s current episode and the next 2 are never planned; finished ones go on the idle clock', () => {
    const rows = [epRow('ed', 50, 1, 1, { played: true, at: NOW - 3 * D }), epRow('ed', 50, 1, 2, { played: true, at: NOW - 2 * D }), epRow('ed', 50, 1, 3, { pos: 600, at: NOW - H })];
    const p = plan(rows, [], [show(50, 6, { files: files(50, 6, NOW - 3 * D) })]);
    // finishing changes nothing: E1-E2 leave once the viewer has been idle for the window
    expect(epDue(p)).toEqual([]);
    expect(p.scheduled.find((i) => i.episodes?.[0] === 1)).toMatchObject({ reason: 'idle', at: NOW - H + 3 * D });
    const planned = p.scheduled.filter((i) => i.action === 'delete-episode').map((i) => i.episodes![0]);
    expect(planned).not.toContain(3);
    expect(planned).not.toContain(4);
    expect(planned).not.toContain(5);
    // E6: nobody started it, imported 3 days ago → leaves 7 days after the import
    expect(p.scheduled.find((i) => i.episodes?.[0] === 6)).toMatchObject({ reason: 'unstarted', at: NOW - 3 * D + 7 * D });
    // the deleted episodes are unmonitored by the janitor: the plan carries their Sonarr episode ids
    expect(p.scheduled.find((i) => i.episodes?.[0] === 1)).toMatchObject({ fileId: 1001, episodeIds: [101] });
    // somebody is mid-series → the series stays in Sonarr
    expect(p.scheduled.some((i) => i.action === 'delete-series')).toBe(false);
  });

  it('unstarted episodes go 7 days after their import', () => {
    const p = plan([], [], [show(51, 3, { files: files(51, 3, NOW - 8 * D) })]);
    expect(p.due.filter((i) => i.action === 'delete-episode')).toHaveLength(0);
    // all three due and nobody mid-series: the whole series leaves Sonarr in one go
    expect(dueKeys(p)).toEqual(['delete-series:ep:tmdb:51']);
    expect(plan([], [], [show(51, 3, { files: files(51, 3, NOW - 6 * D) })]).due).toEqual([]);
  });

  it('two profiles at different episodes: only what both are done with goes', () => {
    // A (ed): finished E1–E4, on E5. B (mia): finished E1, on E2
    const a = [1, 2, 3, 4].map((e) => epRow('ed', 60, 1, e, { played: true, at: NOW - 5 * D + e * H })).concat(epRow('ed', 60, 1, 5, { pos: 900, at: NOW - 2 * H }));
    const b = [epRow('mia', 60, 1, 1, { played: true, at: NOW - 4 * D }), epRow('mia', 60, 1, 2, { pos: 300, at: NOW - 3 * H })];
    const s = show(60, 8, { files: files(60, 8, NOW - 16 * D), wanted: true });
    const p = plan([...a, ...b], [], [s]);
    // E8: nobody started it, imported 16 days ago; E1 (both finished) waits for the idle clock
    expect(epDue(p)).toEqual([8]);
    expect(p.scheduled.find((i) => i.episodes?.[0] === 1)).toMatchObject({ reason: 'idle' });
    // E2 (B's current), E3–E4 (B's next 2), E5 (A's current), E6–E7 (A's next 2) are kept
    for (const e of [2, 3, 4, 5, 6, 7]) expect(p.scheduled.find((i) => i.episodes?.[0] === e)).toBeUndefined();
    // B goes idle for 15 days (A keeps watching): B no longer holds E2–E4 — A finished them, so they leave on A's idle clock
    const bIdle = [epRow('mia', 60, 1, 1, { played: true, at: NOW - 20 * D }), epRow('mia', 60, 1, 2, { pos: 300, at: NOW - 15 * D })];
    const p2 = plan([...a, ...bIdle], [], [s]);
    expect(epDue(p2)).toEqual([8]);
    for (const e of [1, 2, 3, 4]) expect(p2.scheduled.find((i) => i.episodes?.[0] === e)).toMatchObject({ reason: 'idle', at: NOW - 2 * H + 3 * D });
    expect(p2.scheduled.find((i) => i.episodes?.[0] === 5)).toBeUndefined();
  });

  it('an active viewer who hasn’t reached an episode keeps it; one already past it doesn’t', () => {
    // A finished E1–E2; B is active on E1 (in progress) → E2 is B's next: kept; B started at E3 → E1–E2 are behind B
    const a = [epRow('ed', 61, 1, 1, { played: true, at: NOW - 3 * D }), epRow('ed', 61, 1, 2, { played: true, at: NOW - 3 * D })];
    const s = show(61, 6, { files: files(61, 6, NOW - 5 * D) });
    const p = plan([...a, epRow('mia', 61, 1, 1, { pos: 100, at: NOW - H })], [], [s]);
    expect(epDue(p)).toEqual([]);
    const p2 = plan([...a, epRow('mia', 61, 1, 3, { pos: 100, at: NOW - H })], [], [s]);
    expect(epDue(p2)).toEqual([]);
    expect(p2.scheduled.filter((i) => i.action === 'delete-episode').map((i) => i.episodes![0]).sort()).toEqual([1, 2, 6]);
  });

  it('a rewatch of an episode already Played keeps it (in progress again)', () => {
    const rows = [1, 2, 3].map((e) => epRow('ed', 62, 1, e, { played: true, at: NOW - 10 * D })).concat({ ...epRow('ed', 62, 1, 1, { played: true, at: NOW - H }), positionSec: 400 });
    const p = plan(rows.filter((_r, i) => i !== 0), [], [show(62, 3, { files: files(62, 3, NOW - 20 * D) })]);
    expect(p.due.find((i) => i.episodes?.[0] === 1)).toBeUndefined();
  });

  it('(c) everyone idle for > 3 days: every file goes, and the series with them', () => {
    const rows = [epRow('ed', 63, 1, 1, { played: true, at: NOW - 20 * D }), epRow('ed', 63, 1, 2, { pos: 200, at: NOW - 15 * D })];
    const p = plan(rows, [], [show(63, 4, { files: files(63, 4, NOW - 30 * D) })]);
    expect(dueKeys(p)).toEqual(['delete-series:ep:tmdb:63']);
    expect(p.due[0]).toMatchObject({ reason: 'series-done', sizeBytes: 4e9 });
  });

  it('the series is removed only when nothing is wanted, nobody is mid-series, and it has settled', () => {
    const done = [1, 2].map((e) => epRow('ed', 64, 1, e, { played: true, at: NOW - 3 * D }));
    // everyone finished the whole series (the finale is S1E2): files and series go
    const two = files(64, 2, NOW - 5 * D);
    expect(dueKeys(plan(done, [], [show(64, 2, { files: two })]))).toEqual(['delete-series:ep:tmdb:64']);
    // still wanted (monitored episodes without a file): episodes go, the series stays
    expect(dueKeys(plan(done, [], [show(64, 2, { files: two, wanted: true })])).sort()).toEqual(['delete-episode:ep:tmdb:64:s1e1', 'delete-episode:ep:tmdb:64:s1e2']);
    // no files left at all and nothing wanted → removed now; just added (a single-episode Get in flight) → kept
    expect(dueKeys(plan([], [], [show(65, 0, { files: [] })]))).toEqual(['delete-series:ep:tmdb:65']);
    expect(plan([], [], [show(65, 0, { files: [], addedAt: NOW - H })]).due).toEqual([]);
    // somebody mid-series and no files left (they'll Get the next one): the series stays
    expect(plan([epRow('ed', 66, 1, 1, { played: true, at: NOW - 2 * D })], [], [show(66, 0, { files: [], episodeCounts: { 1: 6 } })]).due).toEqual([]);
  });

  it('a series still downloading is skipped entirely', () => {
    const rows = [1, 2].map((e) => epRow('ed', 67, 1, e, { played: true, at: NOW - 3 * D }));
    const p = plan(rows, [], [show(67, 2, { downloading: true, files: files(67, 2, NOW - 5 * D) })]);
    expect(p.due).toEqual([]);
    expect(p.onNas[0]).toMatchObject({ reason: 'downloading' });
  });

  it('a double-episode file goes only when both halves are due', () => {
    const f: JanitorEpisodeFileInput = { fileId: 9, season: 1, episodes: [1, 2], episodeIds: [11, 12], path: '/media/tv/Show 68/Season 1/S01E01-E02.mkv', sizeBytes: 2e9, importedAt: NOW - 5 * D };
    const s = show(68, 6, { files: [f], wanted: true });
    expect(plan([epRow('ed', 68, 1, 1, { played: true, at: NOW - 2 * D }), epRow('ed', 68, 1, 2, { pos: 100, at: NOW - H })], [], [s]).due).toEqual([]);
    const p = plan([epRow('ed', 68, 1, 1, { played: true, at: NOW - 4 * D }), epRow('ed', 68, 1, 2, { played: true, at: NOW - 4 * D }), epRow('ed', 68, 1, 3, { played: true, at: NOW - 4 * D })], [], [s]);
    expect(p.due[0]).toMatchObject({ fileId: 9, episodeIds: [11, 12] });
  });

  it('episode files outside the series folder or the roots are skipped (and keep the series)', () => {
    const s = show(69, 1, { files: [{ ...files(69, 1, NOW - 30 * D)[0], path: '/media/sports/x.mkv' }] });
    const p = plan([], [], [s]);
    expect(p.due).toEqual([]);
    expect(p.skipped).toHaveLength(1);
    expect(plan([], [], [show(70, 1, { path: '/media/sports/League' })]).skipped).toHaveLength(1);
  });

  it('TVDB-keyed ledger rows count for a series too', () => {
    const r = { ...epRow('ed', 0, 1, 1, { pos: 300, at: NOW - H }), key: 'ep:tvdb:7001:s1e1', tmdb: undefined, tvdb: 7001 };
    const p = plan([r], [], [show(71, 3, { tvdbId: 7001, files: files(71, 3, NOW - 30 * D) })]);
    // E1 current + E2, E3 next: all kept
    expect(p.due).toEqual([]);
  });
});

describe('leavesPhrase', () => {
  it('reads naturally', () => {
    const noon = new Date(NOW).setHours(12, 0, 0, 0);
    expect(leavesPhrase(noon + 3 * H, noon)).toBe('tonight');
    expect(leavesPhrase(noon + 16 * H, noon)).toBe('tonight'); // 4 in the morning
    expect(leavesPhrase(noon + 26 * H, noon)).toBe('tomorrow');
    expect(leavesPhrase(noon + 3 * D, noon)).toMatch(/^[A-Z][a-z]+ \d+$/);
    expect(leavesPhrase(NOW + 20 * D, NOW)).toMatch(/^Nov \d+$/);
    expect(leavesPhrase(NOW - H, NOW)).toBe('tonight');
    expect(leavesPhrase(null, NOW)).toBe('not while someone needs it');
  });
});

// ---------------------------------------------------------------------------------------------------------------------------
// Phase 2 item 8: the production defaults. Retention is purely time-based and short (idle 12 h, finished or not; unstarted 24 h after the
// import); only the active viewer's current episode / movie and the single queued-next episode are held.
describe('short retention defaults (12 h / 24 h, next 1)', () => {
  const short = (rows: LedgerRow[], movies: JanitorMovieInput[], series: JanitorSeriesInput[] = [], now = NOW) => janitorPlan(rows, movies, series, { now, roots: ROOTS });

  it('movie: finished or not, it leaves 12 h after the last play; unstarted 24 h after the import', () => {
    const fin = [movieRow('ed', 1, { played: true, at: NOW - 13 * H })];
    expect(dueKeys(short(fin, [movie(1)]))).toEqual(['delete-movie:movie:tmdb:1']);
    expect(short([movieRow('ed', 1, { played: true, at: NOW - 11 * H })], [movie(1)]).due).toEqual([]);
    expect(dueKeys(short([], [movie(2, { importedAt: NOW - 25 * H })]))).toEqual(['delete-movie:movie:tmdb:2']);
    expect(short([], [movie(2, { importedAt: NOW - 23 * H })]).due).toEqual([]);
    const idle = (h: number) => short([movieRow('ed', 3, { pos: 1800, at: NOW - h * H })], [movie(3, { importedAt: NOW - 3 * D })]);
    expect(dueKeys(idle(13))).toEqual(['delete-movie:movie:tmdb:3']);
    expect(idle(11).due).toEqual([]);
    expect(idle(13).due[0].why).toBe('Nobody watched it for 12 h');
  });

  it('skipping around / never finishing changes nothing: everything but the current episode and the next one leaves once the window lapses', () => {
    // E2 played earlier, then jumped to E6 (part-way, touched an hour ago); E7 is the queued next; E1..E10 are on the NAS
    const rows = [epRow('ed', 5, 1, 2, { played: true, at: NOW - 6 * H }), epRow('ed', 5, 1, 6, { pos: 900, at: NOW - H })];
    const p = short(rows, [], [show(5, 10, { files: files(5, 10, NOW - 30 * H) })]);
    // E6 (current) and E7 (queued next) are held. Due now: E8-E10 (never started, 24 h after their import). E1-E5 (behind the
    // viewer, finished or skipped) leave on the viewer's idle clock, not because they were finished
    expect(epDue(p)).toEqual([8, 9, 10]);
    expect(epDue(short(rows, [], [show(5, 10, { files: files(5, 10, NOW - 30 * H) })], NOW + 2 * H))).toEqual([8, 9, 10]);
    // 13 h later the viewer is idle: the rest goes, including the series
    const later = short(rows, [], [show(5, 10, { files: files(5, 10, NOW - 30 * H) })], NOW + 13 * H);
    expect(dueKeys(later)).toContain('delete-series:ep:tmdb:5');
  });

  it('finale first: the viewer\'s place is the episode touched last, not the highest-numbered one', () => {
    const rows = [epRow('ed', 6, 1, 8, { played: true, at: NOW - 5 * H }), epRow('ed', 6, 1, 2, { pos: 600, at: NOW - H })];
    const p = short(rows, [], [show(6, 8, { files: files(6, 8, NOW - 30 * H) })]);
    expect(epDue(p)).toEqual([]); // the finale played earlier is just a finished episode: it waits for the idle clock
    const planned = p.scheduled.filter((i) => i.action === 'delete-episode').map((i) => i.episodes![0]);
    expect(planned).not.toContain(2); // the current episode
    expect(planned).not.toContain(3); // the single queued-next episode
    expect(planned).toContain(1);
    expect(planned).toContain(8);
    // once the viewer is idle for 12 h the whole series goes
    expect(dueKeys(short(rows, [], [show(6, 8, { files: files(6, 8, NOW - 30 * H) })], NOW + 12 * H))).toContain('delete-series:ep:tmdb:6');
  });

  it('a rewatch of a Played episode holds it; the series is removed from Sonarr once nothing is held, wanted or downloading', () => {
    const rows = [epRow('ed', 7, 1, 3, { played: true, pos: 900, at: NOW - H })];
    const held = short(rows, [], [show(7, 3, { files: files(7, 3, NOW - 30 * H) })]);
    expect(epDue(held)).not.toContain(3);
    expect(held.due.some((i) => i.action === 'delete-series')).toBe(false);
    // nobody has been near it for 13 h, no file left: the Sonarr entry goes (no unmonitored record kept, no "all aired played" gate)
    const gone = short(rows, [], [show(7, 3, { files: [] })], NOW + 13 * H);
    expect(gone.due).toEqual([expect.objectContaining({ action: 'delete-series', reason: 'series-done' })]);
    expect(short(rows, [], [show(7, 3, { files: [], downloading: true })], NOW + 13 * H).due).toEqual([]);
    expect(short(rows, [], [show(7, 3, { files: [], wanted: true })], NOW + 13 * H).due).toEqual([]);
  });
});

// Edison, 9 Dec 2026 ("Clear the released ones"): a request that never arrived must not wait in Radarr for weeks (Radarr would grab a
// 20-40 GB file by itself one day); unreleased and unmonitored ones are left alone
describe('requests that never arrived (Radarr movie, no file)', () => {
  const w = (tmdb: number, o: Partial<import('../../shared/janitor-policy').JanitorWantedMovie> = {}) => ({
    app: 'radarr', arrId: tmdb, tmdbId: tmdb, title: `Film ${tmdb}`, path: `/media/movies/Film ${tmdb} (2026)`, monitored: true, downloading: false, addedAt: NOW - 40 * D, releasedAt: NOW - 20 * D, ...o,
  });
  const run = (wanted: ReturnType<typeof w>[], now = NOW) => janitorPlan([], [], [], { now, roots: ROOTS, wanted });
  it('released, monitored, waiting more than 3 days: leaves Radarr and Seerr ("never-arrived"), not listed as on the NAS', () => {
    const p = run([w(1)]);
    expect(p.due).toEqual([expect.objectContaining({ key: 'movie:tmdb:1', action: 'delete-movie', reason: 'never-arrived', sizeBytes: 0 })]);
    expect(p.onNas).toEqual([]);
  });
  it('the 3 days count from the later of added and released', () => {
    expect(run([w(2, { addedAt: NOW - 2 * D, releasedAt: NOW - 30 * D })]).due).toEqual([]);
    expect(run([w(3, { addedAt: NOW - 30 * D, releasedAt: NOW - 1 * D })]).due).toEqual([]);
    expect(run([w(3, { addedAt: NOW - 30 * D, releasedAt: NOW - 1 * D })], NOW + 2 * D + H).due).toHaveLength(1);
  });
  it('left alone: not released yet (in cinemas), release unknown, unmonitored, downloading, outside the roots', () => {
    expect(run([
      w(4, { releasedAt: NOW + 10 * D }), w(5, { releasedAt: undefined }), w(6, { monitored: false }), w(7, { downloading: true }), w(8, { path: '/mnt/personal/Film 8' }),
    ]).scheduled).toEqual([]);
  });
});

// Free open-data modules (server/src/open, server/src/sync): parsers on real captured samples (tests/fixtures/open), kill switch, health, stale copy, input validation.
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { HealthBook } from '../../server/src/sports/source-health';
import { DiskCache, UpstreamError } from '../../server/src/sports/sports-infra';
import { OpenCtx, OpenUnavailable } from '../../server/src/sports/open/ctx';
import { OpenData } from '../../server/src/sports/open';
import { parseCsv } from '../../server/src/sports/open/csv';
import { readZip } from '../../server/src/sports/open/zip';
import { parseSavantExpected, shapeMlbPlayer } from '../../server/src/sports/open/mlb';
import { parseMoneyPuckTeams, shapeNhlPlayer } from '../../server/src/sports/open/nhl';
import { shapeJolpicaRace, shapeJolpicaStandings, shapeStints } from '../../server/src/sports/open/f1';
import { parseCricsheetZip } from '../../server/src/sports/open/cricket';
import { shapeCompetitions, shapeMatches } from '../../server/src/sports/open/statsbomb';
import { NflverseStore, parseNflGames, syncNflverse } from '../../server/src/sports/sync/nflverse';

const P = (n: string) => new URL(`../fixtures/open/${n}`, import.meta.url);
const txt = (n: string) => readFileSync(P(n), 'utf8');
const json = (n: string) => JSON.parse(txt(n));

describe('csv and zip readers', () => {
  it('quotes, BOM, CRLF, empty cells', () => {
    expect(parseCsv('﻿a,b\r\n"x, y",2\r\n,"q ""z"""\r\n')).toEqual([{ a: 'x, y', b: '2' }, { a: '', b: 'q "z"' }]);
  });
  it('reads deflated entries from a real zip', () => {
    const z = readZip(readFileSync(P('cricsheet_small.zip')));
    expect(z.length).toBe(2); expect(JSON.parse(z[0]!.data.toString()).info).toBeDefined();
  });
  it('rejects something that is not a zip', () => expect(() => readZip(Buffer.from('nope'))).toThrow());
});

describe('parsers on real samples', () => {
  it('MLB player: season and career lines, OPS as MLB prints it', () => {
    const p = shapeMlbPlayer(json('mlb_person.json'));
    expect(p.name).toBe('Shohei Ohtani');
    const season = p.lines.find((l) => l.group === 'hitting' && l.kind === 'season')!;
    expect(season.stat.ops).toBe('1.014'); expect(season.stat.homeRuns).toBe(55);
    expect(Math.round((Number(season.stat.obp) + Number(season.stat.slg)) * 1000)).toBe(1014); // OPS = round(OBP,3) + round(SLG,3)
    expect(() => shapeMlbPlayer({ people: [] })).toThrow();
  });
  it('Savant expected stats by player id; a changed layout is a shape error', () => {
    const m = parseSavantExpected(txt('savant_expected.csv'));
    expect(m.get('596019')).toMatchObject({ name: 'Lindor, Francisco', year: 2025, estBa: 0.26 });
    expect(() => parseSavantExpected('a,b\n1,2\n')).toThrow(/columns/);
  });
  it('NHL player landing page', () => {
    const p = shapeNhlPlayer(json('nhl_player.json'));
    expect(p).toMatchObject({ id: 8478402, name: 'Connor McDavid', team: 'EDM' }); expect(p.season!.points).toBe(40); expect(p.career!.gp).toBe(810);
  });
  it('MoneyPuck team table: all-situations rows, sorted by xG share, flagged est.', () => {
    const t = parseMoneyPuckTeams(txt('moneypuck_teams.csv'), 2025);
    expect(t.est).toBe(true); expect(t.teams.length).toBe(5);
    for (let i = 1; i < t.teams.length; i++) expect(t.teams[i - 1]!.xGPct).toBeGreaterThanOrEqual(t.teams[i]!.xGPct);
    expect(() => parseMoneyPuckTeams('team,x\nA,1\n', 2025)).toThrow();
  });
  it('Jolpica race and standings; OpenF1 stints grouped by driver', () => {
    const r = shapeJolpicaRace(json('jolpica_last.json'));
    expect(r.results[0]).toMatchObject({ pos: 1, code: 'VER' }); expect(r.round).toBe(24);
    const s = shapeJolpicaStandings(json('jolpica_standings.json'));
    expect(s.drivers[0]).toMatchObject({ pos: 1, code: 'NOR', points: 423 });
    const st = shapeStints(json('openf1_stints.json'));
    expect(st.length).toBeGreaterThan(0); for (const d of st) for (let i = 1; i < d.stints.length; i++) expect(d.stints[i]!.stint).toBeGreaterThan(d.stints[i - 1]!.stint);
    expect(() => shapeJolpicaRace({})).toThrow();
  });
  it('Cricsheet matches: innings totals from the ball-by-ball, winner and margin', () => {
    const ms = parseCricsheetZip(readFileSync(P('cricsheet_small.zip')));
    expect(ms.length).toBe(2);
    for (const m of ms) { expect(m.teams.length).toBe(2); expect(m.innings.length).toBeGreaterThan(0); for (const i of m.innings) { expect(i.runs).toBeGreaterThan(0); expect(i.wickets).toBeLessThanOrEqual(10); expect(i.overs).toMatch(/^\d+\.[0-5]$/); } }
  });
  it('StatsBomb competitions and matches', () => {
    expect(shapeCompetitions(json('statsbomb_competitions.json'))[0]).toMatchObject({ competitionId: expect.any(Number), name: expect.any(String) });
    const m = shapeMatches(json('statsbomb_matches.json')); expect(m[0]).toMatchObject({ home: expect.any(String), away: expect.any(String) });
    expect(() => shapeMatches({})).toThrow();
  });
});

describe('nflverse sync to SQLite', () => {
  const ctxFor = (body: string, health?: HealthBook) => new OpenCtx({ f: (async () => new Response(body, { status: 200 })) as typeof fetch, health });
  it('parses games, stores them, answers by team and week', async () => {
    const store = new NflverseStore(':memory:');
    const big = txt('nflverse_games.csv'); // 8 games; pad to pass the sanity floor
    const lines = big.trim().split('\n'); const pad = [lines[0]!]; for (let i = 0; i < 20; i++) pad.push(...lines.slice(1));
    await syncNflverse(ctxFor(pad.join('\n')), store);
    expect(store.meta().rows).toBeGreaterThan(100);
    const g = store.games({ season: 2025, team: 'PHI' });
    expect(g.length).toBeGreaterThan(0); expect(g[0]).toMatchObject({ home: 'PHI', homeScore: 24, awayScore: 20, roof: 'outdoors' });
    expect(store.games({ season: 2025, week: 1 }).length).toBeGreaterThan(0);
    store.close();
  });
  it('a bad file leaves the old table and counts as a shape failure', async () => {
    const store = new NflverseStore(':memory:'); const health = new HealthBook();
    const rows = parseNflGames(txt('nflverse_games.csv')); store.replace(rows);
    await expect(syncNflverse(ctxFor('a,b\n1,2\n', health), store, health)).rejects.toThrow();
    expect(store.meta().rows).toBe(rows.length);
    await expect(syncNflverse(ctxFor('a,b\n1,2\n', health), store, health)).rejects.toThrow();
    expect(health.state('nflverse')).toBe('hidden');
    await expect(syncNflverse(ctxFor('x', health), store, health)).rejects.toBeInstanceOf(OpenUnavailable);
  });
  it('SRC_NFLVERSE=off skips the download', async () => {
    process.env.SRC_NFLVERSE = 'off';
    try { let called = 0; const ctx = new OpenCtx({ f: (async () => { called++; return new Response(''); }) as typeof fetch }); await expect(syncNflverse(ctx, new NflverseStore(':memory:'))).rejects.toBeInstanceOf(OpenUnavailable); expect(called).toBe(0); } finally { delete process.env.SRC_NFLVERSE; }
  });
});

describe('OpenData entry point', () => {
  const fetcher = (map: Record<string, () => Response>, calls: string[] = []) => (async (u: string | URL | Request) => { const url = String(u); calls.push(url); const k = Object.keys(map).find((x) => url.includes(x)); if (!k) return new Response('nope', { status: 404 }); return map[k]!(); }) as typeof fetch;
  const od = (f: typeof fetch, health?: HealthBook, disk?: DiskCache, now?: () => number) => new OpenData(new OpenCtx({ f, health, disk, now }));
  it('unknown kind -> 400; bad ids -> 400 before any request', async () => {
    const calls: string[] = []; const o = od(fetcher({}, calls));
    await expect(o.handle('nope', {})).rejects.toMatchObject({ status: 400 });
    await expect(o.handle('mlb-player', { player: '12;drop' })).rejects.toMatchObject({ status: 400 });
    await expect(o.handle('f1-results', { season: '19', round: 'last' })).rejects.toMatchObject({ status: 400 });
    await expect(o.handle('nfl-games', { team: 'x/y' })).rejects.toMatchObject({ status: 400 });
    expect(calls.length).toBe(0);
  });
  it('answers with source, credit and the data', async () => {
    const o = od(fetcher({ 'people/660271': () => new Response(txt('mlb_person.json')) }));
    const r: any = await o.handle('mlb-player', { player: '660271', season: '2025' });
    expect(r).toMatchObject({ available: true, source: 'mlb', credit: expect.stringContaining('statsapi.mlb.com') }); expect(r.data.name).toBe('Shohei Ohtani');
  });
  it('Statcast reads ONE season file for any number of players (no crawl)', async () => {
    const calls: string[] = []; const o = od(fetcher({ expected_statistics: () => new Response(txt('savant_expected.csv')) }, calls));
    const a: any = await o.handle('statcast', { player: '596019', season: '2025' }); await o.handle('statcast', { player: '646240', season: '2025' });
    expect(a.data).toMatchObject({ estBa: 0.26, est: true }); expect(calls.length).toBe(1);
  });
  it('the kill switch answers available:false with no request', async () => {
    process.env.SRC_MONEYPUCK = 'off';
    try { const calls: string[] = []; expect(await od(fetcher({}, calls)).handle('nhl-xg', { season: '2025' })).toMatchObject({ available: false }); expect(calls.length).toBe(0); } finally { delete process.env.SRC_MONEYPUCK; }
  });
  it('a hidden source answers available:false; three failures hide it', async () => {
    const health = new HealthBook(); const o = od(fetcher({ 'api.jolpi.ca': () => new Response('x', { status: 500 }) }), health);
    for (let i = 0; i < 3; i++) await expect(o.handle('f1-standings', { season: String(2000 + i + 20) })).rejects.toBeTruthy();
    expect(health.state('jolpica')).toBe('hidden');
    expect(await o.handle('f1-standings', { season: '2025' })).toMatchObject({ available: false });
  });
  it('a 429 backs off (no hidden) and the stored copy is served flagged stale when the source fails', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'evsiu-open-')); let t = 1_000_000; const disk = new DiskCache(dir, 8 << 20, () => t);
    let mode: 'ok' | '429' = 'ok'; const health = new HealthBook(() => t);
    const f = (async () => { if (mode === '429') throw new UpstreamError(429, 'api.jolpi.ca'); return new Response(txt('jolpica_standings.json')); }) as typeof fetch;
    const o = od(f, health, disk, () => t);
    const a: any = await o.handle('f1-standings', { season: '2025' }); expect(a.stale).toBeUndefined();
    mode = '429'; t += 2 * 3600_000;
    const b: any = await o.handle('f1-standings', { season: '2025' });
    expect(b.stale).toBe(true); expect(b.data.drivers[0].code).toBe('NOR'); expect(health.state('jolpica')).toBe('ok');
  });
  it('nfl-games before the first sync -> available:false', async () => {
    expect(await new OpenData(new OpenCtx({ f: fetcher({}) }), new NflverseStore(':memory:')).handle('nfl-games', {})).toMatchObject({ available: false });
  });
});

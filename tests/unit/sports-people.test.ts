import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Fastify from 'fastify';
import sharp from 'sharp';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { leagueLogoRef, logoPath, logoUpstream, parseLogoUrl, teamLogoGuess, wordmark } from '../../shared/sports-art';
import { featuredFor, playerOfGame, teamFace } from '../../shared/sports-people';
import { Logos, registerLogoRoute, validLogo } from '../../server/src/sports/sports-logos';
import type { GameDetail } from '../../shared/sports';

describe('logo references', () => {
  it('turns ESPN logo URLs into proxy paths and back, and refuses everything else', () => {
    const r = parseLogoUrl('https://a.espncdn.com/i/teamlogos/nfl/500/buf.png');
    expect(r).toEqual({ scope: 'team', dir: 'nfl', id: 'buf' });
    expect(logoPath(r!, 160)).toBe('/api/img/logo/team/nfl/buf?w=160');
    expect(logoUpstream(r!)).toBe('https://a.espncdn.com/i/teamlogos/nfl/500/buf.png');
    expect(parseLogoUrl('https://a.espncdn.com/i/teamlogos/nfl/500-dark/BUF.png')?.id).toBe('buf');
    expect(parseLogoUrl('https://a.espncdn.com/i/leaguelogos/soccer/500/23.png')).toEqual({ scope: 'league', dir: 'soccer', id: '23' });
    expect(parseLogoUrl('https://a.espncdn.com/i/teamlogos/countries/500/usa.png')?.scope).toBe('country');
    expect(parseLogoUrl('https://evil.example/i/teamlogos/nfl/500/buf.png')).toBeUndefined();
    expect(parseLogoUrl('https://a.espncdn.com/i/teamlogos/secret/500/buf.png')).toBeUndefined();
    expect(parseLogoUrl('data:image/svg+xml,<svg/>')).toBeUndefined();
    expect(logoUpstream({ scope: 'team', dir: 'nfl', id: '../x' })).toBeUndefined();
  });
  it('maps leagues to logos and guesses team logos by abbreviation / id', () => {
    expect(leagueLogoRef('nfl')).toEqual({ scope: 'league', dir: 'leagues', id: 'nfl' });
    expect(logoUpstream(leagueLogoRef('eng.1')!)).toContain('leaguelogos/soccer/500/23.png');
    expect(leagueLogoRef('nope')).toBeUndefined();
    expect(teamLogoGuess({ id: 'nfl', sport: 'football' }, { short: 'BUF' })).toEqual({ scope: 'team', dir: 'nfl', id: 'buf' });
    expect(teamLogoGuess({ id: 'eng.1', sport: 'soccer' }, { short: 'ARS', teamId: '359' })).toEqual({ scope: 'team', dir: 'soccer', id: '359' });
    expect(teamLogoGuess({ id: 'eng.1', sport: 'soccer' }, { short: 'ARS' })).toBeUndefined();
  });
  it('wordmarks', () => {
    expect(wordmark('NFL')).toBe('NFL');
    expect(wordmark('Premier League')).toBe('PL');
    expect(wordmark('Formula 1')).toBe('F1');
    expect(wordmark('Bundesliga')).toBe('BUN');
  });
});

const perf = (name: string, line: string, headshot?: string) => ({ athleteId: name, name, line, headshot, pos: 'X' });
const detail = (leaders: GameDetail['leaders']): Pick<GameDetail, 'leaders' | 'boxscore'> => ({ leaders });
describe('featured players', () => {
  it('NFL: the passing leader of each side; NBA: the scorer; MLB: the strikeout / pitching leader', () => {
    const nfl = detail([{ label: 'Rushing', away: perf('RB1', '90 yds'), home: perf('RB2', '70 yds') }, { label: 'Passing', away: perf('QB1', '250 yds'), home: perf('QB2', '300 yds') }]);
    expect(featuredFor('football', nfl, 'away')?.name).toBe('QB1');
    expect(featuredFor('football', nfl, 'home')?.role).toBe('Starting QB');
    const nba = detail([{ label: 'Rebounds', away: perf('R', '12') }, { label: 'Points', away: perf('S', '31 pts') }]);
    expect(featuredFor('basketball', nba, 'away')?.name).toBe('S');
    expect(featuredFor('baseball', detail([{ label: 'Hits', away: perf('H', '3') }, { label: 'Strikeouts', away: perf('P', '9 K') }]), 'away')?.name).toBe('P');
  });
  it('falls back to any leader, then the first box-score player with a picture, then nothing', () => {
    expect(featuredFor('soccer', detail([{ label: 'Saves', away: perf('GK', '5') }]), 'away')?.name).toBe('GK');
    const box = { leaders: [], boxscore: [{ team: { name: 'A', short: 'A' }, groups: [{ label: 'x', columns: [], rows: [{ name: 'NoPic', values: [] }, { name: 'Pic', headshot: 'h', values: [] }] }] }, { team: { name: 'B', short: 'B' }, groups: [] }] };
    expect(featuredFor('hockey', box, 'away')?.name).toBe('Pic');
    expect(featuredFor('hockey', box, 'home')).toBeUndefined();
  });
  it('player of the game: only when final, the better line, ties to the winner', () => {
    const d = detail([{ label: 'Points', away: perf('A', '22 pts'), home: perf('H', '31 pts') }]);
    const sides = (aw: boolean) => [{ name: 'a', short: 'a', winner: aw }, { name: 'h', short: 'h', winner: !aw }] as never;
    expect(playerOfGame('basketball', d, { state: 'in', sides: sides(false) })).toBeUndefined();
    expect(playerOfGame('basketball', d, { state: 'post', sides: sides(false) })?.name).toBe('H');
    const tie = detail([{ label: 'Points', away: perf('A', '25 pts'), home: perf('H', '25 pts') }]);
    expect(playerOfGame('basketball', tie, { state: 'post', sides: sides(true) })?.name).toBe('A');
    expect(playerOfGame('basketball', tie, { state: 'post', sides: sides(true) })?.role).toBe('Player of the game');
  });
  it('team face: QB for football, pitcher for baseball, else the first with a picture; none without pictures', () => {
    const r = [{ name: 'W', pos: 'WR', headshot: 'a' }, { name: 'Q', pos: 'QB', headshot: 'b' }, { name: 'X', pos: 'QB' }];
    expect(teamFace('football', r)?.player.name).toBe('Q');
    expect(teamFace('basketball', r)?.player.name).toBe('W');
    expect(teamFace('football', [{ name: 'X', pos: 'QB' }])).toBeUndefined();
  });
});

let png: Buffer;
beforeAll(async () => {
  const raw = Buffer.alloc(200 * 200 * 4);
  for (let i = 0; i < raw.length; i += 4) { raw[i] = (i * 7) % 255; raw[i + 1] = (i * 13) % 255; raw[i + 2] = (i * 29) % 255; raw[i + 3] = 255; }
  png = await sharp(raw, { raw: { width: 200, height: 200, channels: 4 } }).png().toBuffer();
});
const dirs: string[] = [];
afterEach(() => { while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true }); });
const mk = (h: (u: string, init?: RequestInit) => Response) => {
  const dir = mkdtempSync(join(tmpdir(), 'logos-')); dirs.push(dir);
  const calls: { url: string; ua?: string }[] = [];
  const f = (async (u: string, init?: RequestInit) => { calls.push({ url: String(u), ua: (init?.headers as Record<string, string> | undefined)?.['user-agent'] }); return h(String(u), init); }) as unknown as typeof fetch;
  return { logos: new Logos({ dir, fetchImpl: f, hostGapMs: 0 }), calls };
};
const img = () => new Response(new Uint8Array(png), { status: 200, headers: { 'content-type': 'image/png' } });
const html = () => new Response('<html>nope</html>', { status: 200, headers: { 'content-type': 'text/html' } });

describe('logo route', () => {
  it('validates, serves WebP with immutable + ETag, answers 304, caches on disk, sends a browser UA', async () => {
    expect(validLogo('image/png', png)).toBe(true);
    expect(validLogo('text/html', png)).toBe(false);
    const { logos, calls } = mk(() => img());
    const app = Fastify(); registerLogoRoute(app, logos);
    const r = await app.inject({ url: '/api/img/logo/team/nfl/buf?w=96' });
    expect(r.statusCode).toBe(200);
    expect(r.headers['content-type']).toBe('image/webp');
    expect(r.headers['cache-control']).toContain('immutable');
    expect(r.rawPayload.subarray(8, 12).toString()).toBe('WEBP');
    expect(calls[0]!.ua).toMatch(/Mozilla/);
    const again = await app.inject({ url: '/api/img/logo/team/nfl/buf?w=96', headers: { 'if-none-match': String(r.headers.etag) } });
    expect(again.statusCode).toBe(304);
    await app.inject({ url: '/api/img/logo/team/nfl/buf?w=160' });
    expect(calls.length).toBe(1); // the original is on disk
  });
  it('a miss (HTML page) is a 404 with a wordmark hint, remembered, and bad input never reaches upstream', async () => {
    const { logos, calls } = mk(() => html());
    const app = Fastify(); registerLogoRoute(app, logos);
    const r = await app.inject({ url: '/api/img/logo/team/nfl/zzz' });
    expect(r.statusCode).toBe(404);
    expect(r.headers['x-evsiu-fallback']).toBe('wordmark');
    await app.inject({ url: '/api/img/logo/team/nfl/zzz' });
    expect(calls.length).toBe(1);
    expect((await app.inject({ url: '/api/img/logo/team/secret/x' })).statusCode).toBe(400);
    expect((await app.inject({ url: '/api/img/logo/nope/nfl/x' })).statusCode).toBe(400);
    expect((await app.inject({ url: '/api/img/logo/team/nfl/..%2Fx' })).statusCode).toBe(400);
    expect(calls.length).toBe(1);
  });
});

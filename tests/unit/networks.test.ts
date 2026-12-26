import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { airsOn, networkFit, networkName } from '../../shared/networks';
import { normalizeTeam } from '../../server/src/sports/espn';
import { channelForBroadcast, leagueById } from '../../shared/sports';

const chans = (names: string[], source?: string) => names.map((name) => ({ id: name, name, source }));
/** free channels of the lineup whose names start like a network's */
const FREE = chans(['FOX Weather', 'Fox News Channel', 'LiveNOW from FOX', 'NBC News NOW', 'NBC Sports NOW', 'CBS News 24/7', 'CBS Sports HQ', 'CBS Sports Golazo Network', 'ABC News Live', 'NFL Channel', 'Paramount Network', 'ESPN8: The Ocho', 'ABC 7 Chicago'], 'streaming');

describe('which channel is the network a game is on', () => {
  it('never takes a channel that only starts like it', () => {
    for (const net of ['FOX', 'NBC', 'CBS', 'ABC', 'ESPN', 'NFL Network', 'Paramount+', 'NBC/Peacock', 'Netflix', 'Prime Video', 'FS1']) expect(channelForBroadcast(net, FREE), net).toBeUndefined();
    expect(channelForBroadcast('ESPN+', chans(['ESPN']))).toBeUndefined();
    expect(channelForBroadcast('ESPN', chans(['ESPN 2', 'ESPN Latin America']))).toBeUndefined();
  });
  it('takes the network itself, however the list writes it', () => {
    const pick = (net: string, names: string[], source?: string) => channelForBroadcast(net, [...FREE, ...chans(names, source)])?.name;
    expect(pick('FOX', ['FOX'])).toBe('FOX');
    expect(pick('ESPN2', ['ESPN', 'ESPN 2 HD'])).toBe('ESPN 2 HD');
    expect(pick('YES', ['YES Network'])).toBe('YES Network');
    expect(pick('USA Net', ['USA Network'])).toBe('USA Network');
    expect(pick('FS1', ['Fox Sports 1'])).toBe('Fox Sports 1');
    expect(pick('truTV', ['truTV'])).toBe('truTV');
    expect(pick('ABC', ['ABC East', 'ABC'])).toBe('ABC'); // the exact name before a variant
  });
  it('takes a numbered local station only from the antenna', () => {
    expect(networkFit('FOX', { name: 'FOX 10', source: 'antenna' })).toBe(1);
    expect(networkFit('ABC', { name: 'ABC15', source: 'antenna' })).toBe(1);
    expect(networkFit('ABC', { name: 'ABC15', source: 'streaming' })).toBeUndefined();
    expect(networkFit('ESPN', { name: 'ESPN 2', source: 'antenna' })).toBeUndefined();
  });
});

describe('where a game is on, in a few words', () => {
  const nets = (...b: [string, ...string[]][]) => b.map(([market, ...names]) => ({ market, names }));
  it('the national broadcast, else the teams’ own; the league package only when it is all there is', () => {
    expect(airsOn({ state: 'pre', broadcast: 'Netflix' })).toBe('Netflix');
    expect(airsOn({ state: 'in', broadcast: 'KTVK', broadcasts: nets(['home', 'KTVK'], ['national', 'ABC', 'ESPN', 'ESPN+']) })).toBe('ABC, ESPN');
    expect(airsOn({ state: 'pre', broadcasts: nets(['away', 'NBA League Pass', 'MNMT'], ['home', 'KTVK']) })).toBe('MNMT, KTVK');
    expect(airsOn({ state: 'pre', broadcasts: nets(['away', 'NBA League Pass']) })).toBe('NBA League Pass');
  });
  it('reads the networks of a team’s real schedule (ESPN, 7 Dec 2026)', () => {
    const feed = JSON.parse(readFileSync(new URL('../fixtures/espn2/nba-team14-schedule-2026-12-07.json', import.meta.url), 'utf8'));
    const games = normalizeTeam({}, feed, leagueById('nba')!, '14').games;
    const on = (id: string) => airsOn(games.find((g) => g.id === id)!);
    expect(on('401937103')).toBe('NBCSN, Peacock');
    expect(on('401910094')).toBe('ABC');
    expect(on('401910108')).toBeUndefined();
  });
  it('spells the feed’s short forms out, and says nothing for a finished game or an empty listing', () => {
    expect(networkName('Golf Chnl')).toBe('Golf Channel');
    expect(airsOn({ state: 'pre', broadcast: 'USA Net, Tele' })).toBe('USA Network, Telemundo');
    expect(airsOn({ state: 'post', broadcast: 'FOX' })).toBeUndefined();
    expect(airsOn({ state: 'pre' })).toBeUndefined();
  });
});

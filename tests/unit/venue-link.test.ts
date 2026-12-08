import { describe, expect, it } from 'vitest';
import type { Scoreboard, SportGame } from '../../shared/sports';
import { START_EARLY_MS, START_LATE_MS, gameForChannel, linkValid, venueWanted, type LinkChannel } from '../../shared/venue-link';
import { linkLiveGame, SURFACE_LEAGUES } from '../../server/src/live/livegame';
import { LiveCatalog } from '../../server/src/catalog/catalog';

const T0 = Date.parse('2026-11-02T00:00:00Z');
const iso = (ms: number) => new Date(ms).toISOString();
const side = (name: string, short: string) => ({ name, short });
const game = (id: string, a: [string, string], h: [string, string], start = T0, over: Partial<SportGame> = {}): SportGame => ({ id, name: '', start: iso(start), state: 'in', detail: 'P2', sides: [side(...a), side(...h)], ...over });
const chan = (title: string, start = T0, name = 'ESPN'): LinkChannel => ({ id: 'jf-1', name, programs: [{ start: iso(start), end: iso(start + 3 * 3600_000), title }] });
const NOW = T0 + 3600_000;
const bruinsRangers = { league: 'nhl', game: game('1', ['Boston Bruins', 'BOS'], ['New York Rangers', 'NYR']) };

describe('gameForChannel', () => {
  it('links the one live game whose teams the programme names', () => {
    expect(gameForChannel(chan('NHL Hockey: Bruins at Rangers'), [bruinsRangers], NOW)).toEqual({ league: 'nhl', id: '1', until: iso(T0 + 3 * 3600_000) });
    expect(gameForChannel(chan('Boston Bruins vs New York Rangers'), [bruinsRangers], NOW)?.id).toBe('1');
  });
  it('needs BOTH teams, a live game, and no replay wording', () => {
    expect(gameForChannel(chan('NHL Hockey: Bruins'), [bruinsRangers], NOW)).toBeUndefined();
    expect(gameForChannel(chan('Bruins at Flyers'), [bruinsRangers], NOW)).toBeUndefined();
    expect(gameForChannel(chan('Bruins at Rangers (Replay)'), [bruinsRangers], NOW)).toBeUndefined();
    expect(gameForChannel(chan('Bruins at Rangers'), [{ ...bruinsRangers, game: { ...bruinsRangers.game, state: 'post' } }], NOW)).toBeUndefined();
    expect(gameForChannel(chan('Bruins at Rangers'), [{ ...bruinsRangers, game: { ...bruinsRangers.game, state: 'pre' } }], NOW)).toBeUndefined();
  });
  it('needs the programme to start around the game start', () => {
    expect(gameForChannel(chan('Bruins at Rangers', T0 - START_EARLY_MS + 1000), [bruinsRangers], NOW)).toBeDefined();
    expect(gameForChannel(chan('Bruins at Rangers', T0 - START_EARLY_MS - 1000), [bruinsRangers], NOW)).toBeUndefined();
    expect(gameForChannel(chan('Bruins at Rangers', T0 + START_LATE_MS + 1000), [bruinsRangers], NOW + START_LATE_MS)).toBeUndefined();
  });
  it('uses the current programme only', () => {
    const c: LinkChannel = { id: 'x', name: 'ESPN', programs: [{ start: iso(T0 - 3600_000), end: iso(T0), title: 'Bruins at Rangers' }, { start: iso(T0), end: iso(T0 + 3600_000), title: 'SportsCenter' }] };
    expect(gameForChannel(c, [bruinsRangers], NOW - 1000)).toBeUndefined();
  });
  it('refuses two candidates unless the broadcast network names this channel', () => {
    const a = { league: 'nhl', game: game('1', ['Boston Bruins', 'BOS'], ['New York Rangers', 'NYR'], T0, { broadcast: 'ESPN' }) };
    const b = { league: 'nhl', game: game('2', ['Boston Bruins', 'BOS'], ['New York Rangers', 'NYR'], T0, { broadcast: 'TNT' }) };
    expect(gameForChannel(chan('Bruins at Rangers'), [a, b], NOW)?.id).toBe('1');
    expect(gameForChannel(chan('Bruins at Rangers'), [a, { ...b, game: { ...b.game, broadcast: 'ESPN' } }], NOW)).toBeUndefined();
    expect(gameForChannel(chan('Bruins at Rangers'), [{ ...a, game: { ...a.game, broadcast: undefined } }, b], NOW)).toBeUndefined();
  });
  it('does not match a shared nickname ("United") to the wrong club', () => {
    const g = { league: 'eng.1', game: game('9', ['Manchester United', 'MUN'], ['Newcastle United', 'NEW']) };
    expect(gameForChannel(chan('Manchester City v Manchester United'), [g], NOW)).toBeUndefined();
    expect(gameForChannel(chan('Manchester United v Newcastle United'), [g], NOW)?.id).toBe('9');
  });
  it('linkValid voids a link after its programme', () => {
    const l = gameForChannel(chan('Bruins at Rangers'), [bruinsRangers], NOW);
    expect(linkValid(l, NOW)).toBe(true);
    expect(linkValid(l, T0 + 3 * 3600_000 + 1)).toBe(false);
    expect(linkValid(undefined, NOW)).toBe(false);
  });
});

describe('linkLiveGame (server)', () => {
  const boards: Record<string, Scoreboard> = { nhl: { league: 'nhl', date: '', games: [bruinsRangers.game] }, nba: { league: 'nba', date: '', games: [] } };
  const fake = async (l: string) => { if (l === 'mlb') throw new Error('down'); return boards[l] ?? { league: l, date: '', games: [] }; };
  it('links through the scoreboards, tolerating a feed that is down', async () => {
    expect(await linkLiveGame(chan('Bruins at Rangers'), fake, NOW)).toMatchObject({ league: 'nhl', id: '1' });
  });
  it('only asks surface sports, and not at all for a programme that is not a matchup', async () => {
    const asked: string[] = [];
    await linkLiveGame(chan('Bruins at Rangers'), async (l) => { asked.push(l); return { league: l, date: '', games: [] }; }, NOW);
    expect(asked.sort()).toEqual([...SURFACE_LEAGUES].sort());
    expect(asked).not.toContain('nfl');
    asked.length = 0;
    expect(await linkLiveGame(chan('SportsCenter'), async (l) => { asked.push(l); return { league: l, date: '', games: [] }; }, NOW)).toBeUndefined();
    expect(asked).toEqual([]);
  });
});

describe('LiveCatalog.withLiveGame', () => {
  const info = { channelId: 'jf-1', number: 1, name: 'ESPN' };
  const call = (self: object, kids?: boolean) => (LiveCatalog.prototype as unknown as { withLiveGame(i: typeof info, k?: boolean): Promise<typeof info> }).withLiveGame.call(self, info, kids);
  it('adds the game; leaves kids, no linker, failures and slow linkers alone', async () => {
    const game = { league: 'nhl', id: '1', until: iso(NOW) };
    expect(await call({ liveGameLink: async () => game })).toEqual({ ...info, game });
    expect(await call({ liveGameLink: async () => game }, true)).toEqual(info);
    expect(await call({})).toEqual(info);
    expect(await call({ liveGameLink: async () => { throw new Error('x'); } })).toEqual(info);
    expect(await call({ liveGameLink: async () => undefined })).toEqual(info);
  });
});

describe('venueWanted', () => {
  const link = { league: 'nhl', id: '1', until: iso(NOW + 1000) };
  const prefs = { liveOverlay: 'events' as const };
  it('respects the profile mode, the per-sport override, spoiler-free and the link window', () => {
    expect(venueWanted(link, prefs, false, NOW)).toBe(true);
    expect(venueWanted(link, { liveOverlay: 'off' }, false, NOW)).toBe(false);
    expect(venueWanted(link, { liveOverlay: 'off', perSport: { nhl: 'pinned' } }, false, NOW)).toBe(true);
    expect(venueWanted(link, { liveOverlay: 'events', perSport: { nhl: 'off' } }, false, NOW)).toBe(false);
    expect(venueWanted(link, prefs, true, NOW)).toBe(false);
    expect(venueWanted(link, prefs, false, NOW + 2000)).toBe(false);
    expect(venueWanted(undefined, prefs, false, NOW)).toBe(false);
  });
});

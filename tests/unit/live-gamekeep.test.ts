import { describe, expect, it, vi } from 'vitest';
import type { LiveChannel, LiveProgram } from '../../shared/types';
import { gamesToKeep, GameKeeper, isGame, stillOnByScores } from '../../server/src/live/gamekeep';
import type { SportGame } from '../../shared/sports';
import { sportKindOf } from '../../server/src/live/livetv';

type GameFieldsT = Parameters<typeof isGame>[0];

const T = Date.parse('2026-12-15T01:00:00Z');
const iso = (minFromT: number) => new Date(T + minFromT * 60_000).toISOString();
const prog = (title: string, a: number, b: number, extra: Partial<LiveProgram> = {}): LiveProgram => ({ id: title, title, start: iso(a), end: iso(b), ...extra });
const ch = (name: string, favorite: boolean, programs: LiveProgram[], extra: Partial<LiveChannel> = {}): LiveChannel => ({ id: name, number: 1, name, logoSeed: name, favorite, programs, ...extra }) as LiveChannel;

describe('whole games on starred channels (server/src/live/gamekeep.ts)', () => {
  it('games are head-to-head listings or sports events; studio shows, highlights, news and films are not', () => {
    expect(isGame({ title: 'Lakers vs. Celtics' })).toBe(true);
    expect(isGame({ title: 'Patriots at Bills' })).toBe(true);
    expect(isGame({ title: 'Abu Dhabi Grand Prix', isSports: true })).toBe(true);
    expect(isGame({ title: 'UFC 310: Pantoja vs. Asakura' })).toBe(true);
    expect(isGame({ title: 'SportsCenter', isSports: true })).toBe(false);
    expect(isGame({ title: 'NFL Highlights: Chiefs at Raiders', isSports: true })).toBe(false);
    expect(isGame({ title: 'Pardon the Interruption', isSports: true })).toBe(false);
    expect(isGame({ title: 'Escape at Dannemora', isMovie: true })).toBe(false);
  });

  it("Edison's real guide (15 Dec 2026): live games kept; studio shows, condensed games and reruns are not", () => {
    const S = { isSports: true } as const;
    const ev = { ...S, sportKind: 'event' } as const;
    const games: GameFieldsT[] = [
      { title: 'Live: NFL Football', ...ev, genre: 'Sports', isPremiere: true }, // ESPN, Monday Night Football
      { title: 'Live: College Football', ...ev, genre: 'Sports', isPremiere: true },
      { title: 'Live: College Basketball', ...ev, genre: 'Sports', isPremiere: true }, // Big Ten Network
      { title: 'Live: NBA Basketball', ...ev, genre: 'Sports', isPremiere: true }, // NBA TV
      { title: 'Live: EFL League One', ...ev, genre: 'Sports', isPremiere: true }, // CBS Sports Golazo
      { title: "Live: Women's College Basketball", episode: 'Alabama A&M at Tennessee', ...ev, genre: 'Sports' }, // SEC Network, no flags
      { title: 'Ligue 1 2026/27 - Matchday #14', episode: 'Paris Saint Germain vs Paris FC', ...ev, genre: 'Sports', isPremiere: true }, // beIN
      { title: 'World Climbing Series | Guiyang Speed Finals', ...ev, genre: 'Sports', isPremiere: true },
    ];
    const notGames: GameFieldsT[] = [
      { title: 'Live: NBA Today', ...S, sportKind: 'talk', genre: 'Sports talk' },
      { title: 'Live: Big Day With Peter Schrager', ...S, genre: 'Football', isPremiere: true },
      { title: 'NFL Live', ...S, genre: 'Football', isPremiere: true },
      { title: 'Live: Monday Night Postgame', ...S, genre: 'Football', isPremiere: true },
      { title: 'Live: Good Morning Football', ...S, sportKind: 'talk', genre: 'Sports talk', isPremiere: true },
      { title: 'Live: MLB Tonight', ...S, genre: 'Series', isPremiere: true },
      { title: 'Live: The Warmup', ...S, genre: 'Basketball', isPremiere: true },
      { title: 'Primetime Pregame LIVE', ...S, genre: 'Football', isPremiere: true },
      { title: 'Indiana Football Classic', ...S, sportKind: 'talk', genre: 'Sports', isRepeat: true },
      { title: 'B1G Football in 60 | 2026: Iowa at Washington', ...S, genre: 'Series', isRepeat: true },
      { title: 'Games of the Year | 2026: Philadelphia Phillies at Milwaukee Brewers', ...S, genre: 'Series', isRepeat: true },
      { title: '90IN30 | Paris Saint Germain vs Paris FC', ...ev, genre: 'Sports', isPremiere: true },
      { title: 'College Football | SEC Championship: Texas vs. Georgia', ...ev, genre: 'Sports', isRepeat: true },
      { title: "Women's College Soccer", ...ev, genre: 'Sports', isRepeat: true },
      { title: 'NHL Hockey', ...ev, genre: 'Sports', isRepeat: true },
      { title: '2026 Laver Cup Tennis', ...ev, genre: 'Sports', isRepeat: true },
      { title: 'Australian Open', episode: 'Melbourne Moments: 2026 Season Rewind', ...ev, genre: 'Sports' },
      { title: 'Premier Padel Riyadh', episode: "Women's Final", ...ev, genre: 'Sports' }, // not a first airing
      { title: '2026 WTA Adelaide Open', ...ev, genre: 'Sports' }, // a December replay of last season, not a first airing
      { title: "The Game That Changed Everything: Yankees vs. Red Sox Sox '04 ALCS", ...ev, genre: 'Sports' },
      { title: 'The Paul Finebaum Show', ...S, sportKind: 'talk', genre: 'Sports' },
      { title: 'Ligue 1 Show 2026/27 | Matchday #14', ...ev, genre: 'Sports', isPremiere: true },
      { title: 'College Football Live', ...S, isNews: true, genre: 'Football', isPremiere: true },
    ];
    expect(games.filter((p) => !isGame(p)).map((p) => p.title)).toEqual([]);
    // beIN marks first airings: the same match again at midnight, or last week's quarterfinal, is a replay
    const beIN = { premieresListed: true };
    expect(isGame({ title: 'Turkish Süper Lig 2026/27 - Matchday #15', episode: 'Fenerbahce vs Trabzonspor', isPremiere: true }, beIN)).toBe(true);
    expect(isGame({ title: 'Turkish Süper Lig 2026/27 - Matchday #15', episode: 'Fenerbahce vs Trabzonspor' }, beIN)).toBe(false);
    expect(isGame({ title: '2026 FIBA 3x3 World Tour - Hong Kong', episode: 'Quarterfinal 1 -Ub vs Baskets Bonn', ...ev }, beIN)).toBe(false);
    expect(isGame({ title: "Live: Women's College Basketball", episode: 'Alabama A&M at Tennessee', ...ev }, beIN)).toBe(true);
    expect(notGames.filter((p) => isGame(p)).map((p) => p.title)).toEqual([]);
  });

  it('guide genres map to sportKind (server/src/live/livetv.ts)', () => {
    expect(sportKindOf(['Sports', 'Playoff sports', 'Football'])).toBe('event');
    expect(sportKindOf(['Sports talk', 'Basketball'])).toBe('talk');
    expect(sportKindOf(['Sports', 'Classic Sport Event', 'Football'])).toBe('talk');
    expect(sportKindOf(['Football'])).toBeUndefined();
    expect(sportKindOf(undefined)).toBeUndefined();
  });

  it('only starred channels, from 2 min before kickoff to 30 min after the listed end', () => {
    const g = [
      ch('ESPN', true, [prog('SportsCenter', -60, 0, { isSports: true }), prog('Lakers vs. Celtics', 1, 151, { isSports: true })]),
      ch('ESPN2', false, [prog('Duke at UNC', -30, 90)]),
    ];
    expect(gamesToKeep(g, T - 5 * 60_000)).toEqual([]); // 6 min before tip-off: not yet
    expect(gamesToKeep(g, T)).toEqual([{ name: 'ESPN', until: T + 181 * 60_000, title: 'Lakers vs. Celtics', start: T + 60_000, end: T + 151 * 60_000 }]); // 1 min before
    expect(gamesToKeep(g, T + 175 * 60_000)).toHaveLength(1); // overtime
    expect(gamesToKeep(g, T + 182 * 60_000)).toEqual([]);
  });

  it('a dead channel is skipped; at most `max` channels, the soonest-ending first', () => {
    const g = [
      ch('A', true, [prog('A1 vs A2', -10, 200)]),
      ch('B', true, [prog('B1 vs B2', -10, 100)]),
      ch('C', true, [prog('C1 vs C2', -10, 150)]),
      ch('D', true, [prog('D1 vs D2', -10, 50)], { dead: true }),
    ];
    expect(gamesToKeep(g, T, { max: 2 }).map((k) => k.name)).toEqual(['B', 'C']);
  });

  it('the whole game is held: from 2 min before the listed start to past the end, whatever the hours limit', async () => {
    const holds: { from: number; until: number }[] = [];
    const k = new GameKeeper({ profiles: () => ['p1'], guide: async () => [ch('ESPN', true, [prog('Live: NFL Football', 0, 180, { isSports: true, sportKind: 'event', isPremiere: true })])], keep: async (_n, _c, h) => (holds.push(h!), true), now: () => T + 60 * 60_000 });
    await k.tick();
    expect(holds).toEqual([{ from: T - 2 * 60_000, until: T + 210 * 60_000 + 5 * 60_000 }]);
  });

  it('a game still on by the live scores is kept past its listed end + 30 min, in 10 min steps, and let go once it is final', async () => {
    let now = T;
    let live = true;
    const asked: number[] = [];
    const kept: string[] = [];
    const k = new GameKeeper({
      profiles: () => ['p1'],
      guide: async () => [ch('ESPN', true, [prog('Lakers vs. Celtics', 0, 150)])],
      keep: async (n) => (kept.push(n), true),
      stillLive: async () => (asked.push(now), live),
      now: () => now,
    });
    await k.tick(); // tip-off: far from the end, the scores aren't read
    expect(asked).toEqual([]);
    now = T + 185 * 60_000; // past listed end + 30 min, double overtime
    await k.tick();
    expect(k.kept.get('ESPN')).toMatchObject({ overtime: true, until: now + 10 * 60_000 });
    now += 9 * 60_000;
    await k.tick();
    expect(k.kept.has('ESPN')).toBe(true);
    live = false; // final
    now += 2 * 60_000;
    await k.tick();
    expect(k.kept.has('ESPN')).toBe(true); // the last 10 min step runs out first
    now += 10 * 60_000;
    await k.tick();
    expect(k.kept.has('ESPN')).toBe(false);
  });

  it('live scores: a game on now, broadcast on this channel, that started in this listing', () => {
    const g = (o: Partial<SportGame>): SportGame => ({ id: '1', name: 'LAL @ BOS', start: new Date(T).toISOString(), state: 'in', detail: '2OT 1:12', broadcast: 'ESPN', ...o });
    const end = T + 150 * 60_000;
    expect(stillOnByScores('ESPN', T, end, [g({})])).toBe(true);
    expect(stillOnByScores('ESPN', T, end, [g({ broadcast: undefined, broadcasts: [{ names: ['ABC', 'ESPN'] }] })])).toBe(true);
    expect(stillOnByScores('ESPN', T, end, [g({ state: 'post' })])).toBe(false);
    expect(stillOnByScores('ESPN', T, end, [g({ broadcast: 'TNT' })])).toBe(false);
    expect(stillOnByScores('ESPN', T, end, [g({ start: new Date(end + 30 * 60_000).toISOString() })])).toBe(false); // the next game
    expect(stillOnByScores('NBA TV', T, end, [g({ broadcast: 'NBA TV' })])).toBe(true);
  });

  it('the keeper keeps each pick alive every tick, across profiles without doubling, and lets a finished game go', async () => {
    let now = T;
    const kept: string[] = [];
    const guide: Record<string, LiveChannel[]> = {
      p1: [ch('ESPN', true, [prog('Lakers vs. Celtics', -10, 60)])],
      p2: [ch('espn', true, [prog('Lakers vs. Celtics', -10, 60)])],
    };
    const k = new GameKeeper({ profiles: () => ['p1', 'p2'], guide: async (p) => guide[p]!, keep: async (n) => (kept.push(n), true), now: () => now });
    await k.tick();
    expect(kept).toEqual(['ESPN']);
    expect([...k.kept.keys()]).toEqual(['ESPN']);
    now = T + 95 * 60_000;
    await k.tick();
    expect(k.kept.size).toBe(0);
    expect(kept).toEqual(['ESPN']);
  });

  it('Saved games quality: each pick carries its cap; two profiles on one channel get the higher (unset = best wins)', async () => {
    const calls: [string, number | undefined][] = [];
    const g = (n: string) => [ch(n, true, [prog('Lakers vs. Celtics', -10, 60)])];
    const run = async (caps: Record<string, number | undefined>, guide: Record<string, LiveChannel[]>) => {
      calls.length = 0;
      const k = new GameKeeper({ profiles: () => Object.keys(guide), guide: async (p) => guide[p]!, cap: (p) => caps[p], keep: async (n, c) => (calls.push([n, c]), true), now: () => T });
      await k.tick();
      return calls.slice();
    };
    expect(await run({ p1: 720 }, { p1: g('ESPN') })).toEqual([['ESPN', 720]]);
    expect(await run({ p1: 720, p2: 1080 }, { p1: g('ESPN'), p2: g('ESPN') })).toEqual([['ESPN', 1080]]);
    expect(await run({ p1: 540, p2: undefined }, { p1: g('ESPN'), p2: g('ESPN') })).toEqual([['ESPN', undefined]]);
  });

  it('a game that cannot be kept says why, once per reason, on the last pass (19 Dec: a starred ESPN game was silently not kept)', async () => {
    const logs: string[] = [];
    let why: true | string = 'playlist fetch failed (85.237.89.160, re-stream)';
    const k = new GameKeeper({ profiles: () => ['p1'], guide: async () => [ch('ESPN', true, [prog('Live: College Football', -10, 200, { isSports: true, sportKind: 'event', isPremiere: true })])], keep: async () => why, now: () => T, log: (m) => logs.push(m) });
    await k.tick();
    await k.tick();
    expect(logs.filter((l) => l.includes('could not keep'))).toEqual(['rewind: could not keep ESPN for "Live: College Football": playlist fetch failed (85.237.89.160, re-stream)']);
    expect(k.last).toMatchObject({ at: T, seen: [{ channels: 1, starred: 1 }], picks: ['ESPN: Live: College Football'], failed: { ESPN: why } });
    expect(k.kept.size).toBe(0);
    why = true; // the next pass that works keeps it
    await k.tick();
    expect(k.kept.has('ESPN')).toBe(true);
    expect(k.last?.failed).toEqual({});
  });

  it('a guide read that fails is shown and logged, not swallowed', async () => {
    const logs: string[] = [];
    const k = new GameKeeper({ profiles: () => ['p1'], guide: async () => { throw new Error('Jellyfin 401'); }, keep: async () => true, now: () => T, log: (m) => logs.push(m) });
    await k.tick();
    expect(k.last?.seen).toEqual([{ channels: 0, starred: 0, guideError: 'Jellyfin 401' }]);
    expect(logs).toEqual(['rewind: starred-games guide read failed: Jellyfin 401']);
  });

  it('a step that never answers does not stop the keeper for good (a pass still running made every later pass skip)', async () => {
    vi.useFakeTimers();
    try {
      let hang = true;
      const k = new GameKeeper({ profiles: () => ['p1'], guide: async () => (hang ? new Promise<LiveChannel[]>(() => {}) : [ch('ESPN', true, [prog('Lakers vs. Celtics', -10, 60)])]), keep: async () => true, now: () => T });
      const first = k.tick();
      await vi.advanceTimersByTimeAsync(GameKeeper.STEP_MS + 1);
      await first;
      expect(k.last?.seen[0]?.guideError).toMatch(/took over 90 s/);
      hang = false;
      await k.tick();
      expect(k.kept.has('ESPN')).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it('profiles may come from a promise: a profile whose stars are only Jellyfin favourites is checked too (19 Dec: keeper saw nobody)', async () => {
    const kept: string[] = [];
    const k = new GameKeeper({ profiles: async () => ['jf-user'], guide: async () => [ch('ESPN', true, [prog('Live: College Football', -10, 200, { isSports: true, sportKind: 'event', isPremiere: true })])], keep: async (n) => (kept.push(n), true), now: () => T });
    await k.tick();
    expect(kept).toEqual(['ESPN']);
    expect(k.last?.seen).toEqual([{ channels: 1, starred: 1 }]);
  });
});

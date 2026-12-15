import { describe, expect, it } from 'vitest';
import type { LiveChannel, LiveProgram } from '../../shared/types';
import { gamesToKeep, GameKeeper, isGame } from '../../server/src/live/gamekeep';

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

  it('only starred channels, from 2 min before kickoff to 30 min after the listed end', () => {
    const g = [
      ch('ESPN', true, [prog('SportsCenter', -60, 0, { isSports: true }), prog('Lakers vs. Celtics', 1, 151, { isSports: true })]),
      ch('ESPN2', false, [prog('Duke at UNC', -30, 90)]),
    ];
    expect(gamesToKeep(g, T - 5 * 60_000)).toEqual([]); // 6 min before tip-off: not yet
    expect(gamesToKeep(g, T)).toEqual([{ name: 'ESPN', until: T + 181 * 60_000, title: 'Lakers vs. Celtics' }]); // 1 min before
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
});

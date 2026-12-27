// Slow sports and trailer requests never take all six of a browser's connections (24 Dec 2026: pages hung after opening all leagues).
import { describe, expect, it } from 'vitest';
import { isSlow, Lane } from '../../web/src/data/live/slowLane';

const tick = () => new Promise((r) => setTimeout(r, 0));

describe('the slow lane', () => {
  it('runs four at once; the newest waiting one goes next', async () => {
    const lane = new Lane(4);
    const started: number[] = [];
    const end: (() => void)[] = [];
    const all = Array.from({ length: 8 }, (_, i) => lane.run(() => (started.push(i), new Promise<void>((r) => (end[i] = r)))));
    await tick();
    expect(started).toEqual([0, 1, 2, 3]);
    end[1]!();
    await tick();
    expect(started).toEqual([0, 1, 2, 3, 7]);
    for (const i of [0, 2, 3, 7]) end[i]!();
    await tick();
    expect(started).toEqual([0, 1, 2, 3, 7, 6, 5, 4]);
    for (const i of [4, 5, 6]) end[i]!();
    await Promise.all(all);
  });
  it('a failure gives its place back', async () => {
    const lane = new Lane(1);
    await expect(lane.run(() => Promise.reject(new Error('x')))).rejects.toThrow('x');
    expect(await lane.run(async () => 1)).toBe(1);
  });
  it('holds sports data and trailer checks only: never a page, playback or a press', () => {
    for (const p of ['/api/sports/scoreboard?league=nba', '/api/preview/movie/1/status', '/api/yt/abc/status']) expect(isSlow(p), p).toBe(true);
    for (const p of ['/api/home', '/api/live', '/api/play/1', '/api/title/movie/1', '/api/progress', '/api/sportsx', '/api/sports', '/api/sports?x=1']) expect(isSlow(p), p).toBe(false);
  });
});

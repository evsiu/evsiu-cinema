// The Live page's minute-by-minute marks on starred channels (web/src/components/starredStatus.ts, starredStrip.ts)
import { describe, expect, it, vi } from 'vitest';
import type { LiveChannel } from '../../shared/types';
import { starsDiffer, withStarStatus } from '../../web/src/components/starredStrip';
import { reachable } from '../../server/src/live/egress';

const ch = (id: string, dead?: boolean, favorite = true): LiveChannel => ({ id, name: id, number: '1', logoSeed: id, favorite, programs: [], ...(dead ? { dead } : {}) });

describe('starred status', () => {
  it('changes only the channels whose mark differs, and hands back the same guide when none does', () => {
    const g = [ch('cnn'), ch('espn'), ch('x', false, false)];
    expect(withStarStatus(g, undefined)).toBe(g);
    expect(withStarStatus(g, [{ id: 'cnn', dead: false }, { id: 'espn', dead: false }])).toBe(g);
    const n = withStarStatus(g, [{ id: 'cnn', dead: false }, { id: 'espn', dead: true }]);
    expect(n[1]!.dead).toBe(true);
    expect(n[0]).toBe(g[0]);
    expect(withStarStatus(n, [{ id: 'espn', dead: false }])[1]!.dead).toBe(false);
  });
  it('sees a star made elsewhere or a channel with a new id', () => {
    const g = [ch('cnn'), ch('espn')];
    expect(starsDiffer(g, [{ id: 'espn', dead: false }, { id: 'cnn', dead: false }])).toBe(false);
    expect(starsDiffer(g, [{ id: 'espn2', dead: false }, { id: 'cnn', dead: false }])).toBe(true);
    expect(starsDiffer(g, [{ id: 'cnn', dead: false }])).toBe(true);
  });
});

describe('is the server online', () => {
  it('any of the addresses answering is a yes, kept a minute; a no is asked again each time', async () => {
    let up = false;
    let t = 0;
    const f = vi.fn(async (u: string) => { if (up && u.includes('ipify')) return new Response('1.2.3.4'); throw new Error('no route'); });
    const online = reachable(f as unknown as typeof fetch, 60_000, () => t);
    expect(await online()).toBe(false);
    up = true;
    expect(await online()).toBe(true);
    up = false;
    t = 59_000;
    expect(await online()).toBe(true);
    t = 61_000;
    expect(await online()).toBe(false);
  });
});

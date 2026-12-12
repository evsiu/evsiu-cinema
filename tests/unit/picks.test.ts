import { describe, expect, it } from 'vitest';
import { MAX_PICKS_PER_SEED, pickSeeds, rankPicks, seedWeight, type TasteSeed } from '../../shared/catalog/picks';
import type { RelatedHit } from '../../shared/catalog/related';

const now = Date.UTC(2026, 11, 12);
const seed = (id: number, signal: TasteSeed['signal'] = 'finished', at?: number): TasteSeed => ({ key: `movie:${id}`, kind: 'movie', tmdbId: id, title: `S${id}`, signal, at });
const hit = (id: number, s: number): RelatedHit => ({ c: { key: `movie:${id}`, kind: 'movie', tmdbId: id, title: `T${id}`, hasPoster: true, date: '2020-01-01' }, s });

describe('Picked for you: rankPicks', () => {
  it('a title several of yours point at beats one only one points at', () => {
    const related = new Map([['movie:1', [hit(100, 1), hit(200, 0.9)]], ['movie:2', [hit(200, 1), hit(300, 0.5)]]]);
    const out = rankPicks({ seeds: [seed(1), seed(2)], related, exclude: new Set(), now, max: 10 });
    expect(out.map((p) => p.c.tmdbId)).toEqual([200, 100, 300]);
    expect(out[0]!.score).toBe(1);
  });
  it('never picks your own titles or anything excluded (played / kept)', () => {
    const related = new Map([['movie:1', [hit(2, 1), hit(50, 0.9), hit(60, 0.8)]], ['movie:2', [hit(1, 1)]]]);
    const out = rankPicks({ seeds: [seed(1), seed(2)], related, exclude: new Set(['movie:50']), now, max: 10 });
    expect(out.map((p) => p.c.tmdbId)).toEqual([60]);
  });
  it('one binge cannot fill the row: at most MAX_PICKS_PER_SEED picks led by one title', () => {
    const many = Array.from({ length: 20 }, (_, i) => hit(1000 + i, 1 - i / 40));
    const related = new Map([['movie:1', many], ['movie:2', [hit(9, 0.2)]]]);
    const out = rankPicks({ seeds: [seed(1), seed(2, 'list')], related, exclude: new Set(), now, max: 20 });
    expect(out.filter((p) => p.c.tmdbId! >= 1000)).toHaveLength(MAX_PICKS_PER_SEED);
    expect(out.map((p) => p.c.tmdbId)).toContain(9);
  });
  it('no seeds, or seeds with nothing related: no picks', () => {
    expect(rankPicks({ seeds: [], related: new Map(), exclude: new Set(), now, max: 10 })).toEqual([]);
    expect(rankPicks({ seeds: [seed(1)], related: new Map(), exclude: new Set(), now, max: 10 })).toEqual([]);
  });
  it('deterministic: the same inputs give the same order (ties by key)', () => {
    const related = new Map([['movie:1', [hit(30, 1), hit(20, 1), hit(10, 1)]]]);
    const a = rankPicks({ seeds: [seed(1)], related, exclude: new Set(), now, max: 10 }).map((p) => p.c.tmdbId);
    expect(a).toEqual([10, 20, 30]);
  });
  it('seeds: strongest signal wins per title, older plays count less but never under a quarter', () => {
    const two = pickSeeds([seed(1, 'started'), seed(1, 'favourite')], now);
    expect(two).toHaveLength(1);
    expect(two[0]!.signal).toBe('favourite');
    expect(seedWeight(seed(1, 'finished', now - 365 * 86_400_000), now)).toBeCloseTo(0.5, 5);
    expect(seedWeight(seed(1, 'finished', now - 10 * 365 * 86_400_000), now)).toBe(0.25);
  });
});

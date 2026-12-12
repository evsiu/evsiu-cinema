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

// Edison (12 Dec 2026): Picked for you must be right in every case. The edge cases, from the ledger to the row.
import { ledgerSeeds, rankPicks as rank } from '../../shared/catalog/picks';
describe('Picked for you: edge cases', () => {
  const NOW = Date.UTC(2026, 11, 12);
  const row = (key: string, o: Partial<{ played: boolean; positionSec: number; durationSec: number; title: string }> = {}) => ({
    key, kind: (key.startsWith('movie') ? 'movie' : 'episode') as 'movie' | 'episode', tmdb: key.startsWith('movie') ? Number(key.split(':')[2]) : undefined,
    title: o.title ?? key, played: o.played ?? false, positionSec: o.positionSec ?? 0, durationSec: o.durationSec ?? 3600, updatedAt: NOW - 86_400_000,
  });
  const h = (id: number, s: number, kind: 'movie' | 'tv' = 'movie') => ({ c: { kind, tmdbId: id, title: `t${id}` }, s } as never);

  it('a look or a test play is never a seed, but is never picked back either', () => {
    const { seeds, exclude } = ledgerSeeds([row('movie:tmdb:1', { positionSec: 6 }), row('ep:tmdb:50:s1e1', { positionSec: 5, durationSec: 1500 })], []);
    expect(seeds).toEqual([]);
    expect([...exclude].sort()).toEqual(['movie:1', 'tv:50']);
  });

  it('a show: one episode part-way is a sample (started), two or one finished is watching, three finished is finished', () => {
    const { seeds } = ledgerSeeds([
      row('ep:tmdb:10:s1e1', { positionSec: 900, durationSec: 1500 }),
      row('ep:tmdb:20:s1e1', { positionSec: 900, durationSec: 1500 }), row('ep:tmdb:20:s1e2', { positionSec: 600, durationSec: 1500 }),
      row('ep:tmdb:30:s1e1', { played: true }), row('ep:tmdb:30:s1e2', { played: true }), row('ep:tmdb:30:s1e3', { played: true }),
    ], []);
    expect(Object.fromEntries(seeds.map((s) => [s.key, s.signal]))).toEqual({ 'tv:10': 'started', 'tv:20': 'watching', 'tv:30': 'finished' });
  });

  it('only shows watched: the seeds are shows and picks come from them', () => {
    const { seeds, exclude } = ledgerSeeds([row('ep:tmdb:30:s1e1', { played: true }), row('ep:tmdb:31:s2e4', { played: true })], []);
    expect(seeds.every((s) => s.kind === 'tv')).toBe(true);
    const picks = rank({ seeds, exclude, now: NOW, max: 20, related: new Map([['tv:30', [h(31, 1, 'tv'), h(40, 0.9, 'tv'), h(41, 0.5)]], ['tv:31', [h(40, 1, 'tv')]]]) });
    expect(picks.map((p) => p.c.tmdbId)).toEqual([40, 41]); // 31 is yours; 40 is pointed at by both
  });

  it('My List: kept and watched is a favourite, kept only is a wish; both are excluded', () => {
    const { seeds, exclude } = ledgerSeeds([row('movie:tmdb:7', { played: true })], [{ kind: 'movie', tmdbId: 7, title: 'A' }, { kind: 'show', tmdbId: 8, title: 'B' }, { kind: 'movie', title: 'no id' }]);
    expect(seeds.filter((s) => s.key === 'movie:7').map((s) => s.signal).sort()).toEqual(['favourite', 'finished']);
    expect(seeds.find((s) => s.key === 'tv:8')?.signal).toBe('list');
    expect([...exclude].sort()).toEqual(['movie:7', 'tv:8']);
  });

  it('a single seed gives a short honest row (at most MAX_PICKS_PER_SEED), not padding', () => {
    const many = Array.from({ length: 30 }, (_, i) => h(100 + i, 1 - i / 60));
    const picks = rank({ seeds: [{ key: 'movie:1', kind: 'movie', tmdbId: 1, title: 'x', signal: 'finished', at: NOW }], exclude: new Set(['movie:1']), now: NOW, max: 40, related: new Map([['movie:1', many]]) });
    expect(picks).toHaveLength(MAX_PICKS_PER_SEED);
    expect(picks.map((p) => p.c.tmdbId)).toEqual([100, 101, 102, 103, 104]);
  });

  it('everything related already watched or kept: no picks (the row hides)', () => {
    const seeds = [{ key: 'movie:1', kind: 'movie' as const, tmdbId: 1, title: 'x', signal: 'finished' as const, at: NOW }];
    expect(rank({ seeds, exclude: new Set(['movie:1', 'movie:2', 'tv:3']), now: NOW, max: 40, related: new Map([['movie:1', [h(2, 1), h(3, 0.8, 'tv')]]]) })).toEqual([]);
  });

  it('a strong recent finish outranks an old wish pointing elsewhere', () => {
    const seeds = [
      { key: 'movie:1', kind: 'movie' as const, tmdbId: 1, title: 'x', signal: 'finished' as const, at: NOW - 86_400_000 },
      { key: 'movie:2', kind: 'movie' as const, tmdbId: 2, title: 'y', signal: 'list' as const, at: NOW - 600 * 86_400_000 },
    ];
    const picks = rank({ seeds, exclude: new Set(['movie:1', 'movie:2']), now: NOW, max: 10, related: new Map([['movie:1', [h(10, 1)]], ['movie:2', [h(20, 1)]]]) });
    expect(picks.map((p) => p.c.tmdbId)).toEqual([10, 20]);
  });
});

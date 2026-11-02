import { describe, expect, it } from 'vitest';
import { resolveNext, type EpisodeMeta, type SeasonMeta } from '../../shared/next-episode';

const NOW = Date.parse('2026-11-01T12:00:00Z');
const ep = (n: number, air = '2026-01-01'): EpisodeMeta => ({ episodeNumber: n, airDate: air, name: `E${n}` });
const make = (data: Record<number, EpisodeMeta[]>) => {
  const seasons: SeasonMeta[] = Object.keys(data).map((k) => ({ seasonNumber: Number(k), episodeCount: data[Number(k)]!.length }));
  return { seasons, load: async (n: number) => data[n] ?? null };
};

describe('resolveNext', () => {
  it('the next episode of the same season', async () => {
    const d = make({ 1: [ep(1), ep(2), ep(3)] });
    expect(await resolveNext({ season: 1, episode: 1 }, d.seasons, d.load, NOW)).toMatchObject({ kind: 'episode', season: 1, episode: 2 });
  });
  it('rolls over to the first episode of the next season', async () => {
    const d = make({ 1: [ep(1), ep(2)], 2: [ep(1), ep(2)] });
    expect(await resolveNext({ season: 1, episode: 2 }, d.seasons, d.load, NOW)).toMatchObject({ kind: 'episode', season: 2, episode: 1 });
  });
  it('the last episode of the last season is the finale: nothing is prepared', async () => {
    const d = make({ 1: [ep(1), ep(2)] });
    expect(await resolveNext({ season: 1, episode: 2 }, d.seasons, d.load, NOW)).toEqual({ kind: 'finale' });
  });
  it('an episode that has not aired (or has no date) is not prepared', async () => {
    const d = make({ 1: [ep(1), ep(2, '2026-12-25')] });
    expect(await resolveNext({ season: 1, episode: 1 }, d.seasons, d.load, NOW)).toMatchObject({ kind: 'unaired', episode: 2 });
    const e = make({ 1: [ep(1), { episodeNumber: 2, airDate: null }] });
    expect(await resolveNext({ season: 1, episode: 1 }, e.seasons, e.load, NOW)).toMatchObject({ kind: 'unaired' });
  });
  it('a new season that is announced but has no episodes listed yet: nothing, and nothing after it', async () => {
    const seasons = [{ seasonNumber: 1, episodeCount: 2 }, { seasonNumber: 2 }];
    const r = await resolveNext({ season: 1, episode: 2 }, seasons, async (n) => (n === 1 ? [ep(1), ep(2)] : []), NOW);
    expect(r).toEqual({ kind: 'unaired', season: 2, episode: 1 });
  });
  it('season 0 (specials) is never a next; after a special the caller keeps the library’s own order', async () => {
    const d = make({ 0: [ep(1)], 1: [ep(1)] });
    expect(await resolveNext({ season: 1, episode: 1 }, d.seasons.filter((s) => s.seasonNumber > 0), d.load, NOW)).toEqual({ kind: 'finale' });
    expect(await resolveNext({ season: 0, episode: 1 }, d.seasons, d.load, NOW)).toEqual({ kind: 'special' });
  });
  it('skips a gap in TMDB numbering but never an episode TMDB lists', async () => {
    const d = make({ 1: [ep(1), ep(2), ep(4)] });
    expect(await resolveNext({ season: 1, episode: 2 }, d.seasons, d.load, NOW)).toMatchObject({ episode: 4 });
  });
  it('skips a later season with zero episodes', async () => {
    const seasons = [{ seasonNumber: 1, episodeCount: 1 }, { seasonNumber: 2, episodeCount: 0 }, { seasonNumber: 3, episodeCount: 2 }];
    const r = await resolveNext({ season: 1, episode: 1 }, seasons, async (n) => (n === 1 ? [ep(1)] : n === 3 ? [ep(1), ep(2)] : []), NOW);
    expect(r).toMatchObject({ kind: 'episode', season: 3, episode: 1 });
  });
  it('no data (TMDB unreachable) is null, not a guess', async () => {
    expect(await resolveNext({ season: 1, episode: 1 }, [{ seasonNumber: 1 }], async () => null, NOW)).toBeNull();
  });
});

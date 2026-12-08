import { describe, expect, it, vi } from 'vitest';
import { Prewarmer, PREWARM_TTL_MS, nextPrewarmDue } from '../../shared/prewarm';
import { SwrCache } from '../../shared/swr';
import { upNextRow } from '../../shared/upnext';
import { LocalIndex } from '../../shared/search/local-index';
import { T } from './fixtures';

describe('Prewarmer', () => {
  it('dedupes per title/season/episode within 48 h', () => {
    let now = 0;
    const send = vi.fn();
    const p = new Prewarmer(send, { now: () => now });
    expect(p.request('m1', 'title-open')).toBe('sent');
    expect(p.request('m1', 'play-focus')).toBe('duplicate');
    expect(p.request('s1', 'next-episode', { season: 2 })).toBe('sent');
    expect(p.request('s1', 'next-episode', { season: 3 })).toBe('sent');
    now = PREWARM_TTL_MS + 1;
    expect(p.request('m1', 'title-open')).toBe('sent');
    expect(send).toHaveBeenCalledTimes(4);
    expect(send).toHaveBeenNthCalledWith(2, 's1', { season: 2, reason: 'next-episode' });
  });
  it('rate-limits bursts (token bucket) and refills over time', () => {
    let now = 0;
    const p = new Prewarmer(() => {}, { now: () => now, burst: 3, perMinute: 6 });
    const r = ['a', 'b', 'c', 'd', 'e'].map((id) => p.request(id, 'title-open'));
    expect(r).toEqual(['sent', 'sent', 'sent', 'rate-limited', 'rate-limited']);
    now = 10_000; // +1 token
    expect(p.request('d', 'title-open')).toBe('sent');
    expect(p.request('e', 'title-open')).toBe('rate-limited');
  });
  it('honours the setting toggle and retries after a failed send', async () => {
    let on = false;
    const send = vi.fn().mockRejectedValueOnce(new Error('seerr down')).mockResolvedValue(undefined);
    const p = new Prewarmer(send, { enabled: () => on });
    expect(p.request('m1', 'title-open')).toBe('disabled');
    on = true;
    expect(p.request('m1', 'title-open')).toBe('sent');
    await new Promise((r) => setTimeout(r, 0));
    expect(p.request('m1', 'title-open')).toBe('sent'); // failure cleared the dedupe entry
  });
});

describe('SwrCache', () => {
  it('fresh → hit, stale → stale value + background refresh, miss → shared in-flight load', async () => {
    let now = 0;
    const c = new SwrCache(() => now);
    let n = 0;
    const load = vi.fn(async () => ++n);
    const [a, b] = await Promise.all([c.get('k', 1000, load), c.get('k', 1000, load)]);
    expect([a, b]).toEqual([1, 1]);
    expect(load).toHaveBeenCalledTimes(1);
    now = 500;
    expect(await c.get('k', 1000, load)).toBe(1);
    now = 1500;
    expect(await c.get('k', 1000, load)).toBe(1); // stale served immediately
    await new Promise((r) => setTimeout(r, 0));
    expect(await c.get('k', 1000, load)).toBe(2); // refreshed in background
    expect(c.hits).toBe(2);
    expect(c.stale).toBe(1);
    expect(await c.get('nocache', 0, load)).toBe(3); // ttl 0 always loads (Jellyfin resume)
  });
});

describe('Up Next', () => {
  it('Continue Watching: in-progress films and shows, then next episodes; My List and new arrivals stay out (their own rows); deduped', () => {
    const ep = { id: 'e4', showId: 's1', season: 1, number: 4, title: 'x', overview: '', runtimeMin: 50, still: T.lowtide.poster, availability: { state: 'ready' as const } };
    const r = upNextRow({
      inProgress: [{ title: T.meridian, progress: 0.4, lastPlayed: '2026-10-12' }, { title: T.vector, progress: 0.99, lastPlayed: '2026-10-13' }],
      nextEpisodes: [{ title: T.lowtide, episode: ep }],
    })!;
    expect(r.title).toBe('Continue Watching');
    expect(r.items.map((i) => [i.title.id, i.caption])).toEqual([['m1', 'Resume'], ['s1', 'Next · S1 · E4']]);
    expect(upNextRow({ inProgress: [], nextEpisodes: [] })).toBeNull();
  });

  it('a long film stopped a minute in is in Continue Watching (under 5 % of its length), a few seconds in is not', () => {
    const r = upNextRow({
      inProgress: [
        { title: T.meridian, progress: 78 / 10462, positionSec: 78, lastPlayed: '2026-12-08T11:12:00Z' },
        { title: T.vector, progress: 20 / 10462, positionSec: 20, lastPlayed: '2026-12-08T11:13:00Z' },
      ],
      nextEpisodes: [],
    })!;
    expect(r.items.map((i) => [i.title.id, i.caption])).toEqual([['m1', 'Resume']]);
  });

  it('an episode that came out in the last three weeks is tagged New, but the order is by the most recent play, not by freshness', () => {
    const mk = (id: string, airDate?: string) => ({ id, showId: 's', season: 2, number: 5, title: 'x', overview: '', runtimeMin: 50, still: T.lowtide.poster, availability: { state: 'ondemand' as const }, airDate });
    const day = new Date(Date.now() - 2 * 86_400_000).toISOString();
    const old = new Date(Date.now() - 90 * 86_400_000).toISOString();
    const r = upNextRow({ inProgress: [], nextEpisodes: [{ title: T.vector, episode: mk('a', old), lastPlayed: '2026-11-04T10:00:00Z' }, { title: T.lowtide, episode: mk('b', day), lastPlayed: '2026-11-01T10:00:00Z' }] })!;
    expect(r.items.map((i) => i.caption)).toEqual(['Next · S2 · E5', 'New · S2 · E5']);
  });
});

describe('LocalIndex typeahead', () => {
  const idx = new LocalIndex([
    { id: 's2', label: 'Paper Lanterns', kind: 'show', weight: 810, ready: true },
    { id: 'p', label: 'Priya Venkataraman', kind: 'person' },
    { id: 'm1', label: 'The Long Meridian', kind: 'movie', weight: 980, ready: true },
    { id: 'm9', label: 'Meridian: First Light', kind: 'movie', weight: 360 },
  ]);
  it('prefix-matches any word, all query words must match, ranks label-prefix first', () => {
    expect(idx.query('pap').map((e) => e.id)).toEqual(['s2']);
    expect(idx.query('meri').map((e) => e.id)).toEqual(['m9', 'm1']);
    expect(idx.query('long meri').map((e) => e.id)).toEqual(['m1']);
    expect(idx.query('venka').map((e) => e.id)).toEqual(['p']);
    expect(idx.query('zzz')).toEqual([]);
  });
  it('tolerates one typo in longer words', () => {
    expect(idx.query('lantren').map((e) => e.id)).toEqual(['s2']);
    expect(idx.query('papre').map((e) => e.id)).toEqual(['s2']);
  });
  it('answers in well under 50 ms over 5,000 entries', () => {
    const big = new LocalIndex(Array.from({ length: 5000 }, (_, i) => ({ id: `x${i}`, label: `Title Number ${i} Of The Library`, kind: 'movie' as const })));
    const t0 = performance.now();
    for (let i = 0; i < 20; i++) big.query(`title num ${i}`);
    expect((performance.now() - t0) / 20).toBeLessThan(50);
  });
});

describe('nextPrewarmDue (the next episode is requested early, not at 50 %)', () => {
  it('fires 90 s into a normal episode, or at half of a very short one', () => {
    expect(nextPrewarmDue(89, 3000)).toBe(false);
    expect(nextPrewarmDue(90, 3000)).toBe(true);
    expect(nextPrewarmDue(1500, 3000)).toBe(true); // well past it
    expect(nextPrewarmDue(29, 60)).toBe(false);
    expect(nextPrewarmDue(30, 60)).toBe(true);
    expect(nextPrewarmDue(0, 0)).toBe(false); // duration unknown yet
  });
});

describe('Up Next shows a show once (round 15)', () => {
  const mk = (id: string, title: string, extra: object = {}) => ({ ...T.lowtide, id, title, ...extra });
  const ep = (title: string) => ({ id: 'e', showId: 's', season: 1, number: 2, title, overview: '', runtimeMin: 25, still: T.lowtide.poster, availability: { state: 'ready' as const } });
  it('keeps the Jellyfin entry when the watch history names the same show with another id', () => {
    const r = upNextRow({
      inProgress: [],
      nextEpisodes: [
        { title: mk('jf-9', 'Avatar: Seven Havens'), episode: ep('Into the Storm') },
        { title: mk('tmdb-tv-5', 'Avatar: Seven Havens', { tmdbId: 5 }), episode: ep('Episode 2') },
      ]
    })!;
    expect(r.items.map((i) => i.episode?.title)).toEqual(['Into the Storm']);
  });
  it('matches by TMDB id when the names differ, and keeps different shows apart', () => {
    const r = upNextRow({
      inProgress: [{ title: mk('jf-1', 'Shogun', { tmdbId: 7 }), progress: 0.3, lastPlayed: '2026-10-12' }],
      nextEpisodes: [{ title: mk('tmdb-tv-7', 'Shōgun', { tmdbId: 7 }), episode: ep('x') }, { title: mk('jf-2', 'Another Show'), episode: ep('y') }]
    })!;
    expect(r.items.map((i) => i.title.id)).toEqual(['jf-1', 'jf-2']);
  });
});

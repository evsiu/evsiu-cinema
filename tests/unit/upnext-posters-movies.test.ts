import { describe, expect, it } from 'vitest';
import { upNextRow } from '../../shared/upnext';
import type { Episode, TitleSummary } from '../../shared/types';

const t = (id: string, title: string, o: Partial<TitleSummary> = {}): TitleSummary => ({
  id, title, kind: 'show', year: 2020, genres: [], poster: { kind: 'proc', seed: id, label: title, variant: 'poster' }, backdrop: { kind: 'proc', seed: id, label: title, variant: 'backdrop' },
  availability: { state: 'ready' }, ...o,
} as TitleSummary);
const ep = (n: number): Episode => ({ id: `e${n}`, showId: 's', season: 1, number: n, title: `E${n}`, overview: '', runtimeMin: 30, availability: { state: 'ready' } } as Episode);

describe('Up Next', () => {
  it('a show listed by two sources keeps the real poster of either', () => {
    const stub = t('jf-1', 'Curb Your Enthusiasm');
    const real = t('tmdb-tv-4', 'Curb Your Enthusiasm', { poster: { kind: 'url', url: '/p.jpg' }, tmdbId: 4 } as Partial<TitleSummary>);
    const row = upNextRow({ inProgress: [], nextEpisodes: [{ title: stub, episode: ep(2) }, { title: real, episode: ep(2) }], readyRequests: [], myList: [] })!;
    expect(row.items).toHaveLength(1);
    expect(row.items[0]!.title.id).toBe('jf-1');
    expect(row.items[0]!.title.poster).toEqual({ kind: 'url', url: '/p.jpg' });
  });
  it('lists the next film of a series and every show (more than 20)', () => {
    const shows = Array.from({ length: 30 }, (_, k) => ({ title: t(`s${k}`, `Show ${k}`), episode: ep(2) }));
    const row = upNextRow({ inProgress: [], nextEpisodes: shows, nextMovies: [{ title: t('m1', 'Sequel', { kind: 'movie' } as Partial<TitleSummary>), collection: 'The Saga' }], readyRequests: [], myList: [] })!;
    expect(row.items.length).toBe(31);
    expect(row.items.find((i) => i.title.id === 'm1')!.caption).toBe('Next in The Saga');
  });
});

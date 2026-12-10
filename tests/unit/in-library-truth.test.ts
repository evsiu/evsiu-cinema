import { describe, expect, it } from 'vitest';
import { fromSeerr } from '../../server/src/catalog/map';
import { TmdbIndex } from '../../server/src/catalog/tmdbindex';
import type { SeerrMovieResult, SeerrTvResult } from '../../server/src/upstream/seerr';

// "In your library" follows the library index (Jellyfin minus ghosts and missing files), never Seerr's lagging record
const movie = (status?: number, jf?: string) => ({ id: 666277, mediaType: 'movie', title: 'Past Lives', releaseDate: '2023-06-02', genreIds: [18], overview: '', mediaInfo: status ? { status, jellyfinMediaId: jf } : undefined }) as unknown as SeerrMovieResult;
const show = (status?: number, jf?: string) => ({ id: 95396, mediaType: 'tv', name: 'Severance', firstAirDate: '2022-02-17', genreIds: [18], overview: '', mediaInfo: status ? { status, jellyfinMediaId: jf } : undefined }) as unknown as SeerrTvResult;

describe('in your library = the library index', () => {
  it('on the NAS when the index holds it', () => {
    const idx = new TmdbIndex(new Map([['movie:666277', [{ id: 'jf1' }]]]));
    const t = fromSeerr(movie(5, 'jf1'), idx.lib('movie:666277'));
    expect(t.availability.state).toBe('ready');
    expect(t.jellyfinId).toBe('jf1');
  });
  it('Seerr still says available after the title left the NAS: on demand, no stale Jellyfin id', () => {
    const idx = new TmdbIndex(new Map());
    const t = fromSeerr(movie(5, 'gone'), idx.lib('movie:666277'));
    expect(t.availability).toEqual({ state: 'ondemand' });
    expect(t.jellyfinId).toBeUndefined();
  });
  it('a partly-available show the index does not hold is on demand too', () => {
    const t = fromSeerr(show(4, 'gone'), new TmdbIndex(new Map()).lib('tv:95396'));
    expect(t.availability).toEqual({ state: 'ondemand' });
  });
  it('a title being fetched keeps its progress when the index does not hold it yet', () => {
    const t = fromSeerr(movie(3), new TmdbIndex(new Map()).lib('movie:666277'));
    expect(t.availability.state).toBe('preparing');
  });
  it('without an index read, Seerr\'s record is still the best guess', () => {
    expect(fromSeerr(movie(5, 'jf1'), undefined).availability.state).toBe('ready');
  });
});

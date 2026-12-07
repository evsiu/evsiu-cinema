import { describe, expect, it } from 'vitest';
import { ArrTruth } from '../../server/src/arr/arrtruth';

const idx = (movies: Map<number, 'active' | 'stopped'>) => ({ at: Date.now(), movies, shows: null, movieFiles: null, showFiles: null }) as never;
const t = new ArrTruth({});
const adding = { state: 'preparing' as const, progress: 0.95, note: 'Adding to library' };

describe('Seerr "available" that the arr no longer backs', () => {
  it('becomes Get again once Radarr/Sonarr was cleared (the arr does not know the title)', () => {
    expect(t.correct(idx(new Map()), 'movie', 7, adding)).toEqual({ state: 'ondemand' });
  });
  it('stays "Adding to library" while the arr still holds it', () => {
    expect(t.correct(idx(new Map([[7, 'active']])), 'movie', 7, adding)).toEqual(adding);
  });
  it('keeps Seerr\'s word when the arr is not configured', () => {
    expect(t.correct(null, 'movie', 7, adding)).toEqual(adding);
  });
});

// The person page reads TMDB's combined_credits directly (Seerr drops first_credit_air_date). Shapes are TMDB's real ones.
import { describe, expect, it } from 'vitest';
import { mapTmdbCredit, tmdbCombinedCredits } from '../../server/src/upstream/tmdb-credits';

describe('TMDB combined_credits', () => {
  it('maps a TV cast credit with the person\'s own first episode date', () => {
    const c = mapTmdbCredit({ id: 27023, media_type: 'tv', name: 'The Oscars', first_air_date: '1953-03-19', first_credit_air_date: '2026-03-15', character: 'Self - Presenter', episode_count: 1, genre_ids: [], poster_path: '/p.jpg' });
    expect(c).toMatchObject({ id: 27023, mediaType: 'tv', name: 'The Oscars', firstAirDate: '1953-03-19', firstCreditAirDate: '2026-03-15', character: 'Self - Presenter', episodeCount: 1, posterPath: '/p.jpg' });
  });
  it('keeps crew jobs and drops anything that is not a movie or show', () => {
    expect(mapTmdbCredit({ id: 1, media_type: 'movie', title: 'Possession', release_date: '2027-06-09', job: 'Producer', department: 'Production' })).toMatchObject({ job: 'Producer', department: 'Production', releaseDate: '2027-06-09' });
    expect(mapTmdbCredit({ id: 2, media_type: 'person' })).toBeNull();
  });
  it('fetches with the read token and leaves adult titles out', async () => {
    let auth = '';
    const fake = (async (_url: string, init?: RequestInit) => {
      auth = (init?.headers as Record<string, string>).Authorization;
      return new Response(JSON.stringify({ cast: [{ id: 1, media_type: 'movie', title: 'A' }, { id: 2, media_type: 'movie', title: 'B', adult: true }], crew: [] }), { status: 200 });
    }) as typeof fetch;
    const r = await tmdbCombinedCredits('https://api.example/3', 'tok', 11288, fake);
    expect(auth).toBe('Bearer tok');
    expect(r.cast.map((c) => c.title)).toEqual(['A']);
  });
  it('an error answer throws (the page then falls back to Seerr)', async () => {
    const fake = (async () => new Response('no', { status: 401 })) as typeof fetch;
    await expect(tmdbCombinedCredits('https://api.example/3', 'bad', 1, fake)).rejects.toThrow('401');
  });
});

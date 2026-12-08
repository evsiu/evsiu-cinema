import { describe, expect, it } from 'vitest';
import { StateDb } from '../../server/src/state';
import { TmdbLogos, pickLogo, pickLatinLogo } from '../../server/src/images/logos';

describe('pickLogo', () => {
  it('prefers English, then the most-voted, then the widest; rejects non-English-only art', () => {
    expect(pickLogo([{ file_path: '/a.png', iso_639_1: 'ja', vote_count: 9 }, { file_path: '/b.png', iso_639_1: 'en', vote_count: 1, width: 500 }, { file_path: '/c.png', iso_639_1: 'en', vote_count: 5, width: 300 }])).toBe('/c.png');
    expect(pickLogo([{ file_path: '/n.png', iso_639_1: null }, { file_path: '/j.png', iso_639_1: 'ja', vote_count: 50 }])).toBe('/n.png');
    expect(pickLogo([{ file_path: '/j.png', iso_639_1: 'ja' }])).toBeUndefined();
    expect(pickLogo([{ file_path: '/x.svg', iso_639_1: 'en' }, { file_path: '/y.png', iso_639_1: 'en' }])).toBe('/y.png');
    expect(pickLogo([{ file_path: '../evil.png', iso_639_1: 'en' }])).toBeUndefined();
    expect(pickLogo(undefined)).toBeUndefined();
  });
});

describe('TmdbLogos', () => {
  const mk = (handler: (url: string) => Response | Promise<Response>, token: string | null = 't') => {
    const state = new StateDb(':memory:');
    const calls: string[] = [];
    const f = (async (u: string) => { calls.push(u); return handler(u); }) as unknown as typeof fetch;
    return { logos: new TmdbLogos(state, token ?? undefined, 'http://tmdb.test/3', f), calls, state };
  };
  const json = (o: unknown) => new Response(JSON.stringify(o), { status: 200 });

  it('is silent without a token (no lookups, no logo)', async () => {
    const { logos, calls } = mk(() => json({}), null);
    expect(logos.peek('tmdb-movie-1')).toBeUndefined();
    await logos.warm(['tmdb-movie-1'], 50);
    expect(calls).toEqual([]);
  });
  it('a miss queues one lookup; the next peek carries the proxied logo; only the file name is stored', async () => {
    const { logos, calls, state } = mk(() => json({ logos: [{ file_path: '/abc.png', iso_639_1: 'en', vote_count: 3 }] }));
    expect(logos.peek('tmdb-tv-82452')).toBeUndefined();
    await logos.warm(['tmdb-tv-82452'], 1500);
    expect(calls).toHaveLength(1);
    expect(calls[0]).toContain('/tv/82452/images?include_image_language=en,null');
    const l = logos.peek('tmdb-tv-82452');
    expect(l).toMatchObject({ kind: 'url' });
    expect((l as { url: string }).url).toBe(`/api/img?src=${encodeURIComponent('tmdb:w500:/abc.png')}`);
    expect(state.kvAll('logo')).toEqual([expect.objectContaining({ key: 'tv:82452', value: '/abc.png' })]);
    logos.peek('tmdb-tv-82452');
    expect(calls).toHaveLength(1); // cached
  });
  it('remembers "no logo" (404) and does not ask again; a 429 is retried later, not cached', async () => {
    let status = 404;
    const { logos, calls } = mk(() => new Response('{}', { status }));
    await logos.warm(['tmdb-movie-5'], 800);
    expect(logos.peek('tmdb-movie-5')).toBeUndefined();
    expect(calls).toHaveLength(1);
    status = 429;
    await logos.warm(['tmdb-movie-6'], 300);
    logos.peek('tmdb-movie-6');
    await new Promise((r) => setTimeout(r, 120));
    expect(calls.length).toBeGreaterThanOrEqual(2); // asked again, nothing cached
  });
  it('ignores ids that are not TMDB titles', () => {
    const { logos, calls } = mk(() => json({}));
    expect(logos.peek('jf-abc')).toBeUndefined();
    expect(calls).toEqual([]);
  });

  it('a wrong company id falls back to the name search: the house itself, never a look-alike; networks never search', async () => {
    const { logos, calls } = mk((u) => {
      if (u.includes('/company/9')) return json({ name: 'Somebody Else', logo_path: '/x.png' });
      if (u.includes('/search/company')) return json({ results: [{ name: 'Neon Park', logo_path: '/park.png' }, { name: 'NEON', logo_path: '/neon.png' }, { name: 'Neon Rated', logo_path: null }] });
      return new Response('{}', { status: 404 });
    });
    await logos.resolveBrands([{ kind: 'company', id: 9, match: 'neon' }], 1500);
    expect(calls.some((c) => c.includes('/search/company?query=neon'))).toBe(true);
    expect(logos.brandLogo('company', 9)).toBe('/neon.png');
    const n = mk(() => json({ name: 'Other', logo_path: '/o.png' }));
    await n.logos.resolveBrands([{ kind: 'network', id: 9, match: 'fx' }], 1500);
    expect(n.calls.some((c) => c.includes('/search/'))).toBe(false);
    expect(n.logos.brandLogo('network', 9)).toBeUndefined();
  });
});

describe('pickLatinLogo (nothing in English)', () => {
  it('takes the most-voted Latin-script wordmark, never CJK', () => {
    expect(pickLatinLogo([{ file_path: '/j.png', iso_639_1: 'ja', vote_count: 50 }, { file_path: '/f.png', iso_639_1: 'fr', vote_count: 3 }, { file_path: '/s.png', iso_639_1: 'es', vote_count: 1 }])).toBe('/f.png');
    expect(pickLatinLogo([{ file_path: '/j.png', iso_639_1: 'ja', vote_count: 50 }])).toBeUndefined();
  });
});

describe('logos for every slide', () => {
  it('a whole hero of cold titles resolves within one warm, and a language-less / other-language-only title gets the Latin fallback', async () => {
    const state = new StateDb(':memory:');
    const f = (async (u: string) => {
      const withFilter = u.includes('include_image_language');
      if (/\/movie\/5\//.test(u)) return new Response(JSON.stringify({ logos: withFilter ? [] : [{ file_path: '/fr5.png', iso_639_1: 'fr', vote_count: 2 }] }), { status: 200 });
      await new Promise((r) => setTimeout(r, 60));
      return new Response(JSON.stringify({ logos: [{ file_path: `/l${u.split('/').slice(-2)[0]}.png`, iso_639_1: 'en', vote_count: 1 }] }), { status: 200 });
    }) as unknown as typeof fetch;
    const logos = new TmdbLogos(state, 't', 'http://tmdb.test/3', f);
    const ids = ['tmdb-movie-1', 'tmdb-movie-2', 'tmdb-tv-3', 'tmdb-movie-4', 'tmdb-movie-5'];
    await logos.warm(ids, 2500);
    for (const id of ids) expect(logos.peek(id), id).toMatchObject({ kind: 'url' });
  });
});

describe('league logo table (checked against ESPN, 6 Nov 2026)', () => {
  it('PGA uses ESPN\'s pgatour mark (leagues/500/pga.png is a 404)', async () => {
    const { leagueLogoRef, logoUpstream } = await import('../../shared/sports-art');
    expect(logoUpstream(leagueLogoRef('pga')!)).toBe('https://a.espncdn.com/i/teamlogos/leagues/500/pgatour.png');
  });
  it('leagues ESPN has no logo for draw the wordmark instead of asking for a 404', async () => {
    const { leagueLogoRef } = await import('../../shared/sports-art');
    for (const id of ['college-football', 'mens-college-basketball', 'womens-college-basketball', 'atp', 'wta', 'nascar-premier', 'irl']) expect(leagueLogoRef(id)).toBeUndefined();
  });
});

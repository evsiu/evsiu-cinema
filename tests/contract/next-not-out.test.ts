// Caught up on a show whose next episode is not out yet: every Play agrees on it, and never starts it or an old episode (30 Dec 2026).
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { HomeData, TitleDetail, TitleSummary } from '../../shared/types';
import * as J from '../fixtures/jellyfin';
import { resumeApp } from './resume-app';

const day = (n: number) => new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10);
const season = (n: number, dates: string[]) => ({ id: 7000 + n, seasonNumber: n, name: `Season ${n}`, airDate: dates[0], episodes: dates.map((airDate, i) => ({ id: n * 100 + i, seasonNumber: n, episodeNumber: i + 1, name: `Part ${i + 1}`, overview: '', airDate, stillPath: null })) });
const AWAY = 970005; // not in the library
const HERE = 900101; // three episodes in the library
const over = {
  [`/api/v1/tv/${AWAY}/season/1`]: season(1, [day(-400), day(-393), day(-386), day(-379)]),
  [`/api/v1/tv/${AWAY}/season/2`]: season(2, [day(-14), day(-7), day(3), day(10)]),
  [`/api/v1/tv/${HERE}/season/1`]: season(1, [day(-30), day(-20), day(-10), day(4), day(11), day(18)]),
};

let A: Awaited<ReturnType<typeof resumeApp>>;
beforeAll(async () => {
  A = await resumeApp({ seerrOverrides: over });
  // the real Jellyfin has no Next Up for a show with everything watched
  (A.catalog as unknown as { jf: { nextUp: () => Promise<unknown[]> } }).jf.nextUp = async () => [];
});
afterAll(() => A?.close());

const get = async <T>(url: string) => (await A.app.inject({ method: 'GET', url, headers: A.headers })).json() as T;
const nextOf = async (tmdb: number) => {
  const d = await get<TitleDetail>(`/api/title/show/tmdb-tv-${tmdb}`);
  return d.seasons?.flatMap((s) => s.episodes).find((e) => e.id === d.nextEpisodeId);
};
const watched = (tmdb: number, s: number, e: number, at = Date.now()) => A.catalog.state.ledger.record(J.IDS.edison, { key: `ep:tmdb:${tmdb}:s${s}e${e}`, kind: 'episode', tmdb, season: s, episode: e, played: true, explicit: true, at, source: 'manual' });
type Banner = { withNextOut(s: unknown, v: { hero: TitleSummary[] }): Promise<{ hero: TitleSummary[] }> };
const banner = async (tmdb: number, old: Partial<TitleSummary> = {}) => {
  const c = A.catalog as unknown as Banner & { sessions: Map<string, unknown> };
  const t = { id: `tmdb-tv-${tmdb}`, kind: 'show', tmdbId: tmdb, ...old } as TitleSummary;
  return (await c.withNextOut([...c.sessions.values()][0], { hero: [t] })).hero[0].nextOut;
};

describe('the next episode is not out yet', () => {
  it('nothing watched: Play starts the show, the banner says nothing', async () => {
    expect(await nextOf(AWAY)).toMatchObject({ season: 1, number: 1 });
    expect(await banner(AWAY)).toBeUndefined();
  });

  it('a show not in the library: the page and the banner wait for the same episode', async () => {
    watched(AWAY, 2, 2);
    expect(await nextOf(AWAY)).toMatchObject({ season: 2, number: 3, unreleased: { until: day(3) } });
    expect(await banner(AWAY)).toMatchObject({ season: 2, number: 3, unreleased: { until: day(3) } });
  });

  it('a show in the library: the same, and Play never starts the oldest episode instead', async () => {
    watched(HERE, 1, 3);
    expect(await nextOf(HERE)).toMatchObject({ season: 1, number: 4, unreleased: { until: day(4) } });
    expect(await banner(HERE)).toMatchObject({ season: 1, number: 4 });
    const r = await A.app.inject({ method: 'POST', url: `/api/play/tmdb-tv-${HERE}`, headers: A.headers, payload: {} });
    expect(r.statusCode).toBe(409);
    expect(r.body).toContain('not_released');
  });

  it('an episode picked by hand still plays', async () => {
    expect((await A.play(`tmdb-tv-${HERE}`, { episodeId: `jfep-${J.IDS.ep1}` })).itemId).toBe(J.IDS.ep1);
  });

  it('an earlier episode finished last: the one after it plays, and the banner drops an old answer', async () => {
    watched(HERE, 1, 1, Date.now() + 1000);
    expect(await nextOf(HERE)).toMatchObject({ season: 1, number: 2 });
    expect(await banner(HERE, { nextOut: { season: 1, number: 4, unreleased: { label: 'x', until: day(4) } } })).toBeUndefined();
    expect((await A.play(`tmdb-tv-${HERE}`)).itemId).toBe(J.IDS.ep2);
  });

  it('a finished show starts again from the beginning', async () => {
    watched(AWAY, 2, 4, Date.now() + 2000);
    expect(await nextOf(AWAY)).toMatchObject({ season: 1, number: 1 });
    expect(await banner(AWAY)).toBeUndefined();
  });

  it('Home still answers with its banner', async () => {
    expect(Array.isArray((await get<HomeData>('/api/home')).hero)).toBe(true);
  });
});

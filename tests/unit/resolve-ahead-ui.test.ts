// Batch 16 · resolve-ahead is called by the UI: the title page, Home's Up Next / Continue / My List and the Prepare screen ask the source
// (once per item per 10 minutes) for what is about to be played and is not on the NAS. Nothing here fetches anything.
import { beforeEach, describe, expect, it } from 'vitest';
import type { CinemaSource, Row, TitleDetail } from '../../shared/types';
import { ResolveMemo, rowTargets, titleTarget } from '../../shared/resolve-ahead';
import { PAGE_DWELL_MS, dwellFetchTitle, resetResolveMemo, resolveEpisodeAhead, resolveItemAhead, resolvePlayFocus, resolveRowsAhead, resolveTitleAhead } from '../../web/src/data/resolve';

const ep = (id: string, state: 'ready' | 'ondemand' | 'preparing' = 'ondemand', extra: object = {}) => ({ id, showId: 's', season: 1, number: 2, title: 'x', overview: '', runtimeMin: 40, availability: { state }, ...extra });
const summary = (id: string, kind: 'movie' | 'show', state: 'ready' | 'ondemand' | 'preparing' = 'ondemand', extra: object = {}) => ({ id, kind, title: id, availability: { state }, ...extra });
const movie = (state: 'ready' | 'ondemand' | 'preparing' = 'ondemand', extra: object = {}) => summary('tmdb-1', 'movie', state, extra) as unknown as TitleDetail;
const show = (e: ReturnType<typeof ep>): TitleDetail => ({ ...summary('tmdb-2', 'show', 'ondemand'), nextEpisodeId: e.id, seasons: [{ number: 1, name: 'S1', availability: { state: 'partial' }, episodes: [e] }] }) as unknown as TitleDetail;

function fakeSource() {
  const calls: unknown[][] = [];
  const source = { resolveAhead: (...a: unknown[]) => void calls.push(a) } as unknown as CinemaSource;
  return { source, calls };
}

beforeEach(() => resetResolveMemo());

describe('what is worth resolving', () => {
  it('a film that is on demand: yes; on the NAS, being fetched, unreleased or library-only: no', () => {
    expect(titleTarget(movie())).toEqual({ titleId: 'tmdb-1', reason: 'title-open' });
    expect(titleTarget(movie('ready'))).toBeNull();
    expect(titleTarget(movie('preparing'))).toBeNull();
    expect(titleTarget(movie('ondemand', { unreleased: { label: 'Not released yet' } }))).toBeNull();
    expect(titleTarget({ ...movie(), id: 'jf-abc' } as TitleDetail)).toBeNull();
  });

  it('a show: the next episode when it is not on the NAS; never the show, never a ready episode', () => {
    expect(titleTarget(show(ep('tmdbep-2-1-2')))).toEqual({ titleId: 'tmdb-2', reason: 'title-open', episodeId: 'tmdbep-2-1-2' });
    expect(titleTarget(show(ep('jf-e1', 'ready')))).toBeNull();
    expect(titleTarget(show(ep('tmdbep-2-1-2', 'ondemand', { unreleased: { until: '2999-01-01', label: 'x' } })))).toBeNull();
    expect(titleTarget({ ...show(ep('tmdbep-2-1-2')), nextEpisodeId: undefined } as TitleDetail)).toBeNull();
  });

  it('Home: the first two off-NAS cards of Up Next / Continue / My List, three at most, with the right reason', () => {
    const item = (t: ReturnType<typeof summary>, e?: ReturnType<typeof ep>) => ({ title: t, episode: e });
    const rows = [
      { id: 'continue', items: [item(summary('tmdb-9', 'show', 'ondemand'), ep('jf-1', 'ready')), item(summary('tmdb-8', 'show', 'ondemand'), ep('tmdbep-8-1-3'))] },
      { id: 'upnext', items: [item(summary('tmdb-7', 'show', 'ondemand'), ep('tmdbep-7-2-1')), item(summary('tmdb-6', 'show', 'ondemand'), ep('tmdbep-6-1-1')), item(summary('tmdb-5', 'show', 'ondemand'), ep('tmdbep-5-1-1'))] },
      { id: 'mylist', items: [item(summary('tmdb-4', 'movie')), item(summary('tmdb-3', 'movie'))] },
      { id: 'trending', items: [item(summary('tmdb-100', 'movie'))] },
    ] as unknown as Row[];
    const t = rowTargets(rows);
    expect(t).toEqual([
      { titleId: 'tmdb-8', reason: 'continue-watching', episodeId: 'tmdbep-8-1-3' },
      { titleId: 'tmdb-7', reason: 'next-episode', episodeId: 'tmdbep-7-2-1' },
      { titleId: 'tmdb-6', reason: 'next-episode', episodeId: 'tmdbep-6-1-1' },
    ]);
  });

  it('the memo asks once per item per window, then again after it', () => {
    let now = 0;
    const m = new ResolveMemo(1000, () => now);
    const t = { titleId: 'a', reason: 'title-open' as const };
    expect(m.fresh(t)).toBe(true);
    expect(m.fresh(t)).toBe(false);
    now = 1001;
    expect(m.fresh(t)).toBe(true);
    expect(m.fresh({ ...t, episodeId: 'e' })).toBe(true);
  });
});

describe('the UI calls the source', () => {
  it('an opened title calls source.resolveAhead once, even if the page renders again; Play focus on the same item does not repeat it', () => {
    const { source, calls } = fakeSource();
    expect(resolveTitleAhead(source, movie())).toBe(true);
    expect(resolveTitleAhead(source, movie())).toBe(false);
    expect(resolvePlayFocus(source, movie())).toBe(false);
    expect(calls).toEqual([['tmdb-1', 'title-open', undefined]]);
  });

  it('Play focus resolves when the open did not (the title became on demand later)', () => {
    const { source, calls } = fakeSource();
    expect(resolvePlayFocus(source, movie())).toBe(true);
    expect(calls).toEqual([['tmdb-1', 'play-focus', undefined]]);
  });

  it('Home rows, the next episode and the item being prepared go through the same call', () => {
    const { source, calls } = fakeSource();
    const rows = [{ id: 'mylist', items: [{ title: summary('tmdb-4', 'movie') }] }] as unknown as Row[];
    expect(resolveRowsAhead(source, rows)).toBe(1);
    expect(resolveEpisodeAhead(source, 'tmdb-2', 'tmdbep-2-1-3', 'next-episode')).toBe(true);
    expect(resolveEpisodeAhead(source, 'tmdb-2', 'jf-e', 'next-episode')).toBe(false);
    expect(resolveEpisodeAhead(source, 'tmdb-2', undefined, 'next-episode')).toBe(false);
    expect(resolveItemAhead(source, 'tmdb-1', 'play-focus')).toBe(true);
    expect(calls.map((c) => c.slice(0, 2).join('|'))).toEqual(['tmdb-4|my-list', 'tmdb-2|next-episode', 'tmdb-1|play-focus']);
  });

  it('a source without resolveAhead (an old build) is left alone', () => {
    expect(resolveTitleAhead({} as CinemaSource, movie())).toBe(false);
  });
});

describe('page-dwell fetch (Edison, 10 Dec 2026: a film page open ~5 s starts the fetch)', () => {
  const dwellSource = () => {
    const calls: string[] = [];
    return { source: { dwellFetch: (id: string) => void calls.push(id) } as unknown as CinemaSource, calls };
  };

  it('asks once for an on-demand film; never for a show, a film on the NAS, being fetched, unreleased or library-only', () => {
    const { source, calls } = dwellSource();
    expect(dwellFetchTitle(source, movie())).toBe(true);
    expect(dwellFetchTitle(source, movie())).toBe(false);
    resetResolveMemo();
    expect(dwellFetchTitle(source, movie('ready'))).toBe(false);
    expect(dwellFetchTitle(source, movie('preparing'))).toBe(false);
    expect(dwellFetchTitle(source, movie('ondemand', { unreleased: { label: 'Not released yet' } }))).toBe(false);
    expect(dwellFetchTitle(source, { ...movie(), id: 'jf-abc' } as TitleDetail)).toBe(false);
    expect(dwellFetchTitle(source, show(ep('tmdbep-2-1-2')))).toBe(false);
    expect(calls).toEqual(['tmdb-1']);
  });

  it('a source without dwell fetch (mock-less clients) is left alone', () => {
    expect(dwellFetchTitle({} as CinemaSource, movie())).toBe(false);
  });

  it('the wait is 5 s', () => {
    expect(PAGE_DWELL_MS).toBe(5000);
  });
});

// Tile Browse all order (Edison, 15 Dec 2026 card): franchises oldest first, studios / services / holidays newest first, to the day.
import { describe, expect, it } from 'vitest';
import { scopeOf } from '../../web/src/pages/browseScope';
import { applyFilters } from '../../shared/filters';
import type { TitleSummary } from '../../shared/types';

const at = new Date('2026-12-15T12:00:00Z');
const scope = (q: string) => scopeOf(new URLSearchParams(q), { at, kids: false });
const t = (id: string, year: number, released?: string, popularity = 1): TitleSummary => ({ id, kind: 'movie', title: id, year, genres: [], released, popularity, availability: { state: 'ondemand' } } as unknown as TitleSummary);

describe('tile list order', () => {
  it('a franchise tile reads oldest first; a studio, a service and a holiday newest first', () => {
    expect(scope('tile=marvel')?.order).toBe('oldest');
    expect(scope('tile=starwars')?.order).toBe('oldest');
    expect(scope('tile=a24')?.order).toBe('newest');
    expect(scope('tile=netflix')?.order).toBe('newest');
    expect(scope('service=netflix')?.order).toBe('newest');
  });
  it('release order is to the day (Iron Man, then The Incredible Hulk, both 2008), undated titles by their year', () => {
    const list = [t('hulk', 2008, '2008-06-13', 9), t('ironman', 2008, '2008-05-02', 5), t('avengers', 2012, '2012-05-04'), t('undated', 2010)];
    expect(applyFilters(list, { sort: 'oldest' }).map((x) => x.id)).toEqual(['ironman', 'hulk', 'undated', 'avengers']);
    expect(applyFilters(list, { sort: 'newest' }).map((x) => x.id)).toEqual(['avengers', 'undated', 'hulk', 'ironman']);
  });
});

describe('tile Browse all lists only titles that are out', () => {
  it('drops a title with a release date ahead (Avengers: Doomsday on 19 Dec 2026), keeps released ones', async () => {
    const { browseScoped } = await import('../../web/src/pages/browseScope');
    const coming = { ...t('doomsday', 2026), unreleased: { until: '2099-12-18', label: 'Coming Dec 18' } } as unknown as TitleSummary;
    const source = { getCuratedCollection: async () => ({ row: { id: 'c', title: 'c', items: [{ title: t('ironman', 2008, '2008-05-02') }, { title: coming }] }, hasMore: false }) };
    const s = scope('tile=marvel')!;
    const r = await browseScoped(source as never, s, { sort: 'oldest' }, 1);
    expect(r.items.map((x) => x.id)).toEqual(['ironman']);
  });
});

describe('tile Browse all waits out a list the server is still building', () => {
  it('a partial empty read is asked again, and the complete answer is what Browse shows', async () => {
    const { browseScoped } = await import('../../web/src/pages/browseScope');
    let calls = 0;
    const source = { getCuratedCollection: async () => (++calls === 1 ? { row: { id: 'c', title: 'c', items: [] }, partial: true } : { row: { id: 'c', title: 'c', items: [{ title: t('ironman', 2008, '2008-05-02') }] }, hasMore: false }) };
    const r = await browseScoped(source as never, scope('tile=a24')!, { sort: 'newest' }, 1);
    expect(calls).toBeGreaterThanOrEqual(2);
    expect(r.items.map((x) => x.id)).toEqual(['ironman']);
  });
});

describe('same title, same year, another language is another film', () => {
  it("Universal's Spanish Drácula (1931) stays beside the English Dracula (1931); a true twin still merges", async () => {
    const { dedupeSameTitle } = await import('../../shared/catalog/collections-plan');
    const c = (id: number, title: string, language: string, voteCount: number) => ({ key: `movie:${id}`, kind: 'movie' as const, tmdbId: id, title, language, voteCount, hasPoster: true, date: '1931-03-01' });
    expect(dedupeSameTitle([c(138, 'Dracula', 'en', 2000), c(13666, 'Drácula', 'es', 147)]).map((x) => x.tmdbId)).toEqual([138, 13666]);
    expect(dedupeSameTitle([c(138, 'Dracula', 'en', 2000), c(999, 'Dracula', 'en', 3)]).map((x) => x.tmdbId)).toEqual([138]);
  });
});

describe('tile Browse all never takes a list still being built for its end', () => {
  it('a deeper read that stays partial shows the last complete step and keeps "more" open (Universal stopped at 400, 20 Dec 2026)', async () => {
    const { browseScoped, SCOPE_PAGE } = await import('../../web/src/pages/browseScope');
    const items = (n: number) => Array.from({ length: n }, (_, i) => ({ title: t(`m${i}`, 2000 + (i % 20), `${2000 + (i % 20)}-01-01`) }));
    const asked: number[] = [];
    const source = {
      getCuratedCollection: async (_id: string, o: { limit: number }) => {
        asked.push(o.limit);
        return o.limit > 2 * SCOPE_PAGE ? { row: { id: 'c', title: 'c', items: [] }, partial: true, hasMore: true } : { row: { id: 'c', title: 'c', items: items(o.limit) }, hasMore: true };
      },
    };
    const r = await browseScoped(source as never, scope('tile=a24')!, { sort: 'newest' }, 3);
    expect(r.items.length).toBe(2 * SCOPE_PAGE);
    expect(r.hasMore).toBe(true);
    expect(asked).toContain(2 * SCOPE_PAGE);
  }, 20_000);
});

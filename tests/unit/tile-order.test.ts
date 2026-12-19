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

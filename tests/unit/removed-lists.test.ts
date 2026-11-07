import { beforeEach, describe, expect, it } from 'vitest';
import type { Row, TitleSummary } from '../../shared/types';
import { mergeDismissed } from '../../shared/rows';
import { clearRemovedForTests, markRemoved, unmarkRemoved, withoutRemoved } from '../../web/src/data/removed';

const t = (id: string, tmdbId?: number): TitleSummary => ({ id, kind: 'movie', tmdbId, title: id } as unknown as TitleSummary);
const row = (id: string, ...ts: TitleSummary[]): Row => ({ id, title: id, layout: 'poster', items: ts.map((x) => ({ title: x })) } as unknown as Row);

describe('one list for removal', () => {
  beforeEach(clearRemovedForTests);
  it('a title removed from one of the three lists leaves all three, by id or by TMDB identity; other rows are untouched', () => {
    markRemoved(t('jf-abc', 42));
    const rows = [row('upnext', t('tmdb-movie-42', 42)), row('recent', t('jf-abc', 42), t('x')), row('ready', t('jf-abc')), row('trending', t('jf-abc', 42))];
    const out = withoutRemoved(rows);
    expect(out.map((r) => r.id)).toEqual(['recent', 'trending']);
    expect(out[0]!.items.map((i) => i.title.id)).toEqual(['x']);
    expect(out[1]!.items).toHaveLength(1);
  });
  it('is forgotten after two minutes, and Undo brings it straight back', () => {
    const a = t('a', 1);
    markRemoved(a, 1000);
    expect(withoutRemoved([row('recent', a)], 1000 + 119_000)).toHaveLength(0);
    expect(withoutRemoved([row('recent', a)], 1000 + 121_000)).toHaveLength(1);
    markRemoved(a);
    unmarkRemoved(a);
    expect(withoutRemoved([row('recent', a)])).toHaveLength(1);
  });
  it('merges two dismissal maps, the later time winning', () => {
    const m = mergeDismissed(new Map([['k', 5], ['a', 1]]), new Map([['k', 9], ['b', 2]]));
    expect([...m]).toEqual([['k', 9], ['a', 1], ['b', 2]]);
  });
});

import { describe, expect, it } from 'vitest';
import { recentRow } from '../../shared/rows';
import { upNextRow } from '../../shared/upnext';
import type { Episode, TitleSummary } from '../../shared/types';

const t = (id: string, title: string, tmdbId?: number): TitleSummary => ({ id, title, kind: 'show', tmdbId, availability: { state: 'ready' } }) as unknown as TitleSummary;
const ep = (n: number): Episode => ({ id: `e${n}`, showId: 's', season: 1, number: n, title: 'x', overview: '', runtimeMin: 30, availability: { state: 'ready' } }) as unknown as Episode;

describe('Up Next and Recently played agree', () => {
  it('lists a show that is in Up Next as continuing but missing from the ledger, not a My List suggestion', () => {
    const curb = t('jf-curb', 'Curb Your Enthusiasm');
    const aang = t('tmdb-tv-1', 'Avatar Aang', 1);
    const listed = t('jf-list', 'Only On My List');
    const up = upNextRow({ inProgress: [], nextEpisodes: [{ title: curb, episode: ep(1) }], readyRequests: [], myList: [listed] })!;
    const r = recentRow([{ title: aang, progress: 1, lastPlayed: '2026-10-30T00:00:00Z' }], up)!;
    const names = r.items.map((i) => i.title.title);
    expect(names).toContain('Curb Your Enthusiasm');
    expect(names).toContain('Avatar Aang');
    expect(names).not.toContain('Only On My List');
    expect(names[0]).toBe('Avatar Aang'); // dated plays first
  });
  it('does not duplicate a show the ledger already has under another id', () => {
    const a = t('jf-1', 'Avatar: Aang', 7);
    const b = t('tmdb-tv-7', 'Avatar: Aang', 7);
    const up = upNextRow({ inProgress: [], nextEpisodes: [{ title: a, episode: ep(2) }], readyRequests: [], myList: [] })!;
    expect(recentRow([{ title: b, progress: 1, lastPlayed: '2026-10-30T00:00:00Z' }], up)!.items).toHaveLength(1);
  });
});

import { balanceRows } from '../../shared/rows';
import { BRANDS, validateBrands } from '../../shared/catalog/brands';
describe('page balance', () => {
  const mk = (ids: string[], id: string) => ({ id, title: id, layout: 'poster' as const, items: ids.map((i) => ({ title: t(i, i) })) });
  it('a title shows in at most two rows; a row left thin is dropped; personal rows stay whole', () => {
    const same = ['a', 'b', 'c', 'd', 'e'];
    const rows = balanceRows([mk(same, 'upnext'), mk(same, 'comedy'), mk(same, 'animation'), mk(same, 'top-rated'), mk([...same, 'f', 'g', 'h', 'i', 'j'], 'family')]);
    expect(rows.map((r) => r.id)).toEqual(['upnext', 'comedy', 'family']);
    expect(rows[2]!.items.map((i) => i.title.id)).toEqual(['f', 'g', 'h', 'i', 'j']);
  });
  it('every sub-tile in a family is a real brand', () => {
    expect(validateBrands()).toEqual([]);
    expect(BRANDS.find((b) => b.id === 'disney')!.family).toContain('pixar');
  });
});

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

import { planCollection } from '../../shared/catalog/collections-plan';
describe('a studio page never fills its series with plain popular TV', () => {
  it('natgeo: series discover only through a network', async () => {
    const asked: { kind: string; network?: number }[] = [];
    const be = { discover: async (q: { kind: string; network?: number }) => { asked.push(q); return []; }, company: async () => 1, keyword: async () => 1, seed: async () => ({ network: 43 }) } as never;
    await planCollection(be, 'natgeo', { now: new Date('2026-11-01T12:00:00Z') } as never).catch(() => null);
    for (const q of asked.filter((x) => x.kind === 'tv')) expect(q.network).toBe(43);
  });
});

import { previewGain } from '../../web/src/components/previewGain';
describe('preview volume taper', () => {
  it('near zero is nearly silent, zero is silent, monotonic', () => {
    expect(previewGain(0)).toBe(0);
    expect(previewGain(5)).toBeLessThan(0.015);
    expect(previewGain(10)).toBeLessThan(0.04);
    expect(previewGain(60)).toBeGreaterThan(0.4); // the default must be clearly audible
    expect(previewGain(60)).toBeLessThan(0.5);
    expect(previewGain(100)).toBeCloseTo(1);
    for (let v = 1; v <= 100; v++) expect(previewGain(v)).toBeGreaterThan(previewGain(v - 1));
  });
});

import { organizeRows } from '../../shared/rows';
describe('organizeRows', () => {
  const r = (id: string) => ({ id, title: id, layout: 'poster', items: [] }) as never;
  it('puts personal first, then ranked, then season, then keeps families together', () => {
    const ids = ['anime-a', 'drama', 'anime-b', 'top10-us', 'season-fall', 'upnext', 'drama-x', 'anime-c'].map(r);
    expect(organizeRows(ids).map((x: { id: string }) => x.id)).toEqual(['upnext', 'top10-us', 'season-fall', 'anime-a', 'anime-b', 'anime-c', 'drama', 'drama-x']);
  });
});

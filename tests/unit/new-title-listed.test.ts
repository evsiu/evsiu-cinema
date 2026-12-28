// From a finished download to "Ready" (27 Dec 2026): a new title is found the moment Jellyfin lists it, and its file is checked meanwhile
import { describe, expect, it, vi } from 'vitest';
import type { BaseItemDto } from '@jellyfin/sdk/lib/generated-client/models';
import { keepJustListed, type IndexedItem } from '../../server/src/catalog/tmdbindex';
import { ReadyGate } from '../../server/src/pipeline/ready-gate';
import type { ReadyVerdict } from '../../server/src/pipeline/ready-probe';
import { JellyfinAdapter, pickByName } from '../../server/src/upstream/jellyfin';

const item = (Id: string, Name: string, ProductionYear?: number, Tmdb?: string): BaseItemDto => ({ Id, Name, ProductionYear, ProviderIds: Tmdb ? { Tmdb } : {} });
const id = (items: BaseItemDto[], name: string, year?: number, tmdb = 1) => pickByName(items, name, year, tmdb)?.Id;

describe('a title Jellyfin has just listed', () => {
  it('is known by its folder\'s name until it has its TMDB id', () => {
    expect(id([item('a', 'The Girl on the Train (2016)', 2016)], 'The Girl on the Train', 2016)).toBe('a');
    expect(id([item('a', 'Spider-Man - Homecoming (2017)', 2017)], 'Spider-Man: Homecoming', 2017)).toBe('a');
    expect(id([item('a', 'Amelie (2001)', 2001)], 'Amélie', 2001)).toBe('a');
    expect(id([item('a', '千と千尋の神隠し (2001)', 2001)], '千と千尋の神隠し', 2001)).toBe('a');
    expect(id([item('a', '2012 (2009)', 2009)], '2012', 2009)).toBe('a');
  });
  it('is never another film', () => {
    expect(id([item('a', 'The Girl on the Train (2009)', 2009)], 'The Girl on the Train', 2016)).toBeUndefined();
    expect(id([item('a', 'The Girl on the Train 2 (2016)', 2016)], 'The Girl on the Train', 2016)).toBeUndefined();
    expect(id([item('a', 'The Girl on the Train', 2016, '999')], 'The Girl on the Train', 2016)).toBeUndefined();
    expect(id([item('a', '!!! (2016)', 2016)], '???', 2016)).toBeUndefined();
    // its own id beats a name
    expect(id([item('a', 'Dune (2021)', 2021), item('b', 'Dune: Part One', 2021, '1')], 'Dune', 2021)).toBe('b');
  });

  function client(found: BaseItemDto) {
    const jf = Object.create(JellyfinAdapter.prototype) as JellyfinAdapter;
    const read = vi.fn(async () => undefined);
    Object.assign(jf, { items: async () => [found], readNow: read });
    return { jf, read };
  }
  it('has its file read at once, so it comes with its length and tracks; a film that has them is left alone', async () => {
    const fresh = client(item('a', 'Dune (2021)', 2021));
    expect((await fresh.jf.findByNameYear('t', 'u', 'Dune', 2021, 'movie', 1))?.Id).toBe('a');
    expect(fresh.read).toHaveBeenCalledWith('t', 'u', 'a');
    const known = client({ ...item('a', 'Dune', 2021, '1'), RunTimeTicks: 5 });
    await known.jf.findByNameYear('t', 'u', 'Dune', 2021, 'movie', 1);
    const show = client(item('a', 'Dune (2021)', 2021));
    await show.jf.findByNameYear('t', 'u', 'Dune', 2021, 'tv', 1);
    expect(known.read).not.toHaveBeenCalled();
    expect(show.read).not.toHaveBeenCalled();
  });

  it('stays in the index until Jellyfin says its id, two minutes at most', () => {
    const listed = new Map([['movie:1', { id: 'a', at: 0 }], ['movie:2', { id: 'b', at: 0 }]]);
    const map = new Map<string, IndexedItem[]>([['movie:2', [{ id: 'b', path: '/media/b' }]]]);
    keepJustListed(map, listed, 60_000);
    expect(map.get('movie:1')).toEqual([{ id: 'a' }]);
    expect(map.get('movie:2')).toEqual([{ id: 'b', path: '/media/b' }]);
    expect([...listed.keys()]).toEqual(['movie:1']);
    const later = new Map<string, IndexedItem[]>();
    keepJustListed(later, listed, 121_000);
    expect(later.size + listed.size).toBe(0);
  });
});

describe('the check of a file that just arrived', () => {
  const q = { kind: 'movie' as const, tmdbId: 1 };
  it('starts with the import, once', async () => {
    let answer: (v: ReadyVerdict) => void = () => undefined;
    const check = vi.fn(() => new Promise<ReadyVerdict>((r) => { answer = r; }));
    const gate = new ReadyGate({ check }, 50);
    gate.ahead('k', q);
    gate.ahead('k', q);
    expect(await gate.verdict('k', q)).toBeUndefined();
    expect(check).toHaveBeenCalledTimes(1);
    const v = gate.verdict('k', q);
    answer({ verdict: 'bad' });
    expect((await v)?.verdict).toBe('bad');
  });
  it('asks again when the file was not there yet, and never lets it through unchecked', async () => {
    const check = vi.fn().mockResolvedValueOnce({ verdict: 'skip', reason: 'no file yet' }).mockResolvedValue({ verdict: 'bad' });
    const gate = new ReadyGate({ check }, 50);
    gate.ahead('k', q);
    expect((await gate.verdict('k', q))?.verdict).toBe('bad');
  });
});

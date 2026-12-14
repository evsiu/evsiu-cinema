// Starred channels: a channel Jellyfin lists twice (Bloomberg TV from two playlists) is one channel with its alternates kept,
// its favourite is not lost on either copy, and the "Live now" strip shows every starred channel exactly once, uncapped.
import { describe, expect, it, vi } from 'vitest';
import { SwrCache } from '../../shared/swr';
import { LiveTvService } from '../../server/src/live/livetv';
import { starredStrip } from '../../web/src/components/starredStrip';
import type { LiveChannel } from '../../shared/types';

const NOW = Date.parse('2026-11-02T15:10:00Z');
// h: the hour it starts (two programmes on one channel follow each other; the guide clips overlapping ones)
const prog = (id: string, ch: string, h = 15) => ({ Id: id, ChannelId: ch, Name: 'Show', StartDate: `2026-11-02T${h}:00:00Z`, EndDate: `2026-11-02T${h + 1}:00:00Z` });

function service(items: unknown[], progs: unknown[] = [], stored: Array<[string, string]> = []) {
  const setFavorite = vi.fn(async () => undefined);
  const jf = { liveTv: () => ({ getLiveTvChannels: async () => ({ data: { Items: items } }), getPrograms: async () => ({ data: { Items: progs } }) }), setFavorite };
  const map = new Map<string, string>(stored);
  const favs = { get: () => map, set: (_u: string, k: string, n: string, on: boolean) => { if (on) map.set(k, n); else map.delete(k); } };
  return { svc: new LiveTvService(jf as never, new SwrCache(), () => NOW, favs), setFavorite, map };
}
const s = { token: 't', userId: 'u1' };
const bloomA = { Id: 'a1', Name: 'Bloomberg TV', ChannelNumber: '43' };
const bloomB = { Id: 'b2', Name: 'Bloomberg  TV', ChannelNumber: '43', ImageTags: { Primary: 'tag' } };

describe('duplicate channels', () => {
  it('lists Bloomberg once, leads with the copy that has a logo, keeps the other id and fills the guide from a twin', async () => {
    const { svc } = service([bloomA, bloomB, { Id: 'e1', Name: 'ESPN', ChannelNumber: '1384' }], [prog('p1', 'a1'), prog('p2', 'a1', 16)]);
    const g = await svc.guide(s, 24);
    expect(g.map((c) => c.name)).toEqual(['Bloomberg  TV', 'ESPN']);
    expect(g[0]!.id).toBe('jf-b2');
    expect(g[0]!.logo).toBeDefined();
    expect(g[0]!.altIds).toEqual(['jf-a1']);
    expect(g[0]!.programs).toHaveLength(2);
  });
  it('a favourite on either duplicate id marks the one channel', async () => {
    for (const fav of ['a1', 'b2']) {
      const items = [bloomA, bloomB].map((c) => (c.Id === fav ? { ...c, UserData: { IsFavorite: true } } : c));
      const g = await service(items).svc.guide(s, 24);
      expect(g).toHaveLength(1);
      expect(g[0]!.favorite).toBe(true);
    }
  });
  it('a favourite stored by name (older ids) still applies, and un-starring clears every copy', async () => {
    const { svc, setFavorite, map } = service([bloomA, bloomB], [], [['bloombergtv', 'Bloomberg TV']]);
    expect((await svc.guide(s, 24))[0]!.favorite).toBe(true);
    await svc.favorite(s, 'jf-a1', false);
    expect(map.size).toBe(0);
    expect(setFavorite.mock.calls.filter((c) => (c as unknown[])[3] === false).map((c) => (c as unknown[])[2]).sort()).toEqual(['a1', 'b2']);
  });
  it('un-starring works before the guide was ever read (a star on the play bar after a restart): the stored favourite goes too', async () => {
    const { svc, map, setFavorite } = service([{ ...bloomA, UserData: { IsFavorite: true } }], [], [['bloombergtv', 'Bloomberg TV']]);
    await svc.favorite(s, 'jf-a1', false);
    expect(map.size).toBe(0);
    expect(setFavorite).toHaveBeenCalledWith('t', 'u1', 'a1', false);
    await svc.favorite(s, 'jf-a1', true);
    expect([...map.values()]).toEqual(['Bloomberg TV']);
  });
  it('channels with different names or sources stay separate', async () => {
    const g = await service([{ Id: 'x', Name: 'ABC', ChannelNumber: '7.1' }, { Id: 'y', Name: 'ABC', ChannelNumber: '60' }, { Id: 'z', Name: 'CNN', ChannelNumber: '60' }]).svc.guide(s, 24);
    expect(g).toHaveLength(3);
  });
  it('"News12+ New York" is not "News12 New York", and two channels Jellyfin lists as "Cops" stay two once the lineup names them', async () => {
    const { svc } = service([{ Id: 'n1', Name: 'News12 New York', ChannelNumber: '1524' }, { Id: 'n2', Name: 'News12+ New York', ChannelNumber: '1528' }, { Id: 'c1', Name: 'Cops', ChannelNumber: '1642' }, { Id: 'c2', Name: 'Cops', ChannelNumber: '1683' }]);
    svc.realName = (listed, n) => (listed === 'Cops' && n === '1642' ? '5 Cops' : undefined);
    const g = await svc.guide(s, 24);
    expect(g.map((c) => [c.id, c.name])).toEqual([['jf-n1', 'News12 New York'], ['jf-n2', 'News12+ New York'], ['jf-c1', '5 Cops'], ['jf-c2', 'Cops']]);
  });
});

describe('starred strip', () => {
  const ch = (id: string, name: string, favorite?: boolean): LiveChannel => ({ id, name, number: id, logoSeed: id, favorite, programs: [] });
  it('shows every starred channel (no cap of 4), once each, in order', () => {
    const all = ['Bloomberg Television', 'Yahoo! Finance', 'CNN', 'Fox', 'ESPN', 'NBC'].map((n, i) => ch(`c${i}`, n, true)).concat(ch('z', 'Other'));
    expect(starredStrip(all).map((c) => c.name)).toEqual(['Bloomberg Television', 'Yahoo! Finance', 'CNN', 'Fox', 'ESPN', 'NBC']);
  });
  it('drops a duplicate id or name even if the server sent both', () => {
    const all = [ch('a', 'Bloomberg TV', true), ch('b', 'Bloomberg TV', true), ch('a', 'Bloomberg TV', true), ch('e', 'ESPN', true)];
    expect(starredStrip(all).map((c) => c.id)).toEqual(['a', 'e']);
  });
});

describe('a star / unstar holds every time (14 Dec 2026)', () => {
  it('unstar wins over a Jellyfin list read before it (it still says IsFavorite), and the old star is not copied back', async () => {
    const espn = { Id: 'e1', Name: 'ESPN', ChannelNumber: '1384', UserData: { IsFavorite: true } };
    const { svc, map } = service([espn], [], [['espn', 'ESPN']]);
    expect((await svc.guide(s, 24))[0]!.favorite).toBe(true);
    await svc.favorite(s, 'jf-e1', false);
    // the stale list (IsFavorite still true) comes back on every read here
    const g = await svc.guide(s, 24);
    expect(g[0]!.favorite).toBe(false);
    expect(map.has('espn')).toBe(false);
    expect((await svc.liveInfo(s as never, 'e1')).favorite).toBeUndefined();
    await svc.favorite(s, 'jf-e1', true);
    expect((await svc.guide(s, 24))[0]!.favorite).toBe(true);
    expect((await svc.liveInfo(s as never, 'e1')).favorite).toBe(true);
  });
  it('a press before any guide was built (straight from the player after a restart) still stores the favourite', async () => {
    const { svc, map, setFavorite } = service([{ Id: 'c9', Name: 'CNN', ChannelNumber: '60' }]);
    await svc.favorite(s, 'jf-c9', true);
    expect(map.get('cnn')).toBe('CNN');
    expect(setFavorite).toHaveBeenCalledWith('t', 'u1', 'c9', true);
  });
  it('a failed Jellyfin write does not fail the press once our own store has it', async () => {
    const { svc, map, setFavorite } = service([{ Id: 'c9', Name: 'CNN', ChannelNumber: '60' }]);
    setFavorite.mockRejectedValue(new Error('jf down'));
    await expect(svc.favorite(s, 'jf-c9', true)).resolves.toBeUndefined();
    expect(map.has('cnn')).toBe(true);
    expect((await svc.guide(s, 24))[0]!.favorite).toBe(true);
  });
});

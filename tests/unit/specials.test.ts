import { describe, expect, it } from 'vitest';
import { matchSpecials, specialOfRelease, Specials } from '../../server/src/pipeline/specials';
import { planDownload } from '../../web/src/downloads/plan';
import { everyEpisode, withSpecials } from '../../web/src/data/specials';
import type { Episode, TitleDetail } from '../../shared/types';

const names = ['The Office', 'The Office (US)'];
const store = () => { const m = new Map<string, string>(); return { all: () => [...m].map(([key, value]) => ({ key, value })), put: (k: string, v: string) => void m.set(k, v), remove: (k: string) => void m.delete(k) }; };
const answer = (titles: string[], ok = true) => ({ hits: titles.map((title, i) => ({ guid: `${i}`, title })), complete: true, perIndexer: [{ id: 1, name: 'x', ms: 1, status: ok ? 'ok' : 'budget', count: titles.length }], ms: 1, late: Promise.resolve([]) }) as never;

describe('which special a release is', () => {
  it('reads the number and the name, and only for this show', () => {
    expect(specialOfRelease('The.Office.US.S00E12.Deleted.Scenes.Season.2.1080p.WEB-DL.x264-GRP', names)).toEqual({ number: 12, name: 'deleted scenes season 2' });
    expect(specialOfRelease('The.Office.US.S00E12.720p.BluRay-GRP', names)).toEqual({ number: 12 });
    expect(specialOfRelease('The.Office.UK.S00E12.Deleted.Scenes.1080p.WEB', names)).toBeUndefined();
    expect(specialOfRelease('Another.Show.S00E12.Deleted.Scenes.1080p.WEB', names)).toBeUndefined();
    expect(specialOfRelease('The.Office.US.S01E12.1080p.WEB', names)).toBeUndefined();
  });
});

describe("TMDB's specials beside the library's", () => {
  it('goes by name first, then by an air day only one on each side has; never by number', () => {
    const m = matchSpecials(
      [{ number: 1, name: 'The Accountants', airDate: '2006-07-13' }, { number: 2, name: 'Deleted Scenes' }, { number: 3, name: 'Retrospective', airDate: '2013-05-16' }, { number: 4, name: 'Episode 4' }],
      [{ number: 1, name: 'Deleted scenes!' }, { number: 2, name: 'The accountants' }, { number: 7, name: 'The Finale Special', airDate: '2013-05-16' }, { number: 4, name: 'Episode 4' }],
    );
    expect([...m].sort()).toEqual([[1, 2], [2, 1], [3, 7]]);
  });
  it('leaves out a name two of them share', () => {
    expect(matchSpecials([{ number: 1, name: 'Deleted Scenes' }, { number: 2, name: 'Deleted Scenes' }], [{ number: 5, name: 'Deleted Scenes' }]).size).toBe(0);
  });
  it('the same special known twice (Sonarr and a release name) is one', () => {
    expect([...matchSpecials([{ number: 9, name: 'Webisode: Blackmail' }], [{ number: 3, name: 'Webisode - Blackmail' }, { number: 3, name: 'webisode blackmail' }])]).toEqual([[9, 3]]);
  });
});

describe('the search', () => {
  it('runs once per show, again after 14 days or when TMDB lists more; a search that could not run teaches nothing', async () => {
    let [n, now, ok] = [0, 1_000_000, false];
    const s = store();
    const sp = new Specials({ store: s, now: () => now, hedge: { search: async () => (n++, answer(['The.Office.US.S00E12.Deleted.Scenes.1080p.WEB'], ok)) } });
    const q = { tmdbId: 1, tvdbId: 2, names, listed: 3 };
    await sp.look(q);
    expect([sp.pending(1, 3), sp.found(1)]).toEqual([true, []]);
    ok = true;
    await Promise.all([sp.look(q), sp.look(q)]);
    expect([n, sp.pending(1, 3), sp.pending(1, 4)]).toEqual([2, false, true]);
    expect(new Specials({ store: s }).found(1)).toEqual([{ number: 12, name: 'deleted scenes' }]);
    now += 15 * 86_400_000;
    expect(sp.pending(1, 3)).toBe(true);
  });
  it('without an indexer there is nothing to wait for', () => {
    expect(new Specials({ store: store() }).pending(1, 3)).toBe(false);
  });
});

describe('in the app', () => {
  const ep = (id: string, season: number, number: number): Episode => ({ id, showId: 't', season, number, title: id, overview: '', runtimeMin: 20, still: { kind: 'proc', seed: id, label: id, variant: 'still' }, availability: { state: 'ready' } });
  const season = (number: number, episodes: Episode[]) => ({ number, name: `${number}`, availability: { state: 'ready' as const }, episodes });
  const t = { id: 't', kind: 'show', title: 'T', availability: { state: 'ready' }, seasons: [season(1, [ep('a', 1, 1)])], specialsPending: true } as unknown as TitleDetail;
  const specials = season(0, [ep('s', 0, 1)]);
  it('"download all" is the seasons; a special is saved by itself', () => {
    const w = { ...t, specials };
    expect(planDownload(w, { kind: 'all' }, 'standard').targets.map((x) => x.episodeId)).toEqual(['a']);
    expect(planDownload(w, { kind: 'episode', episodeId: 's' }, 'standard').targets.map((x) => x.episodeId)).toEqual(['s']);
  });
  it('they are read only when the episode wanted is not in a season', async () => {
    let n = 0;
    const source = { titleSpecials: async () => (n++, { season: specials }) };
    expect(await withSpecials(source, t, (e) => e.id === 'a')).toBe(t);
    expect(n).toBe(0);
    expect(everyEpisode(await withSpecials(source, t, (e) => e.id === 's')).map((e) => e.id)).toEqual(['a', 's']);
  });
});

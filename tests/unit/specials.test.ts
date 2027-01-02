import { describe, expect, it } from 'vitest';
import { matchSpecials, specialOfRelease, Specials, withoutPieces, type SpecialSet } from '../../server/src/pipeline/specials';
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

// release names and TMDB's list as the live server saw them, 2 Jan 2027
describe('the names copies really have', () => {
  const office = [
    'The.Office.US.S00E01.Webisodes.The.Accountants.WEBDL.1080p.x264-S1PH3R', 'The.Office.US.S00E04.Webisodes.Blackmail.WEBDL.1080p.x264-S1PH3R', 'The.Office.US.S00E04.Webisodes.Blackmail.Part3.Kelly.WEBRip.XviD-NoGRP-AsRequested',
    'The.Office.US.S00E10.Webisodes.The.3rd.Floor.WEBDL.1080p.x264-S1PH3R', 'The.Office.US.S00E10.Webisodes.The.Third.Floor.Part1.Moving.On.WEB-DL.XviD-NoGRP-AsRequested', 'The.Office.US.S00E11.Webisodes.The.Podcast.WEBDL.1080p.x264-S1PH3R',
    'The.Office.US.S00E12.Webisodes.The.Girl.Next.Door.WEBDL.1080p.h264.english-S1PH3R', 'The.Office.US.S00E05.Webisodes.Subtle.Sexuality.WEBDL.1080p.x264-S1PH3R', 'The.Office.US.S00E05.Webisodes.The.Girl.Next.Door.Part1.The.Story.Of.Subtle.Sexuality.WEB-DL.XviD-NoGRP-AsRequested',
    'The.Office.US.S00E07.The.Pod.Caster.720p.WEB-DL.AAC2.0.H.264-HoodBag-AsRequested', 'The.Office.US.S00E08-Threat.Level.Midnight.The.Movie.A.Michael.Scott.Joint',
  ];
  const tmdb = [
    [1, "The Accountants: The Books Don't Balance"], [2, 'The Accountants: Phyllis'], [11, 'Season 2 Blooper Reel'], [22, 'Blackmail: Oscar'], [23, 'Blackmail: Andy'], [24, 'Blackmail: Kelly'], [27, 'Subtle Sexuality: Creative Differences'], [28, 'Subtle Sexuality: The Replacement'],
    [36, 'The 3rd Floor: Moving On'], [37, 'The 3rd Floor: Lights, Camera, Action!'], [39, 'The Podcast'], [40, 'The Podcast: The First Entry'], [41, 'The Podcast: The Debut'], [42, 'Threat Level Midnight: The Movie'],
    [43, 'The Girl Next Door: The Story of Subtle Sexuality'], [44, 'The Girl Next Door: The Girl Next Door'], [53, 'Season 2 Deleted Scenes Part 1'], [54, 'Season 2 Deleted Scenes Part 2'],
  ].map(([number, name]) => ({ number: number as number, name: name as string }));
  const read = (titles: string[], of: string[]) => titles.flatMap((x) => specialOfRelease(x, of) ?? []);

  it('a series of webisodes TMDB lists part by part is one special, under its own name; a piece is never taken for the whole', () => {
    const sets = new Map<number, SpecialSet>();
    const m = matchSpecials(tmdb, read(office, names), names, sets);
    expect([...m].sort((a, b) => a[0] - b[0])).toEqual([[1, 1], [22, 4], [27, 5], [36, 10], [39, 11], [42, 8], [43, 12]]);
    expect([...sets].map(([n, s]) => [n, s.name]).sort((a, b) => Number(a[0]) - Number(b[0]))).toEqual([[1, 'The Accountants'], [22, 'Blackmail'], [27, 'Subtle Sexuality'], [36, 'The 3rd Floor'], [43, 'The Girl Next Door']]);
  });
  it('a part of a set found whole is not matched by its air day either', () => {
    const list = [{ number: 1, name: 'Blackmail: Oscar', airDate: '2009-05-07' }, { number: 2, name: 'Blackmail: Andy', airDate: '2009-05-14' }];
    expect([...matchSpecials(list, [{ number: 4, name: 'Blackmail' }, { number: 9, name: 'Something Else', airDate: '2009-05-14' }])]).toEqual([[1, 4]]);
  });
  it('a release that dropped the last word still counts, when only one special fits', () => {
    const list = [{ number: 2, name: 'A Very Special Supernatural Special' }, { number: 6, name: 'Supernatural - The Impala' }];
    const found = read(['Supernatural.S00E02.A.Very.Special.Supernatural.EAC3.2.0.1080p.WEBRip.x265-iVy'], ['Supernatural']);
    expect(found).toEqual([{ number: 2, name: 'a very special supernatural' }]);
    expect([...matchSpecials(list, found, ['Supernatural'])]).toEqual([[2, 2]]);
    expect(matchSpecials([...list, { number: 3, name: 'A Very Special Supernatural Evening' }], found, ['Supernatural']).size).toBe(0);
  });
  it('"Deleted Scenes" is not "Deleted Scenes Part 2", and the show\'s name before a colon makes no set', () => {
    expect(matchSpecials([{ number: 53, name: 'Season 2 Deleted Scenes Part 1' }], [{ number: 3, name: 'Season 2 Deleted Scenes' }]).size).toBe(0);
    expect(matchSpecials([{ number: 1, name: 'Supernatural: Homecoming' }, { number: 2, name: 'Supernatural: Tales' }], [{ number: 3, name: 'Supernatural' }], ['Supernatural']).size).toBe(0);
  });
  it('Play leaves the pieces alone when the whole one is there', () => {
    const rows = office.map((title) => ({ title }));
    expect(withoutPieces(rows).map((r) => office.indexOf(r.title))).toEqual([0, 1, 3, 5, 6, 7, 8, 9, 10]);
    const only = [{ title: office[2]! }];
    expect(withoutPieces(only)).toEqual(only);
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
    // a row kept before names were read this way is looked up again
    s.put('7', JSON.stringify({ at: now, listed: 3, found: [] }));
    expect(new Specials({ store: s, now: () => now, hedge: { search: async () => answer([]) } }).pending(7, 3)).toBe(true);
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

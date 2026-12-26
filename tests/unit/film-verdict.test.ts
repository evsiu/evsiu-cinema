// Is a film out for home viewing? Every source is read, one wrong or missing date never decides alone, and a refusal says why. Made-up films only.
import { describe, expect, it } from 'vitest';
import { homeGateOf } from '../../server/src/arr/home-release';
import { ReleaseBook, sharedReleaseBook, type BookStore } from '../../server/src/arr/release-book';
import { filmVerdict, tmdbFacts, type RadarrMovieDates } from '../../shared/release-gate';

const NOW = Date.parse('2026-12-26T12:00:00Z');
const day = (n: number, from = NOW) => new Date(from + n * 86_400_000).toISOString().slice(0, 10);
const list = (...x: [number, number][]) => ({ results: [{ release_dates: x.map(([type, d]) => ({ type, release_date: day(d) })) }] });
const film = (r?: RadarrMovieDates, t?: ReturnType<typeof tmdbFacts>, marked = false) => filmVerdict(r, t, marked, NOW);

describe('one verdict from every source', () => {
  it('only in cinemas: refused, and marking it as out changes nothing', () => {
    const r = { status: 'inCinemas', inCinemas: day(-10), isAvailable: true };
    const t = tmdbFacts(day(-10), list([3, -10]));
    for (const marked of [false, true]) {
      const v = film(r, t, marked);
      expect(v).toMatchObject({ unreleased: true, rule: 'only-in-cinemas', guess: true });
      expect(v.canMark).toBeUndefined();
    }
    expect(film({ status: 'inCinemas' }, undefined, true)).toMatchObject({ unreleased: true, rule: 'only-in-cinemas' });
    expect(film(r, tmdbFacts(day(-10), list([3, -10], [4, 30])), true)).toMatchObject({ unreleased: true, date: day(30), rule: 'only-in-cinemas' });
    expect(film({ inCinemas: day(5) }, undefined, true)).toMatchObject({ unreleased: true, rule: 'before-cinemas' });
  });
  it('a wrong (later) date in one source does not block a film another source shows is out', () => {
    expect(film({ digitalRelease: day(60), inCinemas: day(-50) }, tmdbFacts(day(-50), list([3, -50], [4, -2])))).toMatchObject({ unreleased: false, rule: 'home-date-passed' });
    expect(film({ digitalRelease: day(-2) }, tmdbFacts(day(-50), list([3, -50], [4, 60]))).unreleased).toBe(false);
  });
  it('a missing date: a streaming service that has it is enough; a store that may only take pre-orders is not', () => {
    const flat = tmdbFacts(day(-20), list([3, -20]), [{ iso_3166_1: 'US', flatrate: [{ name: 'Lantern+' }] }]);
    expect(film({ isAvailable: false, status: 'announced' }, flat)).toMatchObject({ unreleased: false, rule: 'on-streaming' });
    const buy = tmdbFacts(day(-20), list([3, -20]), [{ iso_3166_1: 'US', buy: [{ name: 'Shop' }] } as never]);
    expect(film(undefined, buy).unreleased).toBe(true);
  });
  it('no date anywhere, or a date that does not say what it is: refused, a person may correct it', () => {
    expect(film({ status: 'announced' }, tmdbFacts(undefined))).toMatchObject({ unreleased: true, rule: 'no-date', canMark: true });
    expect(film({ isAvailable: false })).toMatchObject({ rule: 'radarr-says-not-out', canMark: true });
    expect(film(undefined, tmdbFacts(day(-10)))).toMatchObject({ rule: 'date-unclear', canMark: true });
    expect(film({ status: 'announced' }, tmdbFacts(undefined), true)).toMatchObject({ unreleased: false, rule: 'marked-out' });
  });
  it('sources that disagree about the cinema date: refused, a person may correct it', () => {
    const v = [{ inCinemas: day(-10) }, tmdbFacts(day(-200), list([3, -200]))] as const;
    expect(film(...v)).toMatchObject({ unreleased: true, rule: 'cinema-dates-disagree', canMark: true });
    expect(film(...v, true).unreleased).toBe(false);
  });
  it('a home date that is still ahead long after cinemas can be corrected', () => {
    expect(film({ inCinemas: day(-200), digitalRelease: day(20) })).toMatchObject({ unreleased: true, rule: 'home-date-ahead', date: day(20), canMark: true });
  });
  it('a festival premiere long ago is not its cinema date', () => {
    expect(film(undefined, tmdbFacts(day(-300), list([1, -300], [3, -5]))).rule).toBe('only-in-cinemas');
  });
  it('says what each source answered', () => {
    expect(film({ status: 'inCinemas', inCinemas: day(-10), isAvailable: false }, tmdbFacts(day(-9), list([3, -9], [4, 40]))).sources).toEqual([
      { source: 'Radarr', cinema: day(-10), note: 'status inCinemas, not available' },
      { source: 'TMDB', home: day(40), cinema: day(-9) },
      { source: 'Streaming services', note: 'none' },
    ]);
  });
});

describe('the release book', () => {
  const mem = () => {
    const m = new Map<string, { value: string; at: number }>();
    const store: BookStore = { load: () => [...m].map(([key, v]) => ({ key, ...v })), save: (key, value, at) => void m.set(key, { value, at }) };
    return store;
  };
  it('keeps marks, facts and refusals across a restart', () => {
    const store = mem();
    const a = new ReleaseBook(() => NOW);
    a.attach(store);
    a.noteFilm(7, tmdbFacts(undefined));
    a.refused('movie:7', 'request', a.film(7, { status: 'announced' }), 'Paper Moons');
    a.mark('movie:7');
    a.mark('ep:55');
    const b = new ReleaseBook(() => NOW);
    b.attach(store);
    expect(b.film(7, { status: 'announced' }).rule).toBe('marked-out');
    expect(b.episode({ id: 55, airDate: day(9) }).unreleased).toBe(false);
    expect(b.episode({ id: 56, airDate: day(9) }).unreleased).toBe(true);
    expect(b.view().refused).toEqual([expect.objectContaining({ key: 'movie:7', title: 'Paper Moons', by: 'request', rule: 'no-date', why: 'No source has a release date.', canMark: true })]);
  });
  it('a search asks TMDB too, and a refusal is recorded', async () => {
    const book = sharedReleaseBook();
    const now = Date.now();
    const rows: Record<string, unknown> = {
      '1': { id: 1, tmdbId: 801, title: 'Glass Harbour', status: 'inCinemas', inCinemas: day(-10, now) },
      '2': { id: 2, tmdbId: 802, title: 'Low Tide', status: 'announced', isAvailable: false },
    };
    book.attach(mem(), async (id) => (id === 802 ? { home: day(-3, now) } : { cinema: day(-10, now) }));
    const fetchImpl = (async (u: string) => new Response(JSON.stringify(rows[String(u).split('?')[0]!.split('/').pop()!]), { status: 200 })) as unknown as typeof fetch;
    const e = { url: 'http://radarr', apiKey: 'k' };
    expect((await homeGateOf(fetchImpl, e, 2)).unreleased).toBe(false);
    expect((await homeGateOf(fetchImpl, e, 1)).rule).toBe('only-in-cinemas');
    expect(book.view().refused.map((r) => [r.title, r.rule])).toEqual([['Glass Harbour', 'only-in-cinemas']]);
  });
});

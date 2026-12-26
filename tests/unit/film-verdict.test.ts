// A date says "not out": the other sources are read before it is believed. Made-up films only.
import { describe, expect, it } from 'vitest';
import { ReleaseBook, type BookStore } from '../../server/src/arr/release-book';
import { filmVerdict, movieGate, tmdbDateGate, tmdbFacts, type RadarrMovieDates } from '../../shared/release-gate';

const NOW = Date.parse('2026-12-26T12:00:00Z');
const day = (n: number) => new Date(NOW + n * 86_400_000).toISOString().slice(0, 10);
const list = (...x: [number, number][]) => ({ results: [{ release_dates: x.map(([type, d]) => ({ type, release_date: day(d) })) }] });
const film = (r?: RadarrMovieDates, t?: ReturnType<typeof tmdbFacts>, marked = false) => filmVerdict(r, t, marked, NOW);

describe('one verdict from every source', () => {
  it('films in cinemas are handled exactly as the usual gate handles them', () => {
    const t = tmdbFacts(day(-10), list([3, -10]));
    for (const r of [
      { status: 'inCinemas', inCinemas: day(-10), isAvailable: false, minimumAvailability: 'released' },
      { status: 'inCinemas', inCinemas: day(-10), isAvailable: true, minimumAvailability: 'inCinemas' },
      { inCinemas: day(-10) },
    ]) {
      const usual = movieGate(r, NOW);
      for (const marked of [false, true]) expect(film(r, t, marked)).toMatchObject({ unreleased: usual.unreleased, ...(usual.date ? { date: usual.date } : {}), cinemaOnly: true });
    }
    expect(film(undefined, t)).toMatchObject({ ...tmdbDateGate(day(-10), NOW), cinemaOnly: true });
  });
  it('only in cinemas, or not there yet: marking it as out changes nothing', () => {
    const v = film({ isAvailable: false, status: 'inCinemas' }, undefined, true);
    expect(v).toMatchObject({ unreleased: true, rule: 'only-in-cinemas' });
    expect(v.canMark).toBeUndefined();
    expect(film({ isAvailable: false, inCinemas: day(5) }, undefined, true)).toMatchObject({ unreleased: true, rule: 'before-cinemas' });
  });
  it('a wrong (later) date in one source does not block a film another source shows is out', () => {
    expect(film({ isAvailable: false, digitalRelease: day(60), inCinemas: day(-50) }, tmdbFacts(day(-50), list([3, -50], [4, -2])))).toMatchObject({ unreleased: false, rule: 'home-date-passed' });
    expect(film(undefined, tmdbFacts(day(9), list([4, -2])))).toMatchObject({ unreleased: false, rule: 'home-date-passed' });
  });
  it('a missing date: a streaming service that has it is enough; a store that may only take pre-orders is not', () => {
    const r = { isAvailable: false, status: 'announced' };
    expect(film(r, tmdbFacts(day(-20), undefined, [{ flatrate: [{ name: 'Lantern+' }] }]))).toMatchObject({ unreleased: false, rule: 'on-streaming' });
    expect(film(r, tmdbFacts(day(-20), undefined, [{ buy: [{ name: 'Shop' }] } as never])).unreleased).toBe(true);
  });
  it('no date, a date still ahead, or sources that disagree: a person may correct it', () => {
    const cases: [RadarrMovieDates | undefined, ReturnType<typeof tmdbFacts> | undefined, string][] = [
      [{ isAvailable: false, status: 'announced' }, tmdbFacts(undefined), 'no-date'],
      [{ isAvailable: false, inCinemas: day(-200), digitalRelease: day(20) }, undefined, 'home-date-ahead'],
      [undefined, tmdbFacts(day(20)), 'home-date-ahead'],
      [{ isAvailable: false, inCinemas: day(-10) }, tmdbFacts(day(-200), list([3, -200])), 'cinema-dates-disagree'],
    ];
    for (const [r, t, rule] of cases) {
      expect(film(r, t)).toMatchObject({ unreleased: true, rule, canMark: true });
      expect(film(r, t, true)).toMatchObject({ unreleased: false, rule: 'marked-out' });
    }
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
    let writes = 0;
    const store: BookStore = { load: () => [...m].map(([key, v]) => ({ key, ...v })), save: (key, value, at) => { writes++; m.set(key, { value, at }); } };
    return { store, writes: () => writes };
  };
  it('keeps marks, facts and refusals across a restart; the same refusal again writes nothing', () => {
    const { store, writes } = mem();
    const a = new ReleaseBook(() => NOW);
    a.attach(store);
    a.noteFilm(7, tmdbFacts(undefined));
    const v = a.film(7, { status: 'announced', isAvailable: false });
    a.refused('movie:7', 'page', v, 'Paper Moons');
    const n = writes();
    a.refused('movie:7', 'page', v, 'Paper Moons');
    expect(writes()).toBe(n);
    a.mark('movie:7');
    a.mark('ep:55');
    const b = new ReleaseBook(() => NOW);
    b.attach(store);
    expect(b.film(7, { status: 'announced', isAvailable: false }).rule).toBe('marked-out');
    expect(b.episode({ id: 55, airDate: day(9) }).unreleased).toBe(false);
    expect(b.episode({ id: 56, airDate: day(9) }).unreleased).toBe(true);
    expect(b.view().refused).toEqual([expect.objectContaining({ key: 'movie:7', title: 'Paper Moons', by: 'page', rule: 'no-date', canMark: true })]);
  });
});

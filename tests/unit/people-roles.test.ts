// Person pages (round zk): what a credit is, what a person is, and the filter / sort / group steps.
import { describe, expect, it } from 'vitest';
import {
  activeYears, classifyCredit, classifyJob, creditYear, dateCredit, decadeOf, mergeSameRole, posthumousClass, yearLine, filterCredits, groupByDecade, groupTitleCredits, knownFor, matchesSearchRole, oneRowPerTitle, parseRoleParam, personKicker, pickTitleCrew, sortCredits, summarizePerson, tvLine,
  type CreditClass, type PersonCreditLike,
} from '../../shared/people';
import type { TitleSummary } from '../../shared/types';

const cast = (character: string, extra: Partial<Parameters<typeof classifyCredit>[0]> = {}) => classifyCredit({ mediaType: 'movie', side: 'cast', character, ...extra });
const job = (j: string | undefined, department?: string) => classifyJob(j, department);

describe('crew jobs -> role', () => {
  it('maps the common TMDB jobs', () => {
    expect(job('Director').label).toBe('Director');
    expect(job('Screenplay').label).toBe('Writer');
    expect(job('Story').label).toBe('Writer');
    expect(job('Novel').label).toBe('Writer');
    expect(job('Creator').label).toBe('Creator');
    expect(job('Executive Producer').label).toBe('Producer');
    expect(job('Original Music Composer', 'Sound').label).toBe('Composer');
    expect(job('Songs').label).toBe('Composer');
    expect(job('Director of Photography').label).toBe('Cinematographer');
    expect(job('Editor').label).toBe('Editor');
    expect(job('Production Design').label).toBe('Production design');
    expect(job('Costume Design').label).toBe('Costume');
    expect(job('Makeup Artist').label).toBe('Makeup & hair');
    expect(job('Visual Effects Supervisor').label).toBe('Visual effects');
    expect(job('Sound Designer').label).toBe('Sound');
    expect(job('Stunt Coordinator').label).toBe('Stunts');
    expect(job('Special Thanks').label).toBe('Thanks');
  });
  it('maps jobs to filter chips', () => {
    expect(job('Director').chip).toBe('directing');
    expect(job('Screenplay').chip).toBe('writing');
    expect(job('Creator').chip).toBe('writing');
    expect(job('Producer').chip).toBe('producing');
    expect(job('Composer').chip).toBe('music');
    expect(job('Editor').chip).toBe('crew');
  });
  it('an assistant director, second-unit director or casting director is crew, not a Director', () => {
    expect(job('Assistant Director', 'Directing').label).toBe('Crew');
    expect(job('Second Unit Director', 'Directing').label).toBe('Crew');
    expect(job('Casting Director', 'Production').label).toBe('Crew');
    expect(job('Script Supervisor', 'Directing').label).toBe('Crew');
    expect(job('Art Director', 'Art').label).toBe('Production design');
  });
  it('an unknown job falls back to its department', () => {
    expect(job('Dialect Coach', 'Directing').label).toBe('Crew');
    expect(job('Armorer', 'Crew').label).toBe('Crew');
    expect(job('', 'Camera').label).toBe('Cinematographer');
    expect(job(undefined, 'Writing').label).toBe('Writer');
  });
});

describe('cast credits -> role', () => {
  it('a plain character is an Actor', () => expect(cast('Aurelio Vance')).toEqual({ label: 'Actor', chip: 'acting' }));
  it('voice: (voice), narrator, voice-over, and anyone in an animated title', () => {
    expect(cast('Bolt (voice)').chip).toBe('voice');
    expect(cast('Narrator').chip).toBe('voice');
    expect(cast('Announcer (voice-over)').chip).toBe('voice');
    expect(cast('Fern', { genres: ['Animation', 'Family'] }).chip).toBe('voice');
    expect(cast('Fern', { genres: ['Drama'] }).chip).toBe('acting');
  });
  it('uncredited / cameo / extra / background', () => {
    for (const c of ['Passenger (uncredited)', 'Cameo', 'Extra', 'Background Dancer', 'Bystander', 'Woman in Crowd', 'Audience Member', 'Unnamed Man']) expect(cast(c).chip, c).toBe('cameo');
  });
  it('self and archive footage; archive wins over self', () => {
    expect(cast('Self').label).toBe('Self');
    expect(cast('Herself').label).toBe('Self');
    expect(cast('Self - Host').label).toBe('Self');
    expect(cast('Himself (archive footage)').label).toBe('Archive footage');
    expect(cast('Self (archive footage)').chip).toBe('self');
  });
  it('an uncredited voice is voice (voice wins over cameo order only for voice)', () => expect(cast('Dog (voice, uncredited)').chip).toBe('voice'));
  it('TV: a series regular (4+ episodes) vs a guest star (fewer, or "guest" in the part)', () => {
    const tv = (character: string, episodeCount?: number) => classifyCredit({ mediaType: 'tv', side: 'cast', character, episodeCount });
    expect(tv('Harlan Voss', 18)).toEqual({ label: 'Actor', chip: 'acting', regular: true });
    expect(tv('Harlan Voss', 4).regular).toBe(true);
    expect(tv('Mrs. Calder', 3)).toEqual({ label: 'Guest star', chip: 'guest', regular: false });
    expect(tv('Mrs. Calder', 1).chip).toBe('guest');
    expect(tv('Mayor (guest)', 30).chip).toBe('guest');
    expect(tv('Unknown count').chip).toBe('acting');
    expect(tv('Self', 1).label).toBe('Self'); // a talk-show guest spot is "Self", not a guest star
  });
  it('TV: in at least half of a short series they are its cast, not a guest', () => {
    const tv = (episodeCount: number, seriesEpisodes?: number, character = 'Elizabeth I') => classifyCredit({ mediaType: 'tv', side: 'cast', character, episodeCount, seriesEpisodes }).label;
    expect([tv(2, 2), tv(3, 3), tv(2, 4), tv(1, 1)]).toEqual(['Actor', 'Actor', 'Actor', 'Actor']);
    expect([tv(1, 3), tv(3, 26), tv(2, undefined), tv(2, 2, 'Mayor (guest)'), tv(2, 2, 'Self')]).toEqual(['Guest star', 'Guest star', 'Guest star', 'Guest star', 'Self']);
  });
  it('a movie never has guest stars', () => expect(classifyCredit({ mediaType: 'movie', side: 'cast', character: 'X', episodeCount: 1 }).chip).toBe('acting'));
});

// ------------------------------------------------------------------ people
let n = 0;
const title = (over: Partial<TitleSummary> = {}): TitleSummary => ({ id: `t${++n}`, kind: 'movie', title: `T${n}`, year: 2000, genres: ['Drama'], overview: '', poster: { kind: 'proc', seed: 'x', label: 'x', variant: 'poster' }, backdrop: { kind: 'proc', seed: 'x', label: 'x', variant: 'backdrop' }, availability: { state: 'ondemand' }, ...over } as TitleSummary);
const cr = (cls: CreditClass, over: Partial<TitleSummary> = {}, extra: Partial<PersonCreditLike> = {}): PersonCreditLike & { role?: string } => ({ title: title(over), cls, ...extra });
const A: CreditClass = { label: 'Actor', chip: 'acting' };
const D = job('Director');
const W = job('Writer');
const P = job('Producer');
const C = job('Composer');
const rep = (c: CreditClass, k: number) => Array.from({ length: k }, () => cr(c));

describe('primary roles', () => {
  it('an actor with a handful of directing credits is an "Actor-director"', () => {
    const s = summarizePerson([...rep(A, 12), ...rep(D, 4)]);
    expect(s.primary).toEqual(['Actor', 'Director']);
    expect(s.mixed).toBe('Actor-director');
  });
  it('a tiny second role (1-2 titles) does not make a mixed career', () => {
    const s = summarizePerson([...rep(A, 40), ...rep(D, 2)]);
    expect(s.primary).toEqual(['Actor']);
    expect(s.mixed).toBeUndefined();
  });
  it('a pure composer is just a Composer, with the Music chip first', () => {
    const s = summarizePerson([...rep(C, 15), cr(job('Special Thanks'))]);
    expect(s.primary).toEqual(['Composer']);
    expect(s.chips[0]).toEqual({ key: 'music', count: 15 });
  });
  it('cameos, guest spots and thanks do not decide what someone is', () => {
    const s = summarizePerson([...rep(cast('Extra'), 9), ...rep(job('Thanks'), 9), ...rep(D, 3)]);
    expect(s.primary[0]).toBe('Director');
  });
  it('writer-director-producer: up to three labels', () => {
    const s = summarizePerson([...rep(D, 8), ...rep(W, 8), ...rep(P, 8)]);
    expect(s.primary.length).toBeGreaterThanOrEqual(2);
    expect(s.primary.length).toBeLessThanOrEqual(3);
    expect(s.mixed).toMatch(/-/);
  });
  it('a voice actor is "Voice actor" and the Voice chip leads', () => {
    const s = summarizePerson([...rep(cast('Tock (voice)'), 10), ...rep(A, 1)]);
    expect(s.primary[0]).toBe('Voice actor');
    expect(s.chips[0]!.key).toBe('voice');
  });
  it('no credits: the department hint decides (a search hit)', () => {
    expect(summarizePerson([], 'Directing').primary).toEqual(['Director']);
    expect(summarizePerson([], 'Sound').primary).toEqual(['Composer']);
    expect(summarizePerson([], undefined).primary).toEqual([]);
    expect(summarizePerson([], 'Acting').primary).toEqual(['Actor']);
  });
  it('chip counts are distinct titles; years active', () => {
    const t = title({ year: 2001 });
    const s = summarizePerson([{ title: t, cls: W }, { title: t, cls: P }, cr(A, { year: 1999 })]);
    expect(s.chips.find((c) => c.key === 'writing')!.count).toBe(1);
    expect(s.years).toEqual([1999, 2001]);
  });
  it('the kicker prefers computed roles and falls back to the department', () => {
    expect(personKicker({ roles: ['Actor', 'Director', 'Writer'] })).toBe('Actor, Director');
    expect(personKicker({ knownFor: 'Directing' })).toBe('Director');
    expect(personKicker({ knownFor: 'Acting' })).toBe('Actor');
  });
  it('search role filter', () => {
    expect(matchesSearchRole(['Director', 'Writer'], 'director')).toBe(true);
    expect(matchesSearchRole(['Actor'], 'director')).toBe(false);
    expect(matchesSearchRole(['Composer'], 'composer')).toBe(true);
    expect(matchesSearchRole(['Voice actor'], 'actor')).toBe(true);
  });
});

describe('filter, sort, group', () => {
  const inLib = (t: TitleSummary) => t.availability.state === 'ready';
  const rows = [
    cr(A, { year: 2024, kind: 'movie', genres: ['Drama'], availability: { state: 'ready' }, popularity: 10, score: 5 }),
    cr(D, { year: 1995, kind: 'movie', genres: ['Comedy'], popularity: 90, score: 9 }),
    cr(cast('X', { mediaType: 'tv', episodeCount: 1 }), { year: 2010, kind: 'show', genres: ['Drama'], popularity: 50, score: 7 }),
  ];
  const f = { isLibrary: inLib };
  it('filters by chip, type, year, genre, library and text', () => {
    expect(filterCredits(rows, { ...f, chip: 'directing' })).toHaveLength(1);
    expect(filterCredits(rows, { ...f, kind: 'show' })).toHaveLength(1);
    expect(filterCredits(rows, { ...f, yearFrom: 2000, yearTo: 2020 })).toHaveLength(1);
    expect(filterCredits(rows, { ...f, genre: 'Drama' })).toHaveLength(2);
    expect(filterCredits(rows, { ...f, library: true })).toHaveLength(1);
    expect(filterCredits(rows, { ...f, text: rows[1]!.title.title.toLowerCase() })).toHaveLength(1);
    expect(filterCredits(rows, { ...f, chip: 'all' })).toHaveLength(3);
  });
  it('sorts', () => {
    const ids = (s: Parameters<typeof sortCredits>[1]) => sortCredits(rows, s, inLib).map((r) => r.title.year);
    expect(ids('newest')).toEqual([2024, 2010, 1995]);
    expect(ids('oldest')).toEqual([1995, 2010, 2024]);
    expect(ids('popular')).toEqual([1995, 2010, 2024]);
    expect(ids('rating')).toEqual([1995, 2010, 2024]);
    expect(ids('library')[0]).toBe(2024);
  });
  it('groups consecutive decades', () => {
    const g = groupByDecade(sortCredits(rows, 'newest', inLib));
    expect(g.map((x) => x.decade)).toEqual(['2020s', '2010s', '1990s']);
    expect(decadeOf(1989)).toBe('1980s');
  });
  it('"All" shows one tile per title, under the role that says most', () => {
    const t = title();
    const one = oneRowPerTitle([{ title: t, cls: P }, { title: t, cls: D }, { title: t, cls: cast('Extra') }]);
    expect(one).toHaveLength(1);
    expect(one[0]!.cls.label).toBe('Director');
  });
  it('known for: popular titles, a lead outranks a cameo', () => {
    const a = cr(A, { popularity: 100 });
    const b = cr(cast('Extra'), { popularity: 300 });
    expect(knownFor([b, a], 2).map((x) => x.title.id)).toEqual([a.title.id, b.title.id]);
    expect(knownFor(rep(A, 20), 8)).toHaveLength(8);
  });
  it('TV line: regular shows episodes + year, guests say Guest', () => {
    const show = title({ kind: 'show', year: 2011 });
    expect(tvLine({ title: show, cls: A, episodeCount: 42 })).toBe('42 eps · 2011');
    expect(tvLine({ title: show, cls: { label: 'Guest star', chip: 'guest' }, episodeCount: 1 })).toBe('Guest · 1 ep · 2011');
    expect(tvLine({ title: title(), cls: A })).toBeUndefined();
  });
  it('?role= accepts chips and plain role words', () => {
    expect(parseRoleParam('directing')).toBe('directing');
    expect(parseRoleParam('director')).toBe('directing');
    expect(parseRoleParam('Composer')).toBe('music');
    expect(parseRoleParam('nope')).toBeUndefined();
    expect(parseRoleParam(null)).toBeUndefined();
  });
});

describe('title page credits', () => {
  it('picks and caps crew, in page order', () => {
    const crew = [{ job: 'Editor' }, { job: 'Producer' }, { job: 'Director' }, { job: 'Producer' }, { job: 'Producer' }, { job: 'Producer' }, { job: 'Producer' }, { job: 'Gaffer' }, { job: 'Original Music Composer' }];
    const out = pickTitleCrew(crew).map((c) => c.job);
    expect(out[0]).toBe('Director');
    expect(out.filter((j) => j === 'Producer')).toHaveLength(4);
    expect(out).not.toContain('Gaffer');
  });
  it('groups cast and crew: Cast first, then Voice cast, Directed by, Written by, Guest stars, Music by', () => {
    const g = groupTitleCredits(
      [{ role: 'Hero', department: 'Acting' }, { role: 'Bolt (voice)', department: 'Acting' }, { role: 'Mayor (guest)', department: 'Acting' }],
      [{ role: 'Director', department: 'Directing' }, { role: 'Screenplay', department: 'Writing' }, { role: 'Original Music Composer', department: 'Production' }],
      'show',
    );
    expect(g.map((x) => x.heading)).toEqual(['Cast', 'Voice cast', 'Directed by', 'Written by', 'Guest stars', 'Music by']);
    expect(g[0]!.chip).toBe('acting');
  });
});

// 9 Dec 2026: Robert Pattinson's page said "active 1953–2028" (a 2026 Oscars appearance dated by the show's 1953 start,
// and The Batman Part II counted as done work). Shapes below are taken from TMDB's real combined_credits.
describe('when a credit happened (person page accuracy)', () => {
  const today = '2026-12-09';
  const pattinson = { birthday: '1986-05-13' };
  it('a TV credit is dated by the person\'s own first episode, not the show\'s start', () => {
    expect(dateCredit({ mediaType: 'tv', firstAirDate: '1953-03-19', firstCreditAirDate: '2026-03-15' }, pattinson, today)).toEqual({ year: 2026, upcoming: false });
    expect(dateCredit({ mediaType: 'tv', firstAirDate: '2003-01-26', firstCreditAirDate: '2009-11-20' }, pattinson, today).year).toBe(2009);
  });
  it('without the own date, an impossible or talk-show start year is unknown rather than wrong', () => {
    expect(dateCredit({ mediaType: 'tv', firstAirDate: '1953-03-19' }, pattinson, today).year).toBe(0);
    expect(dateCredit({ mediaType: 'tv', firstAirDate: '1992-05-25', genreIds: [10767, 35] }, pattinson, today).year).toBe(0);
    expect(dateCredit({ mediaType: 'tv', firstAirDate: '2004-11-29', genreIds: [10765] }, pattinson, today).year).toBe(2004);
  });
  it('future and undated titles are upcoming; nothing is upcoming for someone who has died', () => {
    expect(dateCredit({ mediaType: 'movie', releaseDate: '2028-02-17' }, pattinson, today)).toEqual({ year: 2028, upcoming: true });
    expect(dateCredit({ mediaType: 'movie', releaseDate: '2026-12-15' }, pattinson, today)).toEqual({ year: 2026, upcoming: true });
    expect(dateCredit({ mediaType: 'movie' }, pattinson, today)).toEqual({ year: 0, upcoming: true });
    expect(dateCredit({ mediaType: 'movie' }, { birthday: '1926-06-01', deathday: '1962-08-05' }, today).upcoming).toBe(false);
  });
  it('talk shows and documentaries without a part are appearances as themselves', () => {
    expect(cast('', { mediaType: 'tv', episodeCount: 1, genreIds: [10767, 35] }).label).toBe('Self');
    expect(cast('', { genres: ['Documentary'] }).label).toBe('Self');
    expect(cast('Self (voice)', { mediaType: 'tv', genreIds: [10767] }).label).toBe('Self');
    expect(cast('Self (archive footage)').label).toBe('Archive footage');
    expect(cast('Narrator', { genres: ['Animation'] }).label).toBe('Voice actor');
  });
  it('after someone died, documentaries and self appearances are archive footage; a posthumous film stays a part', () => {
    const mm = { birthday: '1926-06-01', deathday: '1962-08-05' };
    expect(posthumousClass({ label: 'Self', chip: 'self' }, 2001, 'cast', 'Self', true, mm).label).toBe('Archive footage');
    expect(posthumousClass(A, 1995, 'cast', '', true, mm).label).toBe('Archive footage');
    expect(posthumousClass(A, 1963, 'cast', 'Roslyn', false, mm).label).toBe('Actor');
    expect(posthumousClass(A, 1978, 'cast', 'Billy Lo', false, { deathday: '1973-07-20' }).label).toBe('Actor');
    expect(posthumousClass(W, 1990, 'crew', undefined, false, mm).label).toBe('Writer');
  });
  it('the active range is released work only: no archive footage, upcoming titles, thanks or posthumous reuse', () => {
    const life = { birthday: '1986-05-13' };
    const s = summarizePerson([
      cr(A, { year: 2004 }), cr(A, { year: 2026 }), cr({ label: 'Self', chip: 'self' }, { year: 1953, kind: 'show' }, { year: 2026 }),
      cr(A, { year: 2028 }, { upcoming: true }), cr(A, { year: 0 }, { upcoming: true }), cr({ label: 'Archive footage', chip: 'self' }, { year: 2023 }), cr(job('Thanks'), { year: 2025 }),
    ], 'Acting', life);
    expect(s.years).toEqual([2004, 2026]);
    expect(s.upcoming).toBe(2);
    expect(activeYears([cr(A, { year: 1955 }), cr(A, { year: 1978 })], { birthday: '1940-11-27', deathday: '1973-07-20' })).toEqual([1955, 1955]);
    expect(activeYears([cr(A, { year: 1947 }), cr(A, { year: 1963 })], { deathday: '1962-08-05' })).toEqual([1947, 1963]);
    // only appearances as themselves: those are the range
    expect(activeYears([cr({ label: 'Self', chip: 'self' }, { year: 2010 }), cr({ label: 'Self', chip: 'self' }, { year: 2015 })])).toEqual([2010, 2015]);
  });
  it('one credit per title and role: the parts join, episodes add up, the earliest year stays', () => {
    const t = title({ kind: 'show', year: 2003 });
    const S: CreditClass = { label: 'Self', chip: 'self' };
    const m = mergeSameRole([{ title: t, cls: S, role: 'Self - Guest', episodeCount: 1, year: 2012 }, { title: t, cls: S, role: 'Self', episodeCount: 1, year: 2011 }, { title: t, cls: P, role: 'Producer' }]);
    expect(m).toHaveLength(2);
    expect(m[0]).toMatchObject({ role: 'Self - Guest', episodeCount: 2, year: 2011 });
  });
  it('sorting, grouping and tile years use the credit year; undated upcoming titles lead "Newest"', () => {
    const show = cr(A, { kind: 'show', year: 1953 }, { year: 2026 });
    const old = cr(A, { year: 2010 });
    const tba = cr(A, { year: 0 }, { upcoming: true });
    expect(sortCredits([old, show, tba], 'newest', () => false)).toEqual([tba, show, old]);
    expect(sortCredits([tba, show, old], 'oldest', () => false)).toEqual([old, show, tba]);
    expect(creditYear(show)).toBe(2026);
    expect(groupByDecade([tba, show, old]).map((g) => g.decade)).toEqual(['Upcoming', '2020s', '2010s']);
    expect(yearLine(tba)).toBe('Upcoming');
    expect(yearLine(cr(A, { year: 2028 }, { upcoming: true }))).toBe('2028 · Upcoming');
    expect(filterCredits([show, old], { yearFrom: 2020, yearTo: 2029, isLibrary: () => false })).toEqual([show]);
    expect(knownFor([cr(A, { year: 2028, popularity: 999 }, { upcoming: true }), cr(A, { year: 2010, popularity: 5 })], 1)[0]!.title.year).toBe(2010);
  });
});

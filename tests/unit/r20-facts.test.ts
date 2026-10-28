// Round 20: TMDB facts for the title page, read from the Seerr detail already fetched (shared/facts.ts).
import { describe, expect, it } from 'vitest';
import { extraVideos, languageName, money, releaseDates, titleFacts } from '../../shared/facts';

describe('titleFacts', () => {
  it('a movie: status, languages, studios, keywords, budget, score, release dates, links', () => {
    const f = titleFacts('movie', {
      status: 'Released', originalTitle: 'Dune', originalLanguage: 'ja', voteAverage: 8.2345, voteCount: 12000, budget: 165_000_000, revenue: 0,
      productionCompanies: [{ id: 1, name: 'Legendary' }, { id: 2 }], productionCountries: [{ iso_3166_1: 'US', name: 'United States of America' }],
      spokenLanguages: [{ iso_639_1: 'en', englishName: 'English' }], keywords: [{ id: 1, name: 'desert' }, { id: 2, name: 'spice' }],
      externalIds: { imdbId: 'tt1160419' }, homepage: 'https://dune.example', releases: { results: [{ iso_3166_1: 'US', release_dates: [{ type: 3, release_date: '2021-10-22T00:00:00.000Z' }, { type: 4, release_date: '2021-11-30T00:00:00.000Z' }] }] },
    });
    expect(f).toMatchObject({ status: 'Released', originalLanguage: 'Japanese', score: 8.2, votes: 12000, budget: 165_000_000, imdbId: 'tt1160419', homepage: 'https://dune.example' });
    expect(f.revenue).toBeUndefined();
    expect(f.companies).toEqual([{ id: 1, name: 'Legendary' }]);
    expect(f.keywords).toEqual(['desert', 'spice']);
    expect(f.releases).toEqual({ theatrical: '2021-10-22', digital: '2021-11-30', physical: undefined });
  });

  it('a show: the next episode, last aired, seasons; no budget', () => {
    const f = titleFacts('show', { status: 'Returning Series', networks: [{ id: 213, name: 'Netflix' }], nextEpisodeToAir: { seasonNumber: 2, episodeNumber: 4, airDate: '2026-11-07', name: 'Four' }, lastEpisodeToAir: { airDate: '2026-10-31' }, numberOfSeasons: 2, numberOfEpisodes: 12, type: 'Scripted', budget: 5 });
    expect(f.nextEpisode).toEqual({ season: 2, number: 4, airDate: '2026-11-07', title: 'Four' });
    expect(f).toMatchObject({ lastAired: '2026-10-31', seasonCount: 2, episodeCount: 12, networks: [{ id: 213, name: 'Netflix' }] });
    expect(f.budget).toBeUndefined();
    expect(f.showType).toBeUndefined();
  });

  it('patchy data never throws or invents: empty detail → empty lists, no score without votes, bad links dropped', () => {
    const f = titleFacts('movie', { voteAverage: 7, voteCount: 0, homepage: 'javascript:alert(1)', externalIds: { imdbId: 'x' } });
    expect(f).toMatchObject({ countries: [], keywords: [], companies: [], networks: [] });
    expect([f.score, f.homepage, f.imdbId, f.releases]).toEqual([undefined, undefined, undefined, undefined]);
    expect(titleFacts('show', { nextEpisodeToAir: { airDate: 'soon' } }).nextEpisode).toBeUndefined();
  });
});

describe('helpers', () => {
  it('language names, money, release dates fall back to the first country', () => {
    expect(languageName('ko')).toBe('Korean');
    expect(languageName('xx')).toBeUndefined();
    expect(languageName(undefined)).toBeUndefined();
    expect(money(165_000_000)).toBe('$165M');
    expect(money(1_250_000_000)).toBe('$1.3B');
    expect(money(900_000)).toBe('$900K');
    expect(releaseDates({ releases: { results: [{ iso_3166_1: 'FR', release_dates: [{ type: 2, release_date: '2020-01-02' }] }] } })).toEqual({ theatrical: '2020-01-02', digital: undefined, physical: undefined });
    expect(releaseDates({})).toBeUndefined();
  });

  it('extra videos: YouTube only, valid keys, no duplicates, all types incl. trailers, teasers first', () => {
    const v = extraVideos({ relatedVideos: [
      { site: 'YouTube', key: 'aaaaaaaaaaa', name: 'Trailer', type: 'Trailer' },
      { site: 'YouTube', key: 'bbbbbbbbbbb', name: 'Clip 1', type: 'Clip' },
      { site: 'YouTube', key: 'ccccccccccc', name: 'Teaser', type: 'Teaser' },
      { site: 'YouTube', key: 'ccccccccccc', name: 'Teaser again', type: 'Teaser' },
      { site: 'Vimeo', key: 'ddddddddddd', name: 'V', type: 'Clip' },
      { site: 'YouTube', key: 'bad key', name: 'Bad', type: 'Clip' },
      { site: 'YouTube', key: 'eeeeeeeeeee', name: 'BTS', type: 'Behind the Scenes' },
    ] });
    expect(v.map((x) => x.name)).toEqual(['Trailer', 'Teaser', 'Clip 1', 'BTS']);
  });
});

import { comingLine } from '../../shared/facts';
describe('comingLine', () => {
  const now = new Date(2026, 9, 26, 10); // Mon 26 Oct 2026
  it('a show with a next episode: weekday, date and a countdown; far dates drop the countdown', () => {
    expect(comingLine('show', { countries: [], spokenLanguages: [], companies: [], networks: [], keywords: [], nextEpisode: { season: 2, number: 4, airDate: '2026-11-07' } }, now)).toBe('Next episode · S2 E4 · Sat, Nov 7 · in 12 days');
    expect(comingLine('show', { countries: [], spokenLanguages: [], companies: [], networks: [], keywords: [], nextEpisode: { season: 1, number: 1, airDate: '2026-10-27' } }, now)).toContain('tomorrow');
    expect(comingLine('show', { countries: [], spokenLanguages: [], companies: [], networks: [], keywords: [], nextEpisode: { season: 3, number: 1, airDate: '2027-03-02' } }, now)).toBe('Next episode · S3 E1 · Tue, Mar 2, 2027');
  });
  it('ended / canceled shows, an aired next episode is ignored', () => {
    const base = { countries: [], spokenLanguages: [], companies: [], networks: [], keywords: [] };
    expect(comingLine('show', { ...base, status: 'Ended', lastAired: '2025-05-12' }, now)).toBe('Ended May 12, 2025');
    expect(comingLine('show', { ...base, status: 'Canceled' }, now)).toBe('Canceled');
    expect(comingLine('show', { ...base, status: 'Returning Series', nextEpisode: { season: 1, number: 1, airDate: '2026-10-01' } }, now)).toBeUndefined();
  });
  it('movies: theatrical, then streaming; nothing once out', () => {
    const base = { countries: [], spokenLanguages: [], companies: [], networks: [], keywords: [] };
    expect(comingLine('movie', { ...base, releases: { theatrical: '2026-11-21', digital: '2026-12-12' } }, now)).toBe('In theaters Nov 21');
    expect(comingLine('movie', { ...base, releases: { theatrical: '2026-09-01', digital: '2026-12-12' } }, now)).toBe('Streaming from Dec 12');
    expect(comingLine('movie', { ...base, releases: { theatrical: '2026-09-01', digital: '2026-10-01' } }, now)).toBeUndefined();
    expect(comingLine('movie', undefined, now)).toBeUndefined();
  });
});

import { lifeLine, personFacts } from '../../shared/facts';
describe('person facts', () => {
  it('validates and keeps only what is real', () => {
    expect(personFacts({ birthday: '1970-01-05', deathday: null, placeOfBirth: ' Lyon, France ', alsoKnownAs: ['', 'A', 'B', 'C', 'D', 'E'], imdbId: 'nm0000001', homepage: 'ftp://x' })).toEqual({ birthday: '1970-01-05', placeOfBirth: 'Lyon, France', alsoKnownAs: ['A', 'B', 'C', 'D'], imdbId: 'nm0000001' });
    expect(personFacts({ birthday: 'unknown', imdbId: 'tt1' })).toEqual({});
  });
  it('the life line: age before / after the birthday, died with age, only a place, nothing', () => {
    const now = new Date(2026, 9, 26);
    expect(lifeLine({ birthday: '1970-10-27' }, now)).toBe('Born Oct 27, 1970 · age 55');
    expect(lifeLine({ birthday: '1970-10-26', placeOfBirth: 'Lyon, France' }, now)).toBe('Born Oct 26, 1970 · age 56 · Lyon, France');
    expect(lifeLine({ birthday: '1950-01-05', deathday: '2020-03-02' }, now)).toBe('Born Jan 5, 1950 · died Mar 2, 2020 (age 70)');
    expect(lifeLine({ placeOfBirth: 'Oslo' }, now)).toBe('Born in Oslo');
    expect(lifeLine({}, now)).toBeUndefined();
  });
});

import { soonLabel } from '../../shared/facts';
describe('soonLabel', () => {
  const now = new Date(2026, 9, 26);
  it('labels only dates after today', () => {
    expect(soonLabel('2026-11-07', now)).toBe('Coming Nov 7');
    expect(soonLabel('2027-01-02', now)).toBe('Coming Jan 2, 2027');
    expect(soonLabel('2026-10-26', now)).toBeUndefined();
    expect(soonLabel('2020-01-01', now)).toBeUndefined();
    expect(soonLabel('soon', now)).toBeUndefined();
    expect(soonLabel(undefined, now)).toBeUndefined();
  });
});

import { lang2, lang3 } from '../../shared/quality/audio';
describe('track languages match the 2-letter settings', () => {
  it('jpn ↔ ja, eng ↔ en, unknown stays', () => {
    expect(lang2('jpn')).toBe('ja');
    expect(lang2('ja')).toBe('ja');
    expect(lang3('en')).toBe(lang3('eng'));
    expect(lang2('und')).toBe('und');
    expect(lang2(undefined)).toBe('und');
  });
});

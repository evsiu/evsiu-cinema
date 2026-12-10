// The facet parser behind "kdrama", "korean thrillers", "90s action", "a24 horror": what each query means, and which queries stay title searches.
import { describe, expect, it } from 'vitest';
import { countryCode, describeIntent, parseIntent, satisfies } from '../../shared/search/intent';

const facets = (q: string) => {
  const i = parseIntent(q);
  return { strong: i.strong, weak: i.weak, kind: i.kind, prefer: i.preferKind, genres: [...i.genres].sort(), any: [...i.anyGenres].sort(), tv: i.tvGenres, origins: i.origins.map((o) => o.id), years: [i.yearFrom, i.yearTo], sort: i.sort, person: i.person, residual: i.residual };
};

describe('parseIntent: regional shorthand', () => {
  it.each(['kdrama', 'k-drama', 'k drama', 'kdramas', 'K-Dramas', 'korean drama', 'korean dramas', 'korien drama', 'korean dramma'])('%s = Korean drama, series first', (q) => {
    // a K-drama is a Korean scripted series of any genre (Reply 1988 is filed as a comedy), never a reality or talk show
    expect(facets(q)).toMatchObject({ strong: true, genres: [], origins: ['kr'], prefer: 'show', residual: '' });
    expect(parseIntent(q).anyGenres).toEqual(expect.arrayContaining(['drama', 'comedy', 'crime']));
  });
  it.each([
    ['jdrama', 'jp'], ['j-drama', 'jp'], ['cdrama', 'cn'], ['c-drama', 'cn'], ['thai drama', 'th'], ['lakorn', 'th'], ['turkish drama', 'tr'], ['dizi', 'tr'], ['turkish dizi', 'tr'],
  ])('%s = drama series from %s', (q, o) => {
    expect(facets(q)).toMatchObject({ strong: true, genres: [], origins: [o], prefer: 'show' });
    expect(parseIntent(q).anyGenres).toContain('drama');
  });
  it.each([
    ['bollywood', 'bollywood'], ['bolywood', 'bollywood'], ['tollywood', 'tollywood'], ['kollywood', 'kollywood'], ['nollywood', 'ng'], ['korean movies', 'kr'], ['kmovies', 'kr'], ['japanese films', 'jp'],
    ['french films', 'fr'], ['german movies', 'de'], ['spanish series', 'es'], ['mexican movies', 'mx'], ['british comedy', 'gb'], ['nordic noir', 'nordic'], ['scandi noir', 'nordic'], ['telenovelas', 'latam'],
    ['hong kong action', 'hk'], ['brazilian shows', 'br'], ['australian movies', 'au'],
  ])('%s → origin %s', (q, o) => {
    const f = facets(q);
    expect(f.strong).toBe(true);
    expect(f.origins).toContain(o);
    expect(f.residual).toBe('');
  });
  it('kind words set the kind', () => {
    expect(facets('korean movies').kind).toBe('movie');
    expect(facets('spanish series').kind).toBe('show');
    expect(facets('telenovelas').kind).toBe('show');
    expect(facets('kdrama').kind).toBeUndefined(); // films are listed too, after the series
  });
  it('labels read like a person would say it', () => {
    expect(describeIntent(parseIntent('kdrama'))).toBe('K-drama');
    expect(describeIntent(parseIntent('turkish dizi'))).toBe('Turkish drama');
    expect(describeIntent(parseIntent('best korean movies'))).toBe('Korean · Movies · Top rated');
  });
});

describe('parseIntent: genres, moods, years', () => {
  it.each([
    ['horror comedy', ['comedy', 'horror']], ['horor comedy', ['comedy', 'horror']], ['action comedy', ['action', 'comedy']], ['romcom', ['comedy', 'romance']], ['romantic comedies', ['comedy', 'romance']],
    ['sci fi thriller', ['scifi', 'thriller']], ['crime drama', ['crime', 'drama']], ['dramedy', ['comedy', 'drama']], ['documentries', ['documentary']], ['westerns', ['western']],
  ])('%s → every one of %j', (q, g) => {
    expect(facets(q)).toMatchObject({ strong: true, genres: g, residual: '' });
  });
  it('moods are any-of, not all-of', () => {
    expect(facets('feel good movies')).toMatchObject({ strong: true, any: ['comedy', 'family'], genres: [], kind: 'movie' });
  });
  it('TV-only genres', () => {
    expect(facets('reality shows')).toMatchObject({ strong: true, tv: [10764], kind: 'show' });
    expect(facets('soap operas')).toMatchObject({ strong: true, tv: [10766], kind: 'show' });
  });
  it.each([
    ['90s action', [1990, 1999], ['action']], ['80s horror movies', [1980, 1989], ['horror']], ['2000s romcoms', [2000, 2009], ['comedy', 'romance']], ['romcoms from the 2000s', [2000, 2009], ['comedy', 'romance']],
  ])('%s → years %j', (q, y, g) => {
    expect(facets(q)).toMatchObject({ strong: true, years: y, genres: g });
  });
  it('"from 2010" is that year, "since 2010" a range', () => {
    expect(facets('movies from 2010')).toMatchObject({ strong: true, years: [2010, 2010], kind: 'movie' });
    expect(facets('movies since 2010').years).toEqual([2010, undefined]);
  });
  it('a year needs a kind ("2023 movies"); alone it is a title ("1917", "2012")', () => {
    expect(facets('2023 movies')).toMatchObject({ strong: true, years: [2023, 2023], kind: 'movie' });
    expect(facets('1917').strong).toBe(false);
    expect(facets('2012').strong).toBe(false);
  });
  it('sort words beside a facet', () => {
    expect(facets('best horror movies').sort).toBe('score');
    expect(facets('top rated anime')).toMatchObject({ strong: false, weak: true, sort: 'score', residual: 'anime' });
    expect(facets('new korean shows')).toMatchObject({ sort: 'newest', origins: ['kr'], kind: 'show' });
  });
});

describe('parseIntent: residual words go to TMDB (person / studio / keyword)', () => {
  it.each([
    ['a24 horror', 'a24', ['horror']], ['tom hanks comedies', 'tom hanks', ['comedy']], ['blumhouse horror', 'blumhouse', ['horror']], ['jackie chan action movies', 'jackie chan', ['action']],
  ])('%s → residual %s + %j', (q, r, g) => {
    expect(facets(q)).toMatchObject({ strong: true, residual: r, genres: g });
  });
  it('"movies with X" names a person', () => {
    expect(facets('movies with tom hanks')).toMatchObject({ weak: true, kind: 'movie', person: 'tom hanks', residual: '' });
  });
});

describe('parseIntent: titles stay titles', () => {
  it.each(['frozen', 'inception', 'war dogs', 'family guy', 'dark', 'korea', 'the office', 'squid game', 'parasite', 'friends', 'drive', 'heat', 'stranger things', 'a24', 'marvel', 'studio ghibli', 'anime', 'christmas'])('%s is not a facet search on its own', (q) => {
    expect(parseIntent(q).strong).toBe(false);
  });
  it('words that look like facet typos but are common stay as typed', () => {
    expect(facets('2023 movies').origins).toEqual([]); // "movies" is not "kmovies"
    expect(facets('sweet dreams').genres).toEqual([]); // "dreams" is not "dramas"
  });
});

describe('satisfies', () => {
  const kd = parseIntent('kdrama');
  it('checks language, genre and kind by the title\'s own data', () => {
    expect(satisfies({ kind: 'show', year: 2019, genres: ['Drama', 'Comedy'], language: 'ko' }, kd)).toBe(true);
    expect(satisfies({ kind: 'show', year: 2019, genres: ['Comedy'], language: 'ko' }, kd)).toBe(true); // Reply 1988
    expect(satisfies({ kind: 'show', year: 2019, genres: ['Reality'], language: 'ko' }, kd)).toBe(false);
    expect(satisfies({ kind: 'show', year: 2019, genres: ['Drama'], language: 'en' }, kd)).toBe(false);
    expect(satisfies({ kind: 'show', year: 2019, genres: ['Drama'], countries: ['KR'] }, kd)).toBe(true);
    expect(satisfies({ kind: 'show', year: 2019, genres: ['Drama'] }, kd)).toBe('unknown');
  });
  it('years and kinds', () => {
    const i = parseIntent('80s horror movies');
    expect(satisfies({ kind: 'movie', year: 1982, genres: ['Horror'] }, i)).toBe(true);
    expect(satisfies({ kind: 'movie', year: 1992, genres: ['Horror'] }, i)).toBe(false);
    expect(satisfies({ kind: 'show', year: 1982, genres: ['Horror'] }, i)).toBe(false);
  });
  it('series filed under a keyword instead of a genre are left to the list that found them', () => {
    expect(satisfies({ kind: 'show', year: 2018, genres: ['Drama', 'Mystery'] }, parseIntent('horror shows'))).toBe('unknown');
  });
});

describe('countryCode', () => {
  it('reads the names Jellyfin writes', () => {
    expect(countryCode('South Korea')).toBe('KR');
    expect(countryCode('United States of America')).toBe('US');
    expect(countryCode('United Kingdom')).toBe('GB');
    expect(countryCode('Japan')).toBe('JP');
  });
});

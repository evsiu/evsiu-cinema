import { describe, expect, it } from 'vitest';
import { describeQuery, parseQuery, toBrowseFilters } from '../../shared/search/parse';
import { discoverParamsFromQuery } from '../../shared/search/discover';

describe('parseQuery', () => {
  it('plain title stays plain text', () => {
    const p = parseQuery('The Long Meridian');
    expect(p.isNatural).toBe(false);
    expect(p.text).toBe('the long meridian');
    expect(p.genres).toEqual([]);
  });
  it('decades in every spelling', () => {
    expect(parseQuery('90s sci-fi').decade).toBe(1990);
    expect(parseQuery('1990s sci-fi').decade).toBe(1990);
    expect(parseQuery("’80s comedies").decade).toBe(1980);
    expect(parseQuery("80's comedies").decade).toBe(1980);
    expect(parseQuery('2010s thrillers').decade).toBe(2010);
    expect(parseQuery('00s drama').decade).toBe(2000);
    expect(parseQuery('the 70s crime').decade).toBe(1970);
  });
  it('90s sci-fi → decade + genre, no residual text', () => {
    const p = parseQuery('90s sci-fi');
    expect(p).toMatchObject({ decade: 1990, genres: ['scifi'], text: '', isNatural: true });
    expect(describeQuery(p)).toBe('1990s · Sci-Fi');
  });
  it('genre synonyms and moods', () => {
    expect(parseQuery('science fiction movies').genres).toEqual(['scifi']);
    expect(parseQuery('scary movies').genres).toEqual(['horror']);
    expect(parseQuery('feel-good movies').genres).toEqual(['comedy', 'family']);
    expect(parseQuery('whodunit').genres).toEqual(['mystery']);
    expect(parseQuery('docuseries').kind).toBe('show');
    expect(parseQuery('docuseries').genres).toContain('documentary');
  });
  it('typo-tolerant genre words', () => {
    expect(parseQuery('thriler movies').genres).toEqual(['thriller']);
    expect(parseQuery('comdies').genres).toEqual(['comedy']);
  });
  it('movies with <person>', () => {
    const p = parseQuery('movies with Hana Morikawa');
    expect(p).toMatchObject({ kind: 'movie', person: 'hana morikawa', personRole: 'cast', text: '' });
    expect(describeQuery(p)).toBe('Movies · With Hana Morikawa');
  });
  it('directed by <person> with hyphenated surname and trailing filters', () => {
    const p = parseQuery('films directed by Mara Okonkwo-Reyes in 4K');
    expect(p).toMatchObject({ person: 'mara okonkwo-reyes', personRole: 'director', is4k: true, kind: 'movie' });
  });
  it('person + genre: genre words are not swallowed into the name', () => {
    const p = parseQuery('with Elias Thorne westerns');
    expect(p.person).toBe('elias thorne');
    expect(p.genres).toEqual(['western']);
  });
  it('known person without a keyword', () => {
    const p = parseQuery('hana morikawa movies', { people: ['Hana Morikawa', 'Elias Thorne'] });
    expect(p.person).toBe('Hana Morikawa');
    expect(p.kind).toBe('movie');
  });
  it('short / long / explicit runtimes', () => {
    expect(parseQuery('short comedies')).toMatchObject({ runtime: 'short', maxRuntime: 95, genres: ['comedy'] });
    expect(parseQuery('long dramas')).toMatchObject({ runtime: 'long', minRuntime: 150 });
    expect(parseQuery('thrillers under 90 minutes').maxRuntime).toBe(90);
    expect(parseQuery('mysteries under 2 hours').maxRuntime).toBe(120);
  });
  it('4K and on my NAS / on demand', () => {
    expect(parseQuery('4k thrillers on my nas')).toMatchObject({ is4k: true, where: 'nas', genres: ['thriller'] });
    expect(parseQuery('westerns on demand').where).toBe('ondemand');
  });
  it('filler words are dropped only for NL queries', () => {
    expect(parseQuery('show me some funny movies')).toMatchObject({ genres: ['comedy'], kind: 'movie', text: '' });
    expect(parseQuery('Lemon Season').text).toBe('lemon season');
  });
  it('sort words only count with other signals', () => {
    expect(parseQuery('new comedies').sort).toBe('newest');
    expect(parseQuery('best westerns').sort).toBe('score');
    expect(parseQuery('new').isNatural).toBe(false);
  });
  it('year filters', () => {
    expect(parseQuery('thrillers from 2020').yearFrom).toBe(2020);
    expect(parseQuery('dramas before 2000').yearTo).toBe(2000);
    expect(parseQuery('2026 dramas').year).toBe(2026);
  });
  it('maps to browse filters and Seerr discover params', () => {
    const p = parseQuery('short 90s comedies');
    expect(toBrowseFilters(p)).toMatchObject({ genre: 'comedy', decade: 1990, maxRuntime: 95 });
    expect(discoverParamsFromQuery('movie', p)).toEqual({
      genre: '35', primaryReleaseDateGte: '1990-01-01', primaryReleaseDateLte: '1999-12-31', withRuntimeLte: 95, sortBy: 'popularity.desc', voteCountGte: 60,
    });
    expect(discoverParamsFromQuery('show', parseQuery('90s sci-fi shows'))).toMatchObject({ genre: '10765', firstAirDateGte: '1990-01-01' });
  });
});

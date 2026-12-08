// Round 12 live-log fixes: Seerr sometimes hands over a full TMDB URL where a path is expected (178 image 404s on the NAS)
import { describe, expect, it } from 'vitest';
import { tmdbImg, tmdbPath } from '../../server/src/catalog/map';

describe('tmdb image paths', () => {
  it('keeps a plain path, reduces a full URL (with the double slash) to its file', () => {
    expect(tmdbPath('/abc123.jpg')).toBe('/abc123.jpg');
    expect(tmdbPath('https://image.tmdb.org/t/p/original//8aw8amxBvWCLW.jpg')).toBe('/8aw8amxBvWCLW.jpg');
    expect(tmdbPath('https://image.tmdb.org/t/p/w500/logo.svg')).toBe('/logo.svg');
    expect(tmdbPath('')).toBeUndefined();
    expect(tmdbPath('not-an-image')).toBeUndefined();
  });
  it('the proxied src is always tmdb:<size>:/<file> (what the image proxy accepts)', () => {
    const r = tmdbImg('w500', 'https://image.tmdb.org/t/p/original//c4xpfkn2iRVr5.jpg');
    expect(r).toEqual({ kind: 'url', url: `/api/img?src=${encodeURIComponent('tmdb:w500:/c4xpfkn2iRVr5.jpg')}` });
  });
});

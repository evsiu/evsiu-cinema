import { describe, expect, it } from 'vitest';
import { badgesFromArr, noQualityBadges, showBadgesFromArr } from '../../server/src/catalog/map';
import { ArrTruth } from '../../server/src/arr/arrtruth';

describe('quality labels from Radarr / Sonarr file info (copies Jellyfin never probed)', () => {
  it('reads Radarr names', () => {
    expect(badgesFromArr({ resolution: '3840x2160', videoDynamicRangeType: 'DV HDR10', audioCodec: 'TrueHD Atmos', subtitles: 'English / Spanish' })).toEqual(['4K', 'Dolby Vision', 'CC', 'Atmos']);
    expect(badgesFromArr({ resolution: '3840x2160', videoDynamicRangeType: 'DV HDR10Plus', audioCodec: 'DTS-HD MA' })).toEqual(['4K', 'Dolby Vision', 'HDR10+', 'DTS-HD MA']);
    expect(badgesFromArr({ resolution: '3840x1600', videoDynamicRangeType: 'HDR10', audioCodec: 'DTS-X' })).toEqual(['4K', 'HDR10', 'DTS:X']);
    expect(badgesFromArr({ resolution: '1920x1080', videoDynamicRangeType: '', audioCodec: 'EAC3', subtitles: '' })).toEqual([]);
    expect(badgesFromArr({ resolution: '1920x1080', videoDynamicRangeType: 'HLG', audioCodec: 'EAC3 Atmos' })).toEqual(['HDR10', 'Atmos']);
    expect(badgesFromArr(undefined)).toEqual([]);
  });

  it('a show keeps the labels most episodes share', () => {
    const uhd = { resolution: '3840x2160', videoDynamicRangeType: 'DV HDR10', audioCodec: 'EAC3 Atmos' };
    const hd = { resolution: '1920x1080', videoDynamicRangeType: '', audioCodec: 'EAC3' };
    expect(showBadgesFromArr([uhd, uhd, hd])).toEqual(['4K', 'Dolby Vision', 'Atmos']);
    expect(showBadgesFromArr([hd, hd, uhd])).toEqual([]);
    expect(showBadgesFromArr([undefined])).toEqual([]);
  });

  it('only fills in when Jellyfin said nothing about picture or sound', () => {
    expect(noQualityBadges(undefined)).toBe(true);
    expect(noQualityBadges(['CC'])).toBe(true);
    expect(noQualityBadges(['4K', 'CC'])).toBe(false);
  });

  it('ArrTruth: movies from the /movie list, shows from episodefile (cached)', async () => {
    const calls: string[] = [];
    const json = (b: unknown) => new Response(JSON.stringify(b), { status: 200, headers: { 'content-type': 'application/json' } });
    const fetchImpl = (async (u: string) => {
      calls.push(u);
      if (u.includes('/api/v3/movie')) return json([
        { id: 1, tmdbId: 10, hasFile: true, monitored: true, movieFile: { mediaInfo: { resolution: '3840x2160', videoDynamicRangeType: 'DV HDR10', audioCodec: 'TrueHD Atmos' } } },
        { id: 2, tmdbId: 11, hasFile: false, monitored: true },
      ]);
      if (u.includes('/api/v3/series')) return json([{ id: 7, tmdbId: 20, monitored: true, statistics: { episodeCount: 2, episodeFileCount: 2 } }]);
      if (u.includes('/api/v3/queue')) return json({ records: [] });
      if (u.includes('/api/v3/episodefile')) return json([{ mediaInfo: { resolution: '3840x2160', videoDynamicRangeType: 'HDR10', audioCodec: 'DTS-HD MA' } }]);
      return new Response('', { status: 404 });
    }) as unknown as typeof fetch;
    const e = { url: 'http://arr', apiKey: 'k' };
    const t = new ArrTruth({ radarr: e, sonarr: e }, fetchImpl);
    expect(await t.badges('movie', 10)).toEqual(['4K', 'Dolby Vision', 'Atmos']);
    expect(await t.badges('movie', 11)).toBeUndefined();
    expect(await t.badges('tv', 20)).toEqual(['4K', 'HDR10', 'DTS-HD MA']);
    await t.badges('tv', 20);
    expect(calls.filter((c) => c.includes('episodefile')).length).toBe(1);
    expect(calls.find((c) => c.includes('episodefile'))).toContain('seriesId=7');
    expect(await t.badges('tv', 99)).toBeUndefined();
  });
});

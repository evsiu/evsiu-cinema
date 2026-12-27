// Live TV recordings (Jellyfin DVR) and sports libraries are not films or series. As read on the NAS on 6 Dec 2026, the "Recordings"
// library (/config/data/livetv/recordings) made "Live: SportsCenter (1979)" a film and "Live: Countdown to Election Night (0)" a show in
// Browse "On your NAS", Ready to play and search. These are the folder rules that keep them out.
import { describe, expect, it } from 'vitest';
import { isNonCatalogFolder, isSportsFolder, isVersionFile, underAny } from '../../server/src/upstream/jellyfin';

// the NAS's virtual folders, as /Library/VirtualFolders returned them (6 Dec 2026)
const NAS = [
  { Name: 'Recordings', CollectionType: null, Locations: ['/config/data/livetv/recordings'] },
  { Name: 'Music', CollectionType: 'music', Locations: ['/media/music'] },
  { Name: 'Shows', CollectionType: 'tvshows', Locations: ['/media/tv'] },
  { Name: 'Movies', CollectionType: 'movies', Locations: ['/media/movies'] },
  { Name: 'Sports', CollectionType: 'tvshows', Locations: ['/media/sports'] },
];

describe('which libraries are not the film / series catalogue', () => {
  it('Recordings and Sports are left out; Movies, Shows (and Music, never asked for) are not', () => {
    expect(NAS.filter(isNonCatalogFolder).map((f) => f.Name)).toEqual(['Recordings', 'Sports']);
  });
  it('a DVR folder is known by its path whatever it is called, and a Windows path too', () => {
    expect(isNonCatalogFolder({ Name: 'DVR', Locations: ['C:\\ProgramData\\Jellyfin\\Server\\data\\livetv\\recordings'] })).toBe(true);
    expect(isNonCatalogFolder({ Name: 'Recorded films', CollectionType: 'movies', Locations: ['/media/movies'] })).toBe(false);
  });
  it('the small library of one version of a film is left out, one a person named alike is not', () => {
    for (const Name of ['Film version evsiu-cut-383498-superduper-my4u1lhf1', 'Film versions']) expect(isNonCatalogFolder({ Name, CollectionType: 'movies', Locations: ['/mnt/remote/altmount/complete'] }), Name).toBe(true);
    expect(isNonCatalogFolder({ Name: 'Film version favourites', CollectionType: 'movies', Locations: ['/media/fav'] })).toBe(false);
  });
  it('the Sports rule is the one the Sports page uses', () => {
    expect(isSportsFolder({ Name: 'Sports', Locations: ['/media/sports'] })).toBe(true);
    expect(isSportsFolder({ Name: 'Shows', Locations: ['/media/tv'] })).toBe(false);
  });
});

it('a fetched version is known by its folder, also after its library is gone', () => {
  expect(isVersionFile('/mnt/remote/altmount/complete/evsiu-cut-120-extended-my4uafv21/film.mkv')).toBe(true);
  expect(isVersionFile('/media/movies/Film (2001)/evsiu-cut-notes.mkv')).toBe(false);
  expect(isVersionFile(undefined)).toBe(false);
});

describe('underAny', () => {
  const roots = ['/config/data/livetv/recordings', '/media/sports/'];
  it('matches files under a root, not a sibling with the same prefix', () => {
    expect(underAny('/config/data/livetv/recordings/Live  SportsCenter/Live  SportsCenter 2026_11_04_23_05_00.ts', roots)).toBe(true);
    expect(underAny('/config/data/livetv/recordings/Live  Countdown to Election Night', roots)).toBe(true);
    expect(underAny('/media/sports/NFL/Season 2026/x.mkv', roots)).toBe(true);
    expect(underAny('/media/sports-docs/x.mkv', roots)).toBe(false);
    expect(underAny('/media/tv/Percy Jackson and the Olympians (2023)', roots)).toBe(false);
    expect(underAny(undefined, roots)).toBe(false);
  });
});

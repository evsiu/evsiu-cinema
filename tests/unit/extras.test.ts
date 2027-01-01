import { describe, expect, it } from 'vitest';
import { extraVideos, videoShelves, videoType, withSeasonVideos } from '../../shared/facts';

describe('extra videos on a title page', () => {
  const v = (key: string, type: string, name = type) => ({ key, name, type, site: 'YouTube' });
  const many = (n: number, type: string, tag: string) => Array.from({ length: n }, (_, i) => v(`${tag}${String(i).padStart(10, '0')}`, type));
  it('lists every YouTube video TMDB has (other trailers too), except the one the Trailer button plays', () => {
    const d = { relatedVideos: [v('AAAAAAAAAAA', 'Trailer'), v('BBBBBBBBBBB', 'Trailer', 'Trailer 2'), v('CCCCCCCCCCC', 'Clip'), v('DDDDDDDDDDD', 'Featurette'), v('EEEEEEEEEEE', 'Teaser'), { key: 'x', name: 'n', type: 'Trailer', site: 'Vimeo' }] };
    expect(extraVideos(d, 'AAAAAAAAAAA').map((x) => x.key)).toEqual(['BBBBBBBBBBB', 'EEEEEEEEEEE', 'CCCCCCCCCCC', 'DDDDDDDDDDD']);
    expect(extraVideos(d).length).toBe(5);
  });
  it('keeps more than a dozen', () => {
    expect(extraVideos({ relatedVideos: many(30, 'Clip', 'K') }).length).toBe(30);
  });
  it('knows a deleted scene and a gag reel by their names, which TMDB types as clips and featurettes', () => {
    for (const n of ['Deleted Scene: The Dinner', 'Deleted Scenes', 'Deleted & Extended Scenes', 'Extended Scene', 'Alternate Ending', 'Alternate Opening Scene', 'Deleted Footage', 'Scène coupée', 'Escena eliminada', 'Gelöschte Szenen'])
      expect(videoType('Clip', n), n).toBe('Deleted Scene');
    for (const n of ['Gag Reel', 'Bloopers', 'Season 2 Outtakes']) expect(videoType('Featurette', n), n).toBe('Bloopers');
    for (const n of ['Opening Scene', 'Extended Clip', 'The Deleted: a look inside', 'Extended Look']) expect(videoType('Clip', n), n).toBe('Clip');
    expect(videoType('Trailer', 'Alternate Ending Trailer')).toBe('Trailer');
    expect(videoType('Recap', 'Deleted Scene')).toBeUndefined();
  });
  it('a title with a hundred trailers still lists its extras', () => {
    const { clips, extras } = videoShelves(extraVideos({ relatedVideos: [...many(100, 'Trailer', 'T'), ...many(9, 'Featurette', 'F'), v('DELETEDSCN1', 'Clip', 'Deleted Scene')] }));
    expect(clips.length).toBe(60);
    expect(extras.length).toBe(10);
    expect(extras[0]).toMatchObject({ key: 'DELETEDSCN1', type: 'Deleted Scene' });
  });
  it('an extra stays listed when the Trailer button had nothing else to play', () => {
    expect(extraVideos({ relatedVideos: [v('DDDDDDDDDDD', 'Featurette')] }, 'DDDDDDDDDDD').length).toBe(1);
  });
  it("adds the seasons' own videos once each, saying the season", () => {
    const own = extraVideos({ relatedVideos: [v('AAAAAAAAAAA', 'Teaser')] });
    const all = withSeasonVideos(own, [{ season: 2, videos: [v('CCCCCCCCCCC', 'Featurette', 'Gag Reel')] }, { season: 1, videos: [v('AAAAAAAAAAA', 'Teaser'), v('BBBBBBBBBBB', 'Clip'), v('TTTTTTTTTTT', 'Trailer')] }], 'TTTTTTTTTTT');
    expect(all).toEqual([
      { key: 'AAAAAAAAAAA', name: 'Teaser', type: 'Teaser' },
      { key: 'BBBBBBBBBBB', name: 'Clip', type: 'Clip', season: 1 },
      { key: 'CCCCCCCCCCC', name: 'Gag Reel', type: 'Bloopers', season: 2 },
    ]);
  });
});

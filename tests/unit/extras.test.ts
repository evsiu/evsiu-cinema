import { describe, expect, it } from 'vitest';
import { extraVideos } from '../../shared/facts';

describe('extra videos on a title page', () => {
  const v = (key: string, type: string, name = type) => ({ key, name, type, site: 'YouTube' });
  it('lists every YouTube video TMDB has (other trailers too), except the one the Trailer button plays', () => {
    const d = { relatedVideos: [v('AAAAAAAAAAA', 'Trailer'), v('BBBBBBBBBBB', 'Trailer', 'Trailer 2'), v('CCCCCCCCCCC', 'Clip'), v('DDDDDDDDDDD', 'Featurette'), v('EEEEEEEEEEE', 'Teaser'), { key: 'x', name: 'n', type: 'Trailer', site: 'Vimeo' }] };
    expect(extraVideos(d, 'AAAAAAAAAAA').map((x) => x.key)).toEqual(['BBBBBBBBBBB', 'EEEEEEEEEEE', 'CCCCCCCCCCC', 'DDDDDDDDDDD']);
    expect(extraVideos(d).length).toBe(5);
  });
  it('keeps more than a dozen', () => {
    const many = Array.from({ length: 30 }, (_, i) => v(`K${String(i).padStart(10, '0')}`, 'Clip'));
    expect(extraVideos({ relatedVideos: many }).length).toBe(30);
  });
});

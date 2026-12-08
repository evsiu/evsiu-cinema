import { describe, expect, it } from 'vitest';
import { pickBackdrop } from '../../server/src/images/logos';

const b = (file_path: string, o: Record<string, unknown> = {}) => ({ file_path, iso_639_1: null, vote_average: 5, vote_count: 3, width: 1920, height: 1080, ...o });
const UHD = { width: 3840, height: 2160 };

describe('page backdrop pick', () => {
  it('Coco: a 1080p default loses to the best-liked 4K frame', () => {
    const list = [b('/def.jpg', { vote_average: 7.54, vote_count: 8 }), b('/uhd1.jpg', { vote_average: 7.05, vote_count: 10, ...UHD }), b('/uhd2.jpg', { vote_average: 6.72, vote_count: 6, ...UHD }), b('/uhd3.jpg', { vote_average: 6.38, vote_count: 21, ...UHD })];
    expect(pickBackdrop(list, '/def.jpg')).toBe('/uhd1.jpg');
  });
  it('Seven Havens: a sharp (QHD+) textless default stays even when a 4K twin has the same votes', () => {
    const list = [b('/def.jpg', { vote_average: 3.33, vote_count: 1, width: 2880, height: 1620 }), b('/twin.jpg', { vote_average: 3.33, vote_count: 1, ...UHD })];
    expect(pickBackdrop(list, '/def.jpg')).toBe('/def.jpg');
  });
  it('a lettered default is replaced by a textless frame; textless beats a better-voted lettered one', () => {
    expect(pickBackdrop([b('/def.jpg', { iso_639_1: 'en', vote_average: 9, vote_count: 50, ...UHD }), b('/clean.jpg', { vote_average: 6, vote_count: 8 })], '/def.jpg')).toBe('/clean.jpg');
  });
  it('skips small and odd-shaped frames; one lone vote does not win', () => {
    expect(pickBackdrop([b('/small.jpg', { width: 1280, height: 720, vote_average: 9 }), b('/tall.jpg', { width: 1000, height: 1500 }), b('/ok.jpg')])).toBe('/ok.jpg');
    expect(pickBackdrop([b('/lone.jpg', { vote_average: 10, vote_count: 1 }), b('/liked.jpg', { vote_average: 7.5, vote_count: 40 })])).toBe('/liked.jpg');
  });
  it('nothing textless on file: the lettered default stays; nothing qualifies: undefined', () => {
    expect(pickBackdrop([b('/def.jpg', { iso_639_1: 'en', ...UHD })], '/def.jpg')).toBe('/def.jpg');
    expect(pickBackdrop([b('/s.jpg', { width: 800, height: 450 })])).toBeUndefined();
    expect(pickBackdrop(undefined)).toBeUndefined();
  });
});

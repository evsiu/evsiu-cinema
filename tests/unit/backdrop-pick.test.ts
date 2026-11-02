import { describe, expect, it } from 'vitest';
import { pickBackdrop } from '../../server/src/logos';

const b = (file_path: string, o: Record<string, unknown> = {}) => ({ file_path, iso_639_1: null, vote_average: 5, vote_count: 3, width: 1920, height: 1080, ...o });

describe('page backdrop pick', () => {
  it('textless beats a better-voted lettered image', () => {
    expect(pickBackdrop([b('/en.jpg', { iso_639_1: 'en', vote_average: 9, vote_count: 50 }), b('/none.jpg', { vote_average: 5.5, vote_count: 10 })])).toBe('/none.jpg');
  });
  it('skips small and odd-shaped frames', () => {
    expect(pickBackdrop([b('/small.jpg', { width: 1280, height: 720, vote_average: 9 }), b('/tall.jpg', { width: 1000, height: 1500 }), b('/ok.jpg')])).toBe('/ok.jpg');
  });
  it('one lone vote does not beat a well-voted frame; resolution breaks ties up to 2560', () => {
    expect(pickBackdrop([b('/lone.jpg', { vote_average: 10, vote_count: 1 }), b('/liked.jpg', { vote_average: 7.5, vote_count: 40 })])).toBe('/liked.jpg');
    expect(pickBackdrop([b('/hd.jpg'), b('/qhd.jpg', { width: 2560, height: 1440 })])).toBe('/qhd.jpg');
  });
  it('keeps the shown art when it is sharp and textless; replaces a lettered or small one', () => {
    expect(pickBackdrop([b('/shown.jpg', { vote_average: 5 }), b('/better.jpg', { vote_average: 8, vote_count: 30 })], '/shown.jpg')).toBe('/shown.jpg');
    expect(pickBackdrop([b('/shown.jpg', { iso_639_1: 'en', vote_average: 9, vote_count: 50 }), b('/clean.jpg', { vote_average: 6, vote_count: 8 })], '/shown.jpg')).toBe('/clean.jpg');
    expect(pickBackdrop([b('/shown.jpg', { width: 1280, height: 720 }), b('/clean.jpg')], '/shown.jpg')).toBe('/clean.jpg');
    // nothing textless on file: the lettered default stays
    expect(pickBackdrop([b('/shown.jpg', { iso_639_1: 'en' })], '/shown.jpg')).toBe('/shown.jpg');
  });
  it('nothing qualifies: undefined (the default backdrop stays)', () => {
    expect(pickBackdrop([b('/s.jpg', { width: 800, height: 450 })])).toBeUndefined();
    expect(pickBackdrop(undefined)).toBeUndefined();
  });
});

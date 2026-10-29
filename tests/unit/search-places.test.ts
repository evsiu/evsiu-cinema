import { describe, expect, it } from 'vitest';
import { placesMatching } from '../../shared/search/places';

describe('placesMatching', () => {
  it('finds a studio page by name', () => {
    expect(placesMatching('ghibli').some((p) => p.kind === 'brand')).toBe(true);
  });
  it('ignores very short queries', () => {
    expect(placesMatching('a')).toEqual([]);
  });
  it('kids profiles only get kid-safe places', () => {
    const all = placesMatching('horror');
    const kids = placesMatching('horror', { kids: true });
    expect(kids.length).toBeLessThanOrEqual(all.length);
    expect(kids.find((p) => p.title.toLowerCase().includes('horror'))).toBeUndefined();
  });
});

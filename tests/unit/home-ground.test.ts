import { describe, expect, it } from 'vitest';
import { homeGround } from '../../server/src/sports/espn';

describe('homeGround', () => {
  it('is the venue a team plays at most often, city stripped', () => {
    const g = [{ venue: 'Anfield · Liverpool' }, { venue: 'Old Trafford · Manchester' }, { venue: 'Anfield · Liverpool' }, { venue: 'Emirates Stadium · London' }, { venue: 'Anfield · Liverpool' }];
    expect(homeGround(g)).toBe('Anfield');
  });
  it('needs a venue seen at least twice', () => {
    expect(homeGround([{ venue: 'A' }, { venue: 'B' }, {}])).toBeUndefined();
    expect(homeGround([])).toBeUndefined();
  });
});

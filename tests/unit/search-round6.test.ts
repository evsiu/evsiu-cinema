import { describe, expect, it } from 'vitest';
import { nearEntity } from '../../shared/search/entities';

describe('search round 6: a studio typed a letter off', () => {
  it('finds the entity one slip away', () => {
    expect(nearEntity('studio gibli')?.id).toBe('ghibli');
    expect(nearEntity('dremworks')?.id).toBe('dreamworks');
    expect(nearEntity('lucasflim')?.id).toBe('lucasfilm');
  });
  it('never for an exact name or a short word', () => {
    expect(nearEntity('studio ghibli')).toBeUndefined();
    expect(nearEntity('hbo')).toBeUndefined();
    expect(nearEntity('a24')).toBeUndefined();
    expect(nearEntity('bat')).toBeUndefined();
  });
});

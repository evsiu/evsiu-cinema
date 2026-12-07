// R13 (sports audit, Dec 2026): the initials badge that replaces a missing portrait must read as a disc in the team colour. A near-black team
// colour (Venezia is #000000 in ESPN's feed) vanished on the dark page, so it falls back to the neutral slate.
import { describe, expect, it } from 'vitest';
import { badgeRgb, heroColors } from '../../web/src/components/teamColours';

describe('initials badge colour', () => {
  it('keeps a readable team colour', () => {
    expect(badgeRgb('c8102e')).not.toBe('58,74,107');
    expect(badgeRgb('1d428a')).not.toBe('58,74,107');
  });
  it('replaces black or near-black with the neutral slate', () => {
    expect(badgeRgb('#000000')).toBe('58,74,107');
    expect(heroColors('000000').ar).toBe('0,0,0'); // the hero wash keeps the real colour
    expect(badgeRgb('000000')).toBe('58,74,107');
  });
  it('no colour gives a visible fill', () => {
    const [r, g, b] = badgeRgb(undefined).split(',').map(Number) as [number, number, number];
    expect(0.2126 * r + 0.7152 * g + 0.0722 * b).toBeGreaterThanOrEqual(40);
  });
});

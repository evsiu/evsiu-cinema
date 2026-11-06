import { describe, expect, it } from 'vitest';
import { artShape, DEFAULT_FOCAL, focalOf, focalPos } from '../../web/src/art/fit';

describe('artShape', () => {
  it('classifies by natural aspect', () => {
    expect(artShape(600, 900)).toBe('portrait');
    expect(artShape(500, 1000)).toBe('portrait');
    expect(artShape(800, 800)).toBe('square');
    expect(artShape(1000, 1100)).toBe('square');
    expect(artShape(1920, 1080)).toBe('land');
    expect(artShape(800, 600)).toBe('land');
    expect(artShape(1920, 803)).toBe('wide');
    expect(artShape(1200, 502)).toBe('wide');
  });
  it('is undefined for an image with no size', () => {
    expect(artShape(0, 0)).toBeUndefined();
    expect(artShape(100, 0)).toBeUndefined();
  });
});

describe('focal point', () => {
  it('defaults to the upper middle so a head near the top edge is kept', () => {
    expect(DEFAULT_FOCAL).toEqual({ x: 0.5, y: 0.22 });
  });
  it('clamps and formats a picture\'s own focal point', () => {
    expect(focalOf({ x: 1.4, y: -2 })).toEqual({ x: 1, y: 0 });
    expect(focalPos({ x: 0.3, y: 0.125 })).toBe('30% 13%');
    expect(focalPos(undefined)).toBeUndefined();
    expect(focalOf({ x: Number.NaN, y: 0.2 })).toBeUndefined();
  });
});

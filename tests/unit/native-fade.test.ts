// The Fire TV's native trailer sits behind a hole in the page; the banner art's edge fade (a CSS mask) can't reach it, so the hole
// paints the inverse of that mask in the page colour (nativePreview.ts fadeOver). Same look as the masked art, no hard line.
import { describe, expect, it } from 'vitest';
import { fadeOver } from '../../web/src/native/nativePreview';

describe('fadeOver (native preview edge fade)', () => {
  it('turns the banner mask into a page-colour overlay: opaque mask = clear overlay, clear mask = page colour', () => {
    const mask = 'linear-gradient(rgb(0, 0, 0) 0%, rgb(0, 0, 0) 68%, rgba(0, 0, 0, 0.78) 77%, rgba(0, 0, 0, 0.45) 86%, rgba(0, 0, 0, 0.14) 94%, rgba(0, 0, 0, 0) 100%)';
    expect(fadeOver(mask, 'rgb(14, 15, 20)')).toBe(
      'linear-gradient(rgba(14, 15, 20, 0) 0%, rgba(14, 15, 20, 0) 68%, rgba(14, 15, 20, 0.22) 77%, rgba(14, 15, 20, 0.55) 86%, rgba(14, 15, 20, 0.86) 94%, rgba(14, 15, 20, 1) 100%)',
    );
  });
  it('keeps the direction / shape and handles the space syntax', () => {
    expect(fadeOver('linear-gradient(90deg, rgb(0 0 0 / 0) 0%, rgb(0 0 0) 20%)', 'rgb(1, 2, 3)')).toBe('linear-gradient(90deg, rgba(1, 2, 3, 1) 0%, rgba(1, 2, 3, 0) 20%)');
    expect(fadeOver('radial-gradient(rgb(0, 0, 0) 50%, rgba(0, 0, 0, 0) 100%)', 'rgb(0, 0, 0)')).toBe('radial-gradient(rgba(0, 0, 0, 0) 50%, rgba(0, 0, 0, 1) 100%)');
  });
  it('several mask layers, an image mask or an unreadable colour: no overlay (plain hole, as before)', () => {
    expect(fadeOver('linear-gradient(rgb(0, 0, 0), rgba(0, 0, 0, 0)), linear-gradient(90deg, rgb(0, 0, 0), rgba(0, 0, 0, 0))', 'rgb(0, 0, 0)')).toBeNull();
    expect(fadeOver('url("m.svg")', 'rgb(0, 0, 0)')).toBeNull();
    expect(fadeOver('none', 'rgb(0, 0, 0)')).toBeNull();
    expect(fadeOver('linear-gradient(rgb(0, 0, 0), rgba(0, 0, 0, 0))', 'transparent')).toBeNull();
  });
});

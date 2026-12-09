import { describe, expect, it } from 'vitest';
import { pictureClick } from '../../web/src/player/pictureClick';

describe('click on the picture', () => {
  it('a mouse click plays / pauses (like YouTube)', () => {
    expect(pictureClick({ pointer: 'mouse', detail: 1, hoverNone: false, menuOpen: false })).toBe('toggle');
  });
  it('a tap on a touch screen shows / hides the controls', () => {
    expect(pictureClick({ pointer: 'touch', detail: 1, hoverNone: true, menuOpen: false })).toBe('controls');
    expect(pictureClick({ pointer: 'pen', detail: 1, hoverNone: false, menuOpen: false })).toBe('controls');
    expect(pictureClick({ pointer: '', detail: 1, hoverNone: true, menuOpen: false })).toBe('controls');
  });
  it('a TV remote OK (click without a pointer) never toggles', () => {
    expect(pictureClick({ pointer: 'mouse', detail: 0, hoverNone: false, menuOpen: false })).toBe('controls');
  });
  it('with a menu open the first click only closes it', () => {
    expect(pictureClick({ pointer: 'mouse', detail: 1, hoverNone: false, menuOpen: true })).toBe('close-menus');
  });
});

import { readFileSync, readdirSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { railRevealLeft } from '../../web/src/nav/railReveal';

const base = { offsetLeft: 1500, offsetWidth: 200, scrollLeft: 0, clientWidth: 1000, gutter: 40 };

describe('rail focus reveal', () => {
  it('D-pad focus off the right edge scrolls just enough to show the card, its gutter and a peek of the next card', () => {
    expect(railRevealLeft({ ...base, byTouch: false })).toBe(800);
  });
  it('a card just past the right edge moves the rail by about one card, not by a screen', () => {
    expect(railRevealLeft({ ...base, offsetLeft: 800, scrollLeft: 0, byTouch: false })).toBe(100);
  });
  it('a visible card is left alone', () => {
    expect(railRevealLeft({ ...base, offsetLeft: 300, byTouch: false })).toBeNull();
  });
  it('a card left of the gutter scrolls back, never below 0', () => {
    expect(railRevealLeft({ ...base, offsetLeft: 20, scrollLeft: 400, byTouch: false })).toBe(0);
  });
  it('touch focus never scrolls the rail (it would cancel the flick)', () => {
    expect(railRevealLeft({ ...base, byTouch: true })).toBeNull();
  });
});

describe('rail CSS', () => {
  it('no stylesheet uses mandatory horizontal snapping (it traps touch flicks)', () => {
    const dir = new URL('../../web/src/styles/', import.meta.url);
    for (const f of readdirSync(dir).filter((n) => n.endsWith('.css'))) {
      expect(readFileSync(new URL(f, dir), 'utf8'), f).not.toMatch(/scroll-snap-type:\s*x\s+mandatory/);
    }
  });
});

describe('touch never arms the focus dwell (expanded panel) of a tapped card', () => {
  it('tileDwell returns early for focus from a finger', () => {
    const src = readFileSync('web/src/components/Preview.tsx', 'utf8');
    const fn = src.slice(src.indexOf('export function tileDwell'), src.indexOf('function armTile'));
    expect(fn).toMatch(/if \(byFocus && inputIsTouch\(\)\) return;/);
    // ... and the guard sits before anything is armed
    expect(fn.indexOf('inputIsTouch')).toBeLessThan(fn.indexOf('armTile('));
  });
});

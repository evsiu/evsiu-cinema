// D-pad target selection (web/src/nav/dpad.ts) on fixture rectangles, including the patterns the audit found failing with the
// engine's sibling-section scoring: a rail → rail move landing on the remembered first card instead of the card below, an
// in-line neighbour passed over, a short row jumped over, the top bar swallowing a move that has a nearer row.
import { describe, expect, it } from 'vitest';
import { pickNext, type Box, type Cand, type Dir } from '../../web/src/nav/dpad';

const box = (l: number, t: number, w: number, h: number): Box => ({ l, t, r: l + w, b: t + h });
const c = (key: string, l: number, t: number, w: number, h: number): Cand => ({ key, box: box(l, t, w, h) });
const go = (cands: Cand[], from: string, dir: Dir, prefer?: string | null, viewportW = 1920): string | null => {
  const f = cands.find((x) => x.key === from)!;
  return pickNext(f.box, dir, cands.filter((x) => x !== f), { viewportW, prefer });
};

/** n cards of w × h from x0, gap 24 */
const rail = (name: string, y: number, n: number, x0 = 100, w = 200, h = 300): Cand[] => Array.from({ length: n }, (_, i) => c(`${name}-${i}`, x0 + i * (w + 24), y, w, h));

describe('rails', () => {
  const cands = [...rail('A', 100, 8), ...rail('B', 500, 8), ...rail('C', 900, 8)];
  it('Right / Left step one card along the row', () => {
    expect(go(cands, 'A-3', 'right')).toBe('A-4');
    expect(go(cands, 'A-3', 'left')).toBe('A-2');
  });
  it('Down lands on the card below, not the remembered first card of the next rail (the audit’s ROW-trending-4 → ROW-cat-action-0)', () => {
    expect(go(cands, 'A-4', 'down')).toBe('B-4');
    expect(go(cands, 'B-6', 'down')).toBe('C-6');
    expect(go(cands, 'C-2', 'up')).toBe('B-2');
  });
  it('never skips a row: Down from the last visible row ends, Up from the first ends', () => {
    expect(go(cands, 'C-2', 'down')).toBeNull();
    expect(go(cands, 'A-2', 'up')).toBeNull();
  });
  it('an off-screen rail card is reached by Right, never by Down / Up', () => {
    const wide = [...rail('A', 100, 12), ...rail('B', 500, 12)]; // cards 8..11 are beyond 1920
    expect(go(wide, 'A-7', 'right')).toBe('A-8');
    expect(go(wide, 'A-7', 'down')).toBe('B-7');
  });
  it('coming straight back lands where you came from, even if another card is closer (hero Play → card → Up)', () => {
    const cands = [c('play', 100, 100, 160, 56), c('info', 280, 100, 56, 56), c('card0', 100, 260, 200, 300), c('card1', 324, 260, 200, 300)];
    expect(go(cands, 'info', 'down')).toBe('card0'); // overlaps card0 by 20 px of its 56, card1 not at all — nearest centre
    expect(go(cands, 'card0', 'up', 'info')).toBe('info');
    expect(go(cands, 'card0', 'up')).toBe('play'); // without the memory: the closest by centre
  });
  it('the way back lands where you came from when rows are offset', () => {
    // row B starts half a card to the right of row A: A-2 and A-3 both overlap B-2; B-2 Up is A-3 or A-2 by closeness, but after
    // A-2 Down → B-2, B-2 Up must return to A-2
    const off = [...rail('A', 100, 6), ...rail('B', 500, 6, 160)];
    const down = go(off, 'A-2', 'down')!;
    expect(go(off, down, 'up', 'A-2')).toBe('A-2');
  });
});

describe('rows of different widths', () => {
  it('Down from a wide card goes to the closest card of the row below, not the first', () => {
    const cands = [c('wide', 100, 100, 900, 200), c('x0', 100, 400, 200, 200), c('x1', 324, 400, 200, 200), c('x2', 548, 400, 200, 200), c('x3', 772, 400, 200, 200)];
    expect(go(cands, 'wide', 'down')).toBe('x2'); // centre 550 — the card right under it
  });
  it('a short row is not jumped over: Down from the far right lands on its nearest chip', () => {
    const cands = [c('card', 1500, 100, 200, 300), c('chip0', 100, 450, 120, 50), c('chip1', 244, 450, 120, 50), ...rail('far', 600, 8)];
    expect(go(cands, 'card', 'down')).toBe('chip1');
    expect(go(cands, 'chip1', 'down')).toBe('far-0'); // overlaps 56 px of chip1 vs 40 px for far-1; centre 104 vs 120 away
  });
});

describe('Left / Right keep to the row', () => {
  it('an in-line neighbour is never skipped for a closer unaligned one in another row', () => {
    // a title page: buttons row, with a row of tall tiles right below that starts a bit to the right
    const cands = [c('play', 100, 100, 160, 56), c('list', 280, 100, 56, 56), c('more', 356, 100, 56, 56), c('tile', 330, 180, 300, 170)];
    expect(go(cands, 'list', 'right')).toBe('more');
    expect(go(cands, 'play', 'right')).toBe('list');
    expect(go(cands, 'more', 'left')).toBe('list');
  });
  it('the focused element’s own scale does not matter: neighbours in a dense strip are all reachable (search keyboard "H")', () => {
    const keys = Array.from({ length: 12 }, (_, i) => c(`k${i}`, 100 + i * 40, 50, 36, 48));
    for (let i = 0; i < 11; i++) expect(go(keys, `k${i}`, 'right')).toBe(`k${i + 1}`);
    for (let i = 11; i > 0; i--) expect(go(keys, `k${i}`, 'left')).toBe(`k${i - 1}`);
  });
  it('a tall poster beside small buttons: Right reaches the button closest to its middle, Down does not go to a button beside it', () => {
    const cands = [c('poster', 100, 100, 300, 450), c('b1', 450, 150, 160, 56), c('b2', 450, 230, 160, 56), c('below', 100, 620, 300, 100)];
    expect(go(cands, 'poster', 'right')).toBe('b2'); // the one closest to the poster's middle
    expect(go(cands, 'poster', 'down')).toBe('below');
  });
  it('nothing further along the row: the nearest element about one row off, not a far diagonal', () => {
    const near = [c('a', 100, 100, 200, 60), c('b', 320, 170, 200, 60)];
    expect(go(near, 'a', 'right')).toBe('b');
    const far = [c('a', 100, 100, 200, 60), c('z', 400, 700, 200, 60)];
    expect(go(far, 'a', 'right')).toBeNull();
  });
  it('Right at the end of the row ends there', () => {
    const cands = rail('A', 100, 4);
    expect(go(cands, 'A-3', 'right')).toBeNull();
    expect(go(cands, 'A-0', 'left')).toBeNull();
  });
});

describe('top bar and nearest row', () => {
  const tabs = ['Search', 'Home', 'Movies', 'Shows', 'Sports', 'Live'].map((n, i) => c(`TAB-${n}`, 500 + i * 140, 30, 120, 50));
  const pills = [c('pill-find', 100, 140, 400, 56), c('pill-a', 520, 140, 120, 56), c('pill-b', 660, 140, 120, 56)];
  const cards = rail('R', 260, 8);
  const all = [...tabs, ...pills, ...cards];
  it('Up goes to the nearest row above (the pills), and Down from a tab goes to the nearest below', () => {
    expect(go(all, 'R-2', 'up')).toBe('pill-a'); // card centre 524 is closest to pill-a (centre 580)? pill-find centre is 300
    expect(go(all, 'TAB-Search', 'down')).toBe('pill-a');
  });
  it('Down from the card at far right lands on the nearest thing of the next row up the page (symmetry check)', () => {
    expect(go(all, 'R-7', 'up')).toBe('pill-b');
  });
});

describe('a tall row scrolled under the top bar', () => {
  it('Up from the row below goes to that row, not to a tab it happens to overlap (audit: ROW-cat-action-4 Up → TAB-My List)', () => {
    const cands = [c('TAB-a', 1127, 31, 112, 46), c('TAB-b', 700, 31, 112, 46), ...rail('T', -107, 8, 880, 221, 396).slice(0, 3), c('R', 1077, 379, 221, 396)];
    expect(go(cands, 'R', 'up')).toBe('T-1');
  });
});

describe('a row half hidden under the top bar', () => {
  it('Up from the rail below goes to that row, not to the tab whose centre line is 11 px away (audit: BRANDS-15 Up → TAB-Home)', () => {
    const cands = [c('TAB-Home', 601, 31, 99, 47), c('TAB-Movies', 704, 31, 112, 47), c('SEASONS-1', 343, -26, 244, 137), c('SEASONS-2', 606, -26, 244, 137), c('B', 544, 152, 244, 137)];
    expect(go(cands, 'B', 'up')).toBe('SEASONS-2');
  });
});

describe('coincidental alignment is not a row', () => {
  it('a cast row whose top edge is 4 px from the tab bar’s is still the nearest row (audit: MORE-8 Up → TAB-Home)', () => {
    const cands = [c('TAB-Home', 601, 31, 99, 47), c('CAST-2', 458, 35, 161, 205), c('CAST-3', 647, 35, 161, 205), c('MORE-8', 578, 359, 221, 396)];
    expect(go(cands, 'MORE-8', 'up')).toBe('CAST-3');
  });
});

describe('a screen-wide focused element', () => {
  it('Down from the seek bar lands on the first control of the row below, Up from a control returns to the bar', () => {
    const cands = [c('SCRUBBER', 141, 904, 1637, 29), c('play', 141, 972, 51, 51), c('next', 199, 972, 51, 51), c('speed', 1592, 972, 128, 51), c('more', 1727, 972, 51, 51)];
    expect(go(cands, 'SCRUBBER', 'down')).toBe('play');
    expect(go(cands, 'speed', 'up')).toBe('SCRUBBER');
  });
});

describe('boundaries and screen', () => {
  it('a candidate outside the supplied list (another layer) is never picked: the caller scopes to the boundary', () => {
    const sheet = [c('s1', 600, 400, 200, 60), c('s2', 600, 480, 200, 60)];
    expect(go(sheet, 's1', 'down')).toBe('s2');
    expect(go(sheet, 's2', 'down')).toBeNull();
    expect(go(sheet, 's1', 'left')).toBeNull();
  });
  it('an item left of the screen (a closed drawer) is a Left target but not an Up / Down target', () => {
    const cands = [c('drawer-a', -300, 100, 280, 70), c('drawer-b', -300, 800, 280, 70), c('card', 100, 100, 200, 300)];
    expect(go(cands, 'card', 'left')).toBe('drawer-a');
    expect(go(cands, 'card', 'down')).toBeNull();
  });
});

describe('grids', () => {
  const grid: Cand[] = [];
  for (let r = 0; r < 4; r++) for (let col = 0; col < 6; col++) grid.push(c(`G-${r * 6 + col}`, 100 + col * 224, 100 + r * 340, 200, 300));
  it('moves exactly one cell', () => {
    expect(go(grid, 'G-8', 'right')).toBe('G-9');
    expect(go(grid, 'G-8', 'left')).toBe('G-7');
    expect(go(grid, 'G-8', 'down')).toBe('G-14');
    expect(go(grid, 'G-8', 'up')).toBe('G-2');
  });
  it('Right at the end of a grid row does not wrap to the next row', () => {
    expect(go(grid, 'G-5', 'right')).toBeNull();
    expect(go(grid, 'G-6', 'left')).toBeNull();
  });
  it('the last row is short: Down from a card beyond it lands on the last card of the row below', () => {
    const g2 = grid.filter((x) => x.key !== 'G-22' && x.key !== 'G-23');
    expect(go(g2, 'G-17', 'down')).toBe('G-21');
  });
});

describe('symmetry on a mixed page', () => {
  const page = [
    c('hero-play', 100, 500, 160, 56), c('hero-info', 280, 500, 56, 56),
    ...rail('A', 620, 8), ...rail('B', 960, 8),
  ];
  it('every Right is undone by Left and every Down by Up (A → B → A)', () => {
    for (const from of page) {
      for (const dir of ['right', 'down'] as Dir[]) {
        const to = go(page, from.key, dir);
        if (!to) continue;
        const back = go(page, to, dir === 'right' ? 'left' : 'up', from.key);
        expect(back, `${from.key} ${dir} → ${to}`).toBe(from.key);
      }
    }
  });
});

describe('column anchor for a run of Up / Down', () => {
  // posters 200 wide, then landscape cards 400 wide, then posters again: stepping by the focused card's own centre drifts the column
  const rows = [...rail('P', 100, 8, 100, 200, 300), ...rail('L', 500, 4, 100, 400, 225), ...rail('Q', 900, 8, 100, 200, 300)];
  it('with the anchor of the first press, Down Down lands on the card under the starting column and Up Up returns to it', () => {
    const p3 = rows.find((x) => x.key === 'P-3')!;
    const ax = (p3.box.l + p3.box.r) / 2;
    const pick = (from: string, dir: Dir) => {
      const f = rows.find((x) => x.key === from)!;
      return pickNext(f.box, dir, rows.filter((x) => x !== f), { viewportW: 1920, anchor: ax });
    };
    const l = pick('P-3', 'down')!;
    const q = pick(l, 'down')!;
    expect(q).toBe('Q-3');
    expect(pick(q, 'up')).toBe(l);
    expect(pick(l, 'up')).toBe('P-3');
  });
});

import { pickFirst } from '../../web/src/nav/dpad';
describe('pickFirst (focus recovery)', () => {
  const vp = { w: 1920, h: 1080 };
  it('takes the top-left control on screen', () => {
    const cands = [c('b', 400, 200, 100, 50), c('a', 100, 205, 100, 50), c('low', 50, 700, 100, 50)];
    expect(pickFirst(cands, vp)).toBe('a');
  });
  it('skips controls whose centre is off screen and returns null when nothing is on screen', () => {
    expect(pickFirst([c('off', 2500, 100, 100, 50), c('below', 100, 1500, 100, 50)], vp)).toBeNull();
    expect(pickFirst([c('off', 2500, 100, 100, 50), c('in', 900, 600, 100, 50)], vp)).toBe('in');
  });
  it('rows are bands: a control 10 px lower but further left is the same row', () => {
    expect(pickFirst([c('r', 500, 100, 100, 50), c('l', 100, 110, 100, 50)], vp)).toBe('l');
    expect(pickFirst([c('top', 500, 100, 100, 50), c('belowleft', 100, 200, 100, 50)], vp)).toBe('top');
  });
});

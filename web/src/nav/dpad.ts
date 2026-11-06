// D-pad target selection: pure geometry, no DOM (unit-tested with fixture rectangles in tests/unit/dpad.test.ts).
//
// The rules (docs/dpad-navigation.md):
//  • Every focusable on the page is a candidate (flat, not "siblings first, then parents"), limited to the nearest focus
//    boundary (a sheet / panel) by the caller.
//  • Candidates must lie in the direction half-plane: their centre is beyond the focused element's centre and they do not start
//    behind its near edge.
//  • LEFT / RIGHT: whatever overlaps the focused element on the vertical axis (the same row) comes first, the nearest of those
//    wins — an in-line neighbour is never skipped. Only when the row has nothing further along, the nearest element about one row
//    off is taken (never a far diagonal).
//  • UP / DOWN: the nearest row wins (rows are found by the primary-axis gap, so a short row is never jumped over); inside that
//    row the element horizontally closest to the focused one wins (aligned ones first). The remembered column is not used:
//    only coming straight back along the way you came lands on the element you came from.
//  • Elements outside the screen horizontally take no part in UP / DOWN (an off-screen rail card is reached by Right, not Down).

export type Dir = 'left' | 'right' | 'up' | 'down';
export interface Box { l: number; t: number; r: number; b: number }
export interface Cand { key: string; box: Box }
export interface PickOpts {
  /** screen width: elements whose centre is outside [0, viewportW] are not targets of Up / Down */
  viewportW?: number;
  /** the element the focus came from by the opposite key (taken when it is a valid target in the direction) */
  prefer?: string | null;
  /** Up / Down: the x the run of vertical moves started at; among the cards of the next row the one nearest to it wins (rows of different card widths cannot drift the column). It only orders candidates: what counts as "below" is still measured from the focused box. */
  anchor?: number | null;
}

export const OPPOSITE: Record<Dir, Dir> = { left: 'right', right: 'left', up: 'down', down: 'up' };

/** a box in the direction's frame: p = along the move (grows towards the target), s = across */
interface Frame { p0: number; p1: number; s0: number; s1: number }
function frame(b: Box, dir: Dir): Frame {
  switch (dir) {
    case 'right': return { p0: b.l, p1: b.r, s0: b.t, s1: b.b };
    case 'left': return { p0: -b.r, p1: -b.l, s0: b.t, s1: b.b };
    case 'down': return { p0: b.t, p1: b.b, s0: b.l, s1: b.r };
    default: return { p0: -b.b, p1: -b.t, s0: b.l, s1: b.r };
  }
}
const overlap = (a0: number, a1: number, b0: number, b1: number): number => Math.min(a1, b1) - Math.max(a0, b0);

interface Scored { key: string; f: Frame; gap: number; beam: boolean; q: number }

/** "same row / column": the overlap on the cross axis is at least 30 % of the thinner element (capped at 12 px, at least 1 px) */
export function inBeam(from: Box, to: Box, dir: Dir): boolean {
  const a = frame(from, dir);
  const c = frame(to, dir);
  return beamOf(a, c);
}
function beamOf(a: Frame, c: Frame): boolean {
  const ov = overlap(a.s0, a.s1, c.s0, c.s1);
  const thin = Math.min(a.s1 - a.s0, c.s1 - c.s0);
  return ov >= Math.max(1, Math.min(thin * 0.3, 12));
}

export function pickNext(from: Box, dir: Dir, cands: Cand[], opts: PickOpts = {}): string | null {
  const a = frame(from, dir);
  const vertical = dir === 'up' || dir === 'down';
  const acp = (a.p0 + a.p1) / 2;
  const acs = vertical && opts.anchor != null ? opts.anchor : (a.s0 + a.s1) / 2;
  // a focused element spanning most of the screen (over 70 %) (the player's seek bar, a wide grid) has no meaningful centre: measure from its
  // start instead, so Down from the seek bar lands on the first control of the row below
  const wide = vertical && !!opts.viewportW && a.s1 - a.s0 > opts.viewportW * 0.7;
  const all: Scored[] = [];
  let pref: Scored | undefined;
  for (const c of cands) {
    const f = frame(c.box, dir);
    if (!((f.p0 + f.p1) / 2 > acp + 0.5) || f.p0 < a.p0 - 1) continue; // not in the half-plane
    if (vertical && opts.viewportW) {
      const cx = (c.box.l + c.box.r) / 2;
      if (cx < 0 || cx > opts.viewportW) continue;
    }
    const sc = { key: c.key, f, gap: Math.max(0, f.p0 - a.p1), beam: beamOf(a, f), q: wide ? Math.abs(f.s0 - a.s0) : Math.abs((f.s0 + f.s1) / 2 - acs) };
    all.push(sc);
    if (c.key === opts.prefer) pref = sc;
  }
  if (!all.length) return null;
  // back the way you came: the element this move started from is taken whenever it is a valid target in the direction
  // (A → B by Down, B → A by Up), whatever the geometry would pick; vertical targets still must be in line or wholly beyond
  if (pref && (!vertical || pref.beam || pref.f.p0 >= a.p1 - 1)) return pref.key;
  const byQ = (x: Scored, y: Scored) => x.q - y.q || x.gap - y.gap;

  if (!vertical) {
    const row = all.filter((s) => s.beam);
    if (row.length) {
      row.sort((x, y) => x.gap - y.gap || x.q - y.q);
      return row[0].key;
    }
    // nothing in the row ahead: the nearest thing about one row off (not a far diagonal)
    const hA = a.s1 - a.s0;
    let pick: Scored | null = null;
    let pickCost = Infinity;
    for (const s of all) {
      if (s.f.p0 < a.p1 - 1) continue; // must be wholly ahead
      if (s.q > 1.5 * Math.min(hA, s.f.s1 - s.f.s0)) continue;
      const cost = 13 * s.gap * s.gap + s.q * s.q;
      if (cost < pickCost) { pickCost = cost; pick = s; }
    }
    return pick ? pick.key : null;
  }

  // vertical: out-of-beam elements must be wholly below / above (not beside)
  const rows = all.filter((s) => s.beam || s.f.p0 >= a.p1 - 1);
  if (!rows.length) return null;
  let seed = rows[0];
  for (const s of rows) if (s.gap < seed.gap - 0.5 || (Math.abs(s.gap - seed.gap) <= 0.5 && ((s.beam && !seed.beam) || (s.beam === seed.beam && s.q < seed.q)))) seed = s;
  // the seed's row: flush at the near edge (within 8 px), or flush at the far edge with a similar thickness, or overlapping by half
  // of the larger one. A bare overlap or a coincidental centre line / far edge is not a row: a tall rail scrolled under the top
  // bar shares y-range with the bar (and its top edge can sit 4 px from the bar's) but is not in its row.
  const band = rows.filter((s) => {
    if (s === seed || Math.abs(s.f.p0 - seed.f.p0) <= 8) return true;
    const ta = seed.f.p1 - seed.f.p0;
    const tb = s.f.p1 - s.f.p0;
    if (Math.abs(s.f.p1 - seed.f.p1) <= 8 && Math.max(ta, tb) <= 1.6 * Math.min(ta, tb)) return true;
    return overlap(seed.f.p0, seed.f.p1, s.f.p0, s.f.p1) >= 0.5 * Math.max(ta, tb);
  });
  const aligned = band.filter((s) => s.beam);
  const pool = aligned.length ? aligned : band;
  pool.sort(byQ);
  const best = pool[0];
  return best.key;
}

/** The control a press lands on when nothing is focused: the first one in reading order (top row, then left to right) that lies on screen.
 * "On screen" = its centre is inside the viewport; rows are bands of the same top (within 24 px). Null when nothing is on screen. */
export function pickFirst(cands: Cand[], vp: { w: number; h: number }): string | null {
  let best: Cand | null = null;
  for (const c of cands) {
    const cx = (c.box.l + c.box.r) / 2;
    const cy = (c.box.t + c.box.b) / 2;
    if (cx < 0 || cx > vp.w || cy < 0 || cy > vp.h) continue;
    if (!best) { best = c; continue; }
    const dt = c.box.t - best.box.t;
    if (dt < -24 || (Math.abs(dt) <= 24 && c.box.l < best.box.l)) best = c;
  }
  return best ? best.key : null;
}

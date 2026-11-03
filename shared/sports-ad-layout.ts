// Where the sports ad's parts go on the player's stage (docs/sports-ads.md section 3). Pure geometry in stage pixels.
// Inputs: the stage, the channel picture's size (object-fit: contain inside the stage), the ad window the channel itself framed
// (shared/ad-box.ts detectAdBox / confirmBox, fractions of the picture) and the channel's marks inside it (findBugs). The rules:
//  - nothing of ours leaves the safe area: the frame (or the channel's window) inset by the TV overscan margin;
//  - nothing of ours covers a mark the channel keeps on screen (score bug, logo): a part moves or is dropped;
//  - on a TV one video plane exists: no L-bar and the channel's window is not used (our video fills the screen, as AdBreak does there).
import type { Frac } from './ad-box';
import type { Layout } from './sports-ads';

export interface Rect { x: number; y: number; w: number; h: number }
export interface LayoutInput {
  stage: { w: number; h: number }; /** the channel's picture size; 0 = unknown (the stage) */ video: { w: number; h: number };
  box: Frac | null; bugs: readonly Frac[]; tv: boolean; layout: Layout;
}
export interface LayoutOut {
  /** the layout actually used (an L-bar that does not fit becomes the plain cover) */ layout: Layout;
  /** what chrome may use */ safe: Rect;
  /** the ad video */ ad: Rect; /** the squeezed channel element (L-bar only), also the hole in the ad */ main?: Rect;
  fit: 'cover' | 'contain';
  /** the scale and offset to give the channel's video element in an L-bar (transform-origin 0 0) */ squeeze?: { scale: number; x: number; y: number };
  bug?: Rect; banner?: Rect; lowerThird?: Rect;
}

/** share of the picture the TV overscan (title-safe) margin takes on each side; other screens keep 1.5 % */
export const TV_MARGIN = 0.05;
export const OTHER_MARGIN = 0.015;
export const LBAR_SCALE = 0.7;
/** an L-bar needs a stage at least this wide for its height */
export const LBAR_MIN_ASPECT = 1.3;
const GAP = 6;

export function fitRect(w: number, h: number, vw: number, vh: number): Rect {
  if (!(vw > 0 && vh > 0)) return { x: 0, y: 0, w, h };
  const s = Math.min(w / vw, h / vh);
  return { x: (w - vw * s) / 2, y: (h - vh * s) / 2, w: vw * s, h: vh * s };
}
export const hit = (a: Rect, b: Rect): boolean => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
const inset = (r: Rect, mx: number, my: number): Rect => ({ x: r.x + mx, y: r.y + my, w: Math.max(0, r.w - 2 * mx), h: Math.max(0, r.h - 2 * my) });
const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));

/** keep `r` clear of every rect in `avoid` by cutting it from the side the obstacle sits on; null when what is left is narrower than `minW` */
function clearSides(r: Rect, avoid: readonly Rect[], minW: number): Rect | null {
  let cur = r;
  for (const b of avoid) {
    if (!hit(cur, b)) continue;
    const leftSide = b.x + b.w / 2 < cur.x + cur.w / 2;
    if (leftSide) { const x = b.x + b.w + GAP; cur = { ...cur, w: cur.x + cur.w - x, x }; } else cur = { ...cur, w: b.x - GAP - cur.x };
    if (cur.w < minW) return null;
  }
  return avoid.some((b) => hit(cur, b)) ? null : cur;
}

export function layoutSportsAd(i: LayoutInput): LayoutOut {
  const { stage, tv } = i;
  const full: Rect = { x: 0, y: 0, w: stage.w, h: stage.h };
  const frame = fitRect(stage.w, stage.h, i.video.w, i.video.h);
  const margin = tv ? TV_MARGIN : OTHER_MARGIN;
  const useBox = !!i.box && !tv;
  const base: Rect = useBox
    ? { x: frame.x + i.box!.x * frame.w, y: frame.y + i.box!.y * frame.h, w: i.box!.w * frame.w, h: i.box!.h * frame.h }
    : frame;
  const safe = inset(base, base.w * margin, base.h * margin);
  const bugsPx: Rect[] = i.bugs.map((b) => ({ x: frame.x + b.x * frame.w, y: frame.y + b.y * frame.h, w: b.w * frame.w, h: b.h * frame.h }));
  // marks outside the safe area do not matter to chrome inside it; only those that reach it
  const marks = bugsPx.filter((b) => hit(b, safe));

  let layout: Layout = i.layout;
  if (layout === 'lbar' && (tv || useBox || stage.w / Math.max(1, stage.h) < LBAR_MIN_ASPECT)) layout = 'full';

  let ad: Rect = useBox ? base : full;
  let main: Rect | undefined;
  let squeeze: LayoutOut['squeeze'];
  let area = safe;
  if (layout === 'lbar') {
    // the channel's picture goes to the top-left corner of the safe area; the ad frame is the two edges left over (right column, bottom row)
    const mx = stage.w * margin, my = stage.h * margin;
    const k = ((stage.w - 2 * mx) * LBAR_SCALE) / stage.w;
    squeeze = { scale: k, x: mx, y: my };
    // the channel's video element is the whole stage scaled by one factor: that is the hole in the ad (its picture sits inside it as before)
    main = { x: mx, y: my, w: stage.w * k, h: stage.h * k };
    ad = full;
    area = safe;
  }
  const fit: 'cover' | 'contain' = ad.h > 0 && Math.abs(ad.w / ad.h / (16 / 9) - 1) < 0.25 ? 'cover' : 'contain';
  const out: LayoutOut = { layout, safe, ad, fit };
  if (main) out.main = main;
  if (squeeze) out.squeeze = squeeze;

  const bh = clamp(area.h * 0.1, 40, 96);
  // banner: the L-bar's bottom row, else a strip along the bottom or the top of the safe area, whichever clears the channel's marks
  if (layout === 'lbar' && main) {
    const row: Rect = { x: area.x, y: main.y + main.h + GAP, w: area.w, h: Math.max(0, area.y + area.h - (main.y + main.h) - GAP) };
    if (row.h >= 32) out.banner = { ...row, h: Math.min(row.h, bh) };
  } else {
    const bottom: Rect = { x: area.x, y: area.y + area.h - bh, w: area.w, h: bh };
    const top: Rect = { x: area.x, y: area.y, w: area.w, h: bh };
    const minW = area.w * 0.4;
    const pick = clearSides(bottom, marks, minW) ?? clearSides(top, marks, minW);
    if (pick) out.banner = pick;
  }

  // corner icon: the corner of the safe area with the least overlap with the channel's marks (ties: bottom right, top left, bottom left, top right;
  // the ad's own "Ad" tag sits top right); in an L-bar only the ad frame's corners (right column, bottom row) count
  const bs = clamp(area.w * 0.05, 28, 72);
  const corners: Rect[] = [
    { x: area.x + area.w - bs, y: area.y + area.h - bs, w: bs, h: bs },
    { x: area.x, y: area.y, w: bs, h: bs },
    { x: area.x, y: area.y + area.h - bs, w: bs, h: bs },
    { x: area.x + area.w - bs, y: area.y, w: bs, h: bs },
  ];
  const overlap = (r: Rect) => marks.reduce((s, b) => s + (hit(r, b) ? Math.min(r.x + r.w, b.x + b.w) - Math.max(r.x, b.x) : 0), 0);
  const usable = corners.filter((c) => !main || !hit(c, main) && (!out.banner || !hit(c, out.banner)));
  let best: Rect | undefined;
  let bestO = Infinity;
  for (const c of usable) { const o = overlap(c); if (o < bestO) { bestO = o; best = c; } }
  if (best && bestO === 0) out.bug = best;

  // lower-third: bottom left of the safe area (bottom right when a mark is there), above the banner strip's place; not in an L-bar (its row carries the name)
  if (layout === 'full') {
    const lh = clamp(area.h * 0.12, 44, 88);
    const lw = area.w * 0.46;
    const y = area.y + area.h - lh - (out.banner && out.banner.y > area.y + area.h / 2 ? out.banner.h + GAP : 0);
    const cand: Rect[] = [{ x: area.x, y, w: lw, h: lh }, { x: area.x + area.w - lw, y, w: lw, h: lh }];
    const free = cand.find((c) => !marks.some((b) => hit(c, b)) && !(out.bug && hit(c, out.bug)));
    if (free) out.lowerThird = free;
  }
  return out;
}

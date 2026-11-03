import { describe, expect, it } from 'vitest';
import { ASSUMED_CREATIVE_SEC, chromeScript, classifyBreak, isSportsLive, itemAt, layoutFor, onAt, planBreak, type Creative } from '../../shared/sports-ads';
import { hit, layoutSportsAd, type Rect } from '../../shared/sports-ad-layout';

const mk = (n: number, dur = 15): Creative[] => Array.from({ length: n }, (_, i) => ({ id: `a${i}`, name: `Sponsor ${i}`, url: `/a${i}.mp4`, durSec: dur }));
const seeded = (seed: number) => () => { seed = (seed * 1664525 + 1013904223) % 4294967296; return seed / 4294967296; };
const web = { canSqueeze: true, landscape: true };
const tv = { canSqueeze: false, landscape: true };

describe('break class and layout', () => {
  it('classifies by the announced length', () => {
    expect(classifyBreak(undefined)).toBe('unknown');
    expect(classifyBreak(30)).toBe('short');
    expect(classifyBreak(45)).toBe('short');
    expect(classifyBreak(90)).toBe('standard');
    expect(classifyBreak(150)).toBe('long');
    expect(classifyBreak(0)).toBe('unknown');
  });
  it('squeezes short and ordinary breaks where it can, alternates a long one, never on a TV, in a channel window or when the length is unknown', () => {
    expect(layoutFor('short', web, false, 0)).toBe('lbar');
    expect(layoutFor('standard', web, false, 3)).toBe('lbar');
    expect([0, 1, 2, 3].map((i) => layoutFor('long', web, false, i))).toEqual(['full', 'lbar', 'full', 'lbar']);
    expect(layoutFor('short', tv, false, 0)).toBe('full');
    expect(layoutFor('short', web, true, 0)).toBe('full');
    expect(layoutFor('unknown', web, false, 0)).toBe('full');
    expect(layoutFor('short', { canSqueeze: true, landscape: false }, false, 0)).toBe('full');
  });
});

describe('chrome script', () => {
  it('a full-picture creative gets a stinger, a lower-third, then a banner that do not overlap and end before the creative does', () => {
    const s = chromeScript('full', 30, { first: true, cls: 'standard' });
    expect(s.stinger?.dur).toBe(700);
    expect(s.bug).toBe(true);
    expect(s.lowerThird!.at).toBeGreaterThanOrEqual(700);
    expect(s.banner!.at).toBeGreaterThanOrEqual(s.lowerThird!.at + s.lowerThird!.dur);
    expect(s.banner!.at + s.banner!.dur).toBeLessThanOrEqual(30000);
    expect(onAt(s.banner, s.banner!.at)).toBe(true);
    expect(onAt(s.banner, s.banner!.at + s.banner!.dur)).toBe(false);
  });
  it('an L-bar carries its banner row for the whole creative and no lower-third', () => {
    const s = chromeScript('lbar', 20, { first: false, cls: 'short' });
    expect(s.banner).toEqual({ at: 0, dur: 20000 });
    expect(s.lowerThird).toBeUndefined();
    expect(s.stinger?.dur).toBe(450);
  });
  it('a very short creative gets no lower-third, banner or bug; an unknown length is planned as the assumed length', () => {
    const s = chromeScript('full', 4, { first: false, cls: 'unknown' });
    expect(s.lowerThird).toBeUndefined();
    expect(s.banner).toBeUndefined();
    expect(s.bug).toBe(false);
    expect(chromeScript('full', undefined, { first: true, cls: 'long' })).toEqual(chromeScript('full', ASSUMED_CREATIVE_SEC, { first: true, cls: 'long' }));
  });
  it('a timeout-class break opens with the short stinger', () => {
    expect(chromeScript('lbar', 15, { first: true, cls: 'short' }).stinger?.dur).toBe(450);
  });
});

describe('planBreak', () => {
  it('runs to the announced end, back to back, and cuts the last creative there', () => {
    const plan = planBreak({ pool: mk(4, 15), announcedSec: 70, caps: web, boxed: false, rnd: seeded(1) });
    expect(plan.map((p) => p.at)).toEqual([0, 15000, 30000, 45000, 60000]);
    expect(plan[4]!.clipped).toBe(true);
    expect(plan[3]!.clipped).toBe(false);
    expect(itemAt(plan, 16000)!.index).toBe(1);
    expect(itemAt(plan, 69999)!.index).toBe(4);
  });
  it('never repeats a creative or a banner style in a row, against the previous break too, over many random breaks', () => {
    for (let seed = 1; seed <= 200; seed++) {
      const r = seeded(seed);
      const pool = mk(2 + (seed % 4), 10);
      const plan = planBreak({ pool, announcedSec: 200, caps: web, boxed: false, lastCreative: 'a0', lastVariant: 'slide', rnd: r });
      expect(plan[0]!.creative.id).not.toBe('a0');
      expect(plan[0]!.variant).not.toBe('slide');
      for (let i = 1; i < plan.length; i++) {
        expect(plan[i]!.creative.id).not.toBe(plan[i - 1]!.creative.id);
        expect(plan[i]!.variant).not.toBe(plan[i - 1]!.variant);
      }
    }
  });
  it('is random: different seeds give different orders', () => {
    const orders = new Set<string>();
    for (let s = 1; s <= 30; s++) orders.add(planBreak({ pool: mk(5), announcedSec: 60, caps: web, boxed: false, rnd: seeded(s) }).map((p) => p.creative.id).join());
    expect(orders.size).toBeGreaterThan(5);
  });
  it('a single-creative pool repeats it; an empty pool plans nothing; an unknown length plans the default horizon', () => {
    expect(planBreak({ pool: mk(1), announcedSec: 40, caps: web, boxed: false }).map((p) => p.creative.id)).toEqual(['a0', 'a0', 'a0']);
    expect(planBreak({ pool: [], announcedSec: 40, caps: web, boxed: false })).toEqual([]);
    const p = planBreak({ pool: mk(3, 15), caps: web, boxed: false });
    expect(p.length).toBe(20);
    expect(p[19]!.clipped).toBe(false);
  });
  it('uses a pool per layout when given', () => {
    const full = mk(2).map((c) => ({ ...c, id: 'f' + c.id }));
    const lbar = mk(2).map((c) => ({ ...c, id: 'l' + c.id }));
    const plan = planBreak({ pool: [...full, ...lbar], pools: { full, lbar }, announcedSec: 200, caps: web, boxed: false, rnd: seeded(3) });
    for (const p of plan) expect(p.creative.id.startsWith(p.layout === 'full' ? 'f' : 'l')).toBe(true);
  });
  it('plans the plain cover everywhere on a TV', () => {
    expect(planBreak({ pool: mk(3), announcedSec: 90, caps: tv, boxed: false }).every((p) => p.layout === 'full')).toBe(true);
  });
});

describe('isSportsLive', () => {
  it('a linked game or a sports programme', () => {
    expect(isSportsLive({ game: { league: 'nba' } })).toBe(true);
    expect(isSportsLive({ now: { isSports: true } })).toBe(true);
    expect(isSportsLive({ now: {} })).toBe(false);
    expect(isSportsLive(undefined)).toBe(false);
  });
});

const inside = (r: Rect, o: Rect) => r.x >= o.x - 0.01 && r.y >= o.y - 0.01 && r.x + r.w <= o.x + o.w + 0.01 && r.y + r.h <= o.y + o.h + 0.01;

describe('layoutSportsAd', () => {
  const stage = { w: 1920, h: 1080 };
  const video = { w: 1920, h: 1080 };
  it('full cover on a TV keeps every part inside the 5 % overscan margin and ignores the channel window', () => {
    const l = layoutSportsAd({ stage, video, box: { x: 0.1, y: 0.1, w: 0.5, h: 0.5 }, bugs: [], tv: true, layout: 'full' });
    expect(l.ad).toEqual({ x: 0, y: 0, w: 1920, h: 1080 });
    expect(l.safe.x).toBeCloseTo(96); expect(l.safe.y).toBeCloseTo(54);
    for (const r of [l.bug, l.banner, l.lowerThird]) expect(inside(r!, l.safe)).toBe(true);
  });
  it('an L-bar on a TV falls back to the full cover (one video plane)', () => {
    expect(layoutSportsAd({ stage, video, box: null, bugs: [], tv: true, layout: 'lbar' }).layout).toBe('full');
  });
  it('an L-bar squeezes the picture into the top-left of the safe area and keeps the banner row and the corner icon in the ad frame', () => {
    const l = layoutSportsAd({ stage, video, box: null, bugs: [], tv: false, layout: 'lbar' });
    expect(l.layout).toBe('lbar');
    const m = l.main!;
    expect(m.w / m.h).toBeCloseTo(16 / 9, 2);
    expect(m.x).toBeCloseTo(0.015 * 1920);
    expect(l.squeeze!.scale).toBeGreaterThan(0.6);
    expect(l.squeeze!.scale).toBeLessThan(0.75);
    expect(l.banner!.y).toBeGreaterThanOrEqual(m.y + m.h);
    expect(hit(l.bug!, m)).toBe(false);
    expect(hit(l.bug!, l.banner!)).toBe(false);
    expect(l.lowerThird).toBeUndefined();
  });
  it('a portrait stage gets no L-bar', () => {
    expect(layoutSportsAd({ stage: { w: 390, h: 844 }, video, box: null, bugs: [], tv: false, layout: 'lbar' }).layout).toBe('full');
  });
  it('inside a channel window every part stays in the window; the ad fills it', () => {
    const box = { x: 0.1, y: 0.12, w: 0.6, h: 0.7 };
    const l = layoutSportsAd({ stage, video, box, bugs: [], tv: false, layout: 'full' });
    const win = { x: 192, y: 129.6, w: 1152, h: 756 };
    expect(l.ad.x).toBeCloseTo(win.x); expect(l.ad.w).toBeCloseTo(win.w);
    for (const r of [l.bug, l.banner, l.lowerThird]) expect(inside(r!, win)).toBe(true);
  });
  it('a letterboxed picture offsets the window by the bars', () => {
    const l = layoutSportsAd({ stage: { w: 1000, h: 1000 }, video: { w: 1600, h: 900 }, box: { x: 0, y: 0, w: 0.5, h: 0.5 }, bugs: [], tv: false, layout: 'full' });
    expect(l.ad.y).toBeCloseTo((1000 - 562.5) / 2);
    expect(l.ad.w).toBeCloseTo(500);
  });
  it('never covers a mark the channel keeps: the banner moves to the other edge, the icon to another corner, the lower-third to the other side', () => {
    const bugs = [{ x: 0.02, y: 0.86, w: 0.2, h: 0.1 }, { x: 0.9, y: 0.88, w: 0.07, h: 0.08 }];
    const l = layoutSportsAd({ stage, video, box: null, bugs, tv: false, layout: 'full' });
    const px = bugs.map((b) => ({ x: b.x * 1920, y: b.y * 1080, w: b.w * 1920, h: b.h * 1080 }));
    expect(l.bug).toBeDefined(); expect(l.banner).toBeDefined(); // (both bottom corners are marked: the lower-third has no free side and is dropped)
    expect(l.lowerThird).toBeUndefined();
    for (const r of [l.bug, l.banner, l.lowerThird]) if (r) for (const b of px) expect(hit(r, b)).toBe(false);
    expect(l.banner!.w).toBeLessThan(l.safe.w); // squeezed between the two marks
  });
  it('drops a part rather than cover a mark (marks in every corner)', () => {
    const bugs = [{ x: 0, y: 0, w: 0.2, h: 0.2 }, { x: 0.8, y: 0, w: 0.2, h: 0.2 }, { x: 0, y: 0.8, w: 0.2, h: 0.2 }, { x: 0.8, y: 0.8, w: 0.2, h: 0.2 }];
    const l = layoutSportsAd({ stage, video, box: null, bugs, tv: false, layout: 'full' });
    expect(l.bug).toBeUndefined();
    const px = bugs.map((b) => ({ x: b.x * 1920, y: b.y * 1080, w: b.w * 1920, h: b.h * 1080 }));
    for (const r of [l.banner, l.lowerThird]) if (r) for (const b of px) expect(hit(r, b)).toBe(false);
  });
  it('marks outside the channel window or the margin do not matter', () => {
    const l = layoutSportsAd({ stage, video, box: null, bugs: [{ x: 0, y: 0, w: 0.02, h: 0.02 }], tv: true, layout: 'full' });
    expect(l.bug).toBeDefined();
  });
  it('crops a near-16:9 window and shows the whole ad in a band', () => {
    expect(layoutSportsAd({ stage, video, box: { x: 0.1, y: 0.1, w: 0.5, h: 0.5 }, bugs: [], tv: false, layout: 'full' }).fit).toBe('cover');
    expect(layoutSportsAd({ stage, video, box: { x: 0, y: 0.3, w: 1, h: 0.4 }, bugs: [], tv: false, layout: 'full' }).fit).toBe('contain');
  });
  it('the unknown picture size uses the whole stage', () => {
    const l = layoutSportsAd({ stage, video: { w: 0, h: 0 }, box: null, bugs: [], tv: false, layout: 'full' });
    expect(l.safe.w).toBeCloseTo(1920 * 0.97);
  });
});

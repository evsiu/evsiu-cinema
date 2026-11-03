// The title page "..." menu: placement (never clips off screen), language rows, no quality UI, and My List is never greyed.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { audioRows, langOpts, placeMenu, subtitleRows } from '../../web/src/components/titleMenuLogic';

const vp = { vw: 1920, vh: 1080, safeX: 115, safeY: 54 };
const inside = (p: ReturnType<typeof placeMenu>, h: number) => {
  const shown = Math.min(h, p.maxHeight);
  expect(p.left).toBeGreaterThanOrEqual(vp.safeX);
  expect(p.left + p.width).toBeLessThanOrEqual(vp.vw - vp.safeX);
  expect(p.top).toBeGreaterThanOrEqual(vp.safeY);
  expect(p.top + shown).toBeLessThanOrEqual(vp.vh - vp.safeY + 0.5);
};

describe('placeMenu', () => {
  const btn = (left: number, top: number) => ({ left, top, right: left + 64, bottom: top + 64 });
  it('opens under the button when it fits and starts at its left edge', () => {
    const p = placeMenu({ anchor: btn(600, 300), menuW: 608, menuH: 500, ...vp });
    expect(p.side).toBe('below');
    expect(p.left).toBe(600);
    expect(p.top).toBeGreaterThan(364);
    inside(p, 500);
  });
  it('flips above the button when there is no room below', () => {
    const p = placeMenu({ anchor: btn(600, 800), menuW: 608, menuH: 500, ...vp });
    expect(p.side).toBe('above');
    expect(p.top + 500).toBeLessThan(800);
    inside(p, 500);
  });
  it('shifts left so it never crosses the right safe edge', () => {
    const p = placeMenu({ anchor: btn(1800, 300), menuW: 608, menuH: 400, ...vp });
    expect(p.left + p.width).toBe(vp.vw - vp.safeX);
    inside(p, 400);
  });
  it('never starts left of the safe edge, and shrinks to a narrow screen', () => {
    const p = placeMenu({ anchor: btn(0, 100), menuW: 608, menuH: 300, ...vp });
    expect(p.left).toBe(vp.safeX);
    const phone = placeMenu({ anchor: { left: 20, top: 500, right: 60, bottom: 540 }, menuW: 420, menuH: 300, vw: 390, vh: 800, safeX: 12, safeY: 12 });
    expect(phone.width).toBe(366);
    expect(phone.left).toBeGreaterThanOrEqual(12);
    expect(phone.left + phone.width).toBeLessThanOrEqual(390 - 12);
  });
  it('a tall menu is capped to the roomier side and scrolls (stays inside the safe area)', () => {
    const p = placeMenu({ anchor: btn(600, 700), menuW: 608, menuH: 2000, ...vp });
    expect(p.maxHeight).toBeLessThanOrEqual(vp.vh - 2 * vp.safeY);
    inside(p, 2000);
    const mid = placeMenu({ anchor: btn(600, 500), menuW: 608, menuH: 2000, ...vp });
    inside(mid, 2000);
  });
  it('a short screen where both sides are slivers uses the whole safe height', () => {
    const p = placeMenu({ anchor: btn(200, 180), menuW: 400, menuH: 900, vw: 1280, vh: 400, safeX: 20, safeY: 20 });
    expect(p.top).toBe(20);
    expect(p.maxHeight).toBe(360);
  });
});

describe('language rows', () => {
  it('lists every audio language the file carries, English first, plus Original, with the current one on', () => {
    const rows = audioRows(['ja', 'en', 'es', 'fr'], 'ja');
    expect(rows[0]!.v).toBe('en');
    expect(rows[rows.length - 1]!.v).toBe('orig');
    expect(rows.find((r) => r.on)!.v).toBe('ja');
    expect(rows.filter((r) => r.on)).toHaveLength(1);
    expect(rows.map((r) => r.v).sort()).toEqual(['en', 'es', 'fr', 'ja', 'orig']);
  });
  it('subtitles: Off first, then every subtitle language; a chosen language the file lacks stays listed', () => {
    const rows = subtitleRows(['en', 'de'], 'off');
    expect(rows[0]).toMatchObject({ v: 'off', on: true });
    expect(rows.map((r) => r.v).sort()).toEqual(['de', 'en', 'off']);
    expect(subtitleRows(['en'], 'pt').some((r) => r.v === 'pt' && r.on)).toBe(true);
  });
  it('unknown tracks (not probed yet) offer every supported language', () => {
    expect(langOpts(undefined, 'en').length).toBeGreaterThan(5);
  });
});

describe('quality UI is gone from the title page; My List is never greyed', () => {
  const title = readFileSync('web/src/pages/Title.tsx', 'utf8');
  const hero = readFileSync('web/src/components/Hero.tsx', 'utf8');
  it('Title.tsx has no Versions / lanes / Best-quality explainer', () => {
    expect(title).not.toMatch(/aria-label="Versions"|testId="lanes"|BestQualityExplainer|lane-\$\{|t\.lanes/);
    expect(title).not.toMatch(/playPath\([^)]*\{ lane/);
  });
  it('the + buttons (title page, menu row, hero) carry no unavailable / gate props', () => {
    for (const [src, id] of [[title, 'title-mylist'], [title, 'menu-mylist'], [hero, 'hero-list']] as const) {
      const at = src.indexOf(`testId="${id}"`);
      expect(at, id).toBeGreaterThan(0);
      const open = src.lastIndexOf('<Focusable', at);
      const tag = src.slice(open, at + 40);
      expect(tag, id).not.toMatch(/unavailable|gate|onBlocked/);
    }
  });
});

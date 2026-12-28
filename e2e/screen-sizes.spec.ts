// Every page on every kind of screen keeps its words apart, whole and big enough to read (26 Dec 2026, Edison: "it all needs to be sized and work
// properly, every single page"). A TV is sized by share of the screen: what fits a Fire TV's 960 px page looks the same on a Zidoo's 1920 px one.
import { expect, test, type Page } from '@playwright/test';
import { PAGES } from '../e2e-engines/pages';

const SCREENS = [
  { name: 'Zidoo, Samsung, LG', w: 1920, h: 1080, layout: 'tv' },
  { name: '720p TV', w: 1280, h: 720, layout: 'tv' },
  { name: 'Fire TV', w: 960, h: 540, layout: 'tv' },
  { name: 'computer', w: 1440, h: 900, layout: 'web' },
  { name: 'tablet', w: 820, h: 1180, layout: 'web' },
  { name: 'phone', w: 390, h: 844, layout: 'web' },
] as const;
/** the smallest words allowed on a TV, as a share of the page's width: 21 px at 1080p, 12.5 px on a Fire TV's half-size page (the same words, or bigger) */
const TV_FLOOR = 0.0101;

async function enter(page: Page, s: (typeof SCREENS)[number]) {
  await page.setViewportSize({ width: s.w, height: s.h });
  await page.goto(`/profiles?layout=${s.layout}&mockSpeed=6`);
  await page.getByTestId('profile-edison').click();
  await expect(page.getByTestId('home')).toBeVisible();
}

/** words over words, words cut to a letter or two, a page that scrolls sideways, words too small for the sofa */
function faults([floor, tv]: [number, boolean]): string[] {
  const out: string[] = [];
  const sideways = document.documentElement.scrollWidth - document.documentElement.clientWidth;
  if (sideways > 1) out.push(`scrolls sideways by ${sideways}px`);
  const name = (e: Element) => `${e.tagName.toLowerCase()}.${String(e.className).split(' ').slice(0, 2).join('.')} "${(e.textContent ?? '').trim().slice(0, 26)}"`;
  type Box = { l: number; t: number; r: number; b: number };
  const words: { e: Element; lines: Box[]; fixed: boolean }[] = [];
  for (const e of document.querySelectorAll('body *')) {
    // not counted: hidden or decorative words; the guide, whose programmes slide under its fixed channel column and its pop-up card; a rail's arrows
    if (e.closest('[aria-hidden="true"], svg, script, style, .guide2, .guide2-scroll, .gpk, [class*="gpk"], .slide-right, .slide-left, [data-testid^="slide-"]')) continue;
    if (![...e.childNodes].some((n) => n.nodeType === 3 && n.textContent!.trim())) continue;
    if (!(e as HTMLElement).checkVisibility({ opacityProperty: true, visibilityProperty: true })) continue;
    const css = getComputedStyle(e);
    const size = parseFloat(css.fontSize);
    const clip: Box = { l: 0, t: -Infinity, r: innerWidth, b: Infinity };
    let fixed = false;
    for (let p: Element | null = e; p && p !== document.body; p = p.parentElement) {
      const s = getComputedStyle(p);
      if (s.position === 'fixed') fixed = true;
      if (s.overflowX === 'visible' && s.overflowY === 'visible') continue;
      const q = p.getBoundingClientRect();
      clip.l = Math.max(clip.l, q.left); clip.t = Math.max(clip.t, q.top); clip.r = Math.min(clip.r, q.right); clip.b = Math.min(clip.b, q.bottom);
    }
    const range = document.createRange();
    range.selectNodeContents(e);
    // the letters themselves, not their line box: the display font's box is half as tall again as its letters
    const ink = (r: DOMRect) => { const mid = (r.top + r.bottom) / 2; const half = Math.min(r.height / 2, size * 0.38); return { left: r.left, right: r.right, top: mid - half, bottom: mid + half }; };
    const lines = [...range.getClientRects()].map(ink).map((r) => ({ l: Math.max(r.left, clip.l), t: Math.max(r.top, clip.t), r: Math.min(r.right, clip.r), b: Math.min(r.bottom, clip.b) })).filter((r) => r.r - r.l > 3 && r.b - r.t > 4 && r.t < innerHeight * 3);
    if (!lines.length) continue;
    if (tv && size < floor) out.push(`${name(e)} is ${size.toFixed(1)}px, the floor is ${floor.toFixed(1)}px`);
    const own = e as HTMLElement;
    if (css.overflowX !== 'visible' && own.scrollWidth > own.clientWidth + 2 && own.clientWidth > 0 && own.clientWidth < size * 2.2) out.push(`${name(e)} is cut to ${own.clientWidth}px`);
    words.push({ e, lines, fixed });
  }
  for (let i = 0; i < words.length; i++)
    for (let j = i + 1; j < words.length; j++) {
      const a = words[i]!;
      const b = words[j]!;
      if (a.fixed !== b.fixed || a.e.contains(b.e) || b.e.contains(a.e)) continue;
      const hit = a.lines.some((p) => b.lines.some((q) => Math.min(p.r, q.r) - Math.max(p.l, q.l) > 3 && Math.min(p.b, q.b) - Math.max(p.t, q.t) > 2));
      if (hit) out.push(`${name(a.e)} lies over ${name(b.e)}`);
    }
  return out.slice(0, 5);
}

/** the biggest a picture or a button may be on a TV, in hundredths of the page's width (28 Dec 2026, Edison: "way too zoomed in, tiles are too big").
 *  Four film pictures, five brand tiles or six posters across; web/src/styles/tv-scale.css sets the sizes. Laid-out size, so the highlight's growth doesn't count. */
const TV_BIGGEST: [string, number, number][] = [
  ['.poster-card .card-art', 13.5, 20.3],
  ['.land-card .card-art, .episode-tile .card-art, .tl-tile', 21.3, 21.3],
  ['.brand-tile', 16.7, 9.5],
  ['.collection-tile', 21.3, 18.5],
  ['.btn-capsule, .title-actions .btn, .state-actions .btn, .hero .btn', 30, 3.7],
  ['.hero-logo, .title-logo', 28.5, 8.6],
  ['.person-photo:not(.xl)', 10.6, 10.6],
];
function tooBig(limits: [string, number, number][]): string[] {
  const out = new Set<string>();
  for (const [what, w, h] of limits)
    for (const e of document.querySelectorAll<HTMLElement>(what)) {
      const [ew, eh] = [(e.offsetWidth / innerWidth) * 100, (e.offsetHeight / innerWidth) * 100];
      if (ew > w || eh > h) out.add(`${e.className.split(' ').slice(0, 2).join('.')} takes ${ew.toFixed(1)}% x ${eh.toFixed(1)}% of the width, the most is ${w}% x ${h}%`);
    }
  return [...out].slice(0, 5);
}

for (const s of SCREENS) {
  test(`every page fits a ${s.name} (${s.w}x${s.h})`, async ({ page }) => {
    test.setTimeout(300_000);
    await enter(page, s);
    const bad: string[] = [];
    for (const path of PAGES) {
      await page.goto(`${path}?layout=${s.layout}&mockSpeed=6`);
      await page.waitForTimeout(800);
      const found = await page.evaluate(faults, [s.w * TV_FLOOR, s.layout === 'tv'] as [number, boolean]);
      if (s.layout === 'tv') found.push(...(await page.evaluate(tooBig, TV_BIGGEST)));
      bad.push(...found.map((f) => `${path}: ${f}`));
    }
    expect(bad, bad.join('\n')).toEqual([]);
  });
}

test('a wide TV page shows the same share of a poster, a word and an icon at 720p and 1080p', async ({ page }) => {
  const share = async (w: number, h: number) => {
    await enter(page, { name: '720p TV', w: w as 1280, h: h as 720, layout: 'tv' });
    await page.goto('/mylist?layout=tv&mockSpeed=6');
    const poster = page.locator('.poster-card').nth(1);
    await expect(poster).toBeVisible();
    const card = (await poster.boundingBox())!.width / w;
    await page.goto('/title/movie/m-meridian?layout=tv&mockSpeed=6');
    const icon = page.getByTestId('title-actions-more').locator('svg');
    await expect(icon).toBeVisible();
    return { card, icon: (await icon.boundingBox())!.width / w, word: (await page.getByTestId('title-actions-more').evaluate(() => parseFloat(getComputedStyle(document.documentElement).fontSize))) / w };
  };
  const small = await share(1280, 720);
  const big = await share(1920, 1080);
  expect(Math.abs(big.card / small.card - 1)).toBeLessThan(0.03);
  expect(Math.abs(big.icon / small.icon - 1)).toBeLessThan(0.05);
  expect(Math.abs(big.word / small.word - 1)).toBeLessThan(0.02);
  expect(big.card).toBeGreaterThan(0.105); // a page of posters: seven across, not nine
  expect(big.card).toBeLessThan(0.12);
});

test('the "..." menu keeps its words readable on a TV however many languages a film has', async ({ page }) => {
  for (const s of SCREENS.slice(0, 3)) {
    await enter(page, s);
    await page.goto('/title/movie/m-meridian?layout=tv&mockSpeed=6');
    await page.getByTestId('title-actions-more').click();
    const menu = page.getByTestId('actions-menu');
    await expect(menu).toBeVisible();
    await page.waitForTimeout(400);
    const m = await menu.evaluate((el) => ({ scrolls: el.scrollHeight - el.clientHeight, row: parseFloat(getComputedStyle(el.querySelector('.tmenu-row')!).fontSize), top: el.getBoundingClientRect().top, bottom: el.getBoundingClientRect().bottom }));
    expect(m.scrolls, `${s.name}: the whole menu shows`).toBeLessThanOrEqual(1);
    expect(m.row / s.w, `${s.name}: a row's words`).toBeGreaterThan(TV_FLOOR);
    expect(m.top).toBeGreaterThanOrEqual(0);
    expect(m.bottom).toBeLessThanOrEqual(s.h);
    // the languages past the first ones are under "More", first in its list, and picking one is a plain choice
    await expect(page.getByTestId('title-subtitleLang-tr')).toHaveCount(0);
    await page.getByTestId('sub-more').click();
    await page.getByTestId('lang-picker-infile').getByTestId('lang-pick-tr').click();
    await expect(page.getByTestId('title-subtitleLang-tr')).toHaveClass(/\bon\b/);
    await expect(page.getByTestId('sub-add-note')).toHaveCount(0);
    await page.getByTestId('title-subtitleLang-off').click(); // as it was, for the next screen
    await expect(page.getByTestId('title-subtitleLang-tr')).toHaveCount(0);
  }
});

for (const path of ['/collections', '/downloads', '/mylist', '/browse']) {
  test(`Fire TV: ${path} opens with its name in sight, not under the top bar`, async ({ page }) => {
    await enter(page, SCREENS[2]);
    await page.goto(`${path}?layout=tv&mockSpeed=6`);
    await page.waitForTimeout(1200);
    const head = (await page.locator('.page h1').first().boundingBox())!;
    const bar = (await page.locator('.tabbar').boundingBox())!;
    expect(head.y).toBeGreaterThanOrEqual(bar.y + bar.height - 1);
  });
}

test('a team page on a TV: the player picture stands clear of the facts, the tabs and the next game', async ({ page }) => {
  for (const s of SCREENS.slice(0, 3)) {
    await enter(page, s);
    await page.goto('/sports/league/nfl?layout=tv&mockSpeed=6');
    await page.getByTestId('league-tab-standings').click();
    await page.locator('[data-testid^="st-"]:not([data-testid^="st-pic"]):not([data-testid^="st-group"])').first().click();
    await expect(page.getByTestId('team-name')).toBeVisible();
    await page.waitForTimeout(1200);
    const edge = await page.evaluate(() => document.querySelector('[data-testid^="tp-tab-"]')!.getBoundingClientRect().left / innerWidth);
    expect(edge, `${s.name}: the page starts where every other page does`).toBeLessThan(0.075);
    const tools = (await page.getByTestId('team-follow').boundingBox())!;
    const chips = (await page.locator('.tm-who .pp-chips').boundingBox())!;
    expect(tools.y - chips.y - chips.height, `${s.name}: Follow has air above it`).toBeGreaterThan(6);
    const rec = (await page.getByTestId('team-record').boundingBox())!;
    expect(Math.abs(rec.y + rec.height / 2 - tools.y - tools.height / 2), `${s.name}: Follow and Record stand on one line`).toBeLessThan(1.5);
    const hits = await page.evaluate(() => {
      // which team is next depends on the day: the longest kind of name has to fit as well
      const next = document.querySelector('.tm-nextcard b');
      if (next) next.textContent = '@ Washington Commanders Football';
      const face = document.querySelector('.pe-team-face');
      if (!face || !face.getClientRects().length) return [];
      const f = face.getBoundingClientRect();
      return [...document.querySelectorAll('.tm-who h1, .tm-who .pp-chip, .tm-nextcard, [data-testid^="tp-tab-"]')]
        .filter((e) => { const r = e.getBoundingClientRect(); return r.right > f.left + 2 && r.left < f.right - 2 && r.bottom > f.top + 2 && r.top < f.bottom - 2; })
        .map((e) => (e.textContent ?? '').slice(0, 30));
    });
    expect(hits, `${s.name}: ${hits.join(' | ')}`).toEqual([]);
  }
});

test('every row name on a TV has one size, with or without an arrow, and its count is never bigger', async ({ page }) => {
  for (const s of SCREENS.slice(0, 3)) {
    await enter(page, s);
    for (const path of ['/', '/movies', '/shows', '/search']) {
      await page.goto(`${path}?layout=tv&mockSpeed=6`);
      await page.waitForTimeout(1500);
      const sizes = await page.evaluate(() => {
        const px = (e: Element) => Math.round(parseFloat(getComputedStyle(e).fontSize) * 10) / 10;
        const names = [...document.querySelectorAll('.page .row-head .row-title')];
        return { names: [...new Set(names.map((n) => px(n.querySelector('.row-title-link') ?? n)))], counts: [...document.querySelectorAll('.page .row-title .count')].map(px) };
      });
      expect(sizes.names.length, `${s.name} ${path}: ${sizes.names.join(', ')}`).toBeLessThanOrEqual(1);
      if (sizes.names.length) expect(Math.max(0, ...sizes.counts), `${s.name} ${path}`).toBeLessThanOrEqual(sizes.names[0]! + 0.5);
    }
  }
});

test('every TV shows the same number of pictures in a row: 4 films, 5 brands, 6 posters', async ({ page }) => {
  for (const s of SCREENS.filter((x) => x.layout === 'tv')) {
    await enter(page, s);
    for (const sel of ['.land-card', '.brand-tile:not(.brand-tile-season)', '.brand-tile-season', '.poster-card']) await expect(page.locator(sel).first()).toBeAttached();
    const across = await page.evaluate(() => {
      const fit = (sel: string) => {
        const e = document.querySelector<HTMLElement>(sel)!;
        const row = getComputedStyle(e.closest('.row-track')!);
        const [left, gap] = [parseFloat(row.paddingLeft), parseFloat(row.columnGap)];
        return Math.floor((innerWidth - 2 * left + gap + 1) / (e.offsetWidth + gap));
      };
      return { films: fit('.land-card'), brands: fit('.brand-tile:not(.brand-tile-season)'), seasons: fit('.brand-tile-season'), posters: fit('.poster-card') };
    });
    expect(across, s.name).toEqual({ films: 4, brands: 5, seasons: 5, posters: 6 });
    // a film's own lettering at the top: the demo has none, so the box it is drawn in is measured
    const logo = await page.evaluate(() => {
      const box = document.createElement('div');
      box.className = 'hero-logo';
      document.querySelector('.hero-content')!.append(box);
      return box.offsetWidth / innerWidth;
    });
    expect(logo, `${s.name}: a film's lettering`).toBeLessThan(0.29);
  }
});

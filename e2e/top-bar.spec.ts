// The top bar on every device (26 Dec 2026, Edison: "we should have the blur just be behind the bar not a blur top bar right? It feels weird to have it be
// inconsistent across devices"): no strip across the screen. And it is Liquid Glass, never a near-solid plate (27 Dec: "the top bar lost its liquid glass, it's
// matte again"): the page's colours come through on every device, and the bar's words still read over the brightest page.
import { expect, test, type Page } from '@playwright/test';
import { PNG } from 'pngjs';

const SIZES = [
  { name: 'computer', w: 1440, h: 900, q: 'glass=full&' },
  { name: 'computer, simple look', w: 1440, h: 900, q: 'glass=lite&' },
  { name: 'computer, lighter animations', w: 1440, h: 900, q: 'glass=full&', lite: true },
  { name: 'phone', w: 390, h: 844, q: 'glass=full&' },
  { name: 'phone, simple look', w: 390, h: 844, q: 'glass=lite&' },
  { name: 'TV', w: 1920, h: 1080, q: 'layout=tv&' },
  { name: 'TV with a 1280 page', w: 1280, h: 720, q: 'layout=tv&' },
  { name: 'Fire TV', w: 960, h: 540, q: 'layout=tv&' },
] as { name: string; w: number; h: number; q: string; lite?: boolean }[];

/** hard black and white stripes, the worst thing that can pass under the bar */
const STRIPES = 'repeating-linear-gradient(90deg,#fff 0 12px,#000 12px 24px)';
/** a test page behind the bar */
const behind = (page: Page, background: string) => page.evaluate(async (bg) => {
  const d = document.getElementById('behind') ?? document.body.appendChild(Object.assign(document.createElement('div'), { id: 'behind' }));
  d.style.cssText = `position:absolute;left:0;top:0;width:100%;height:4000px;z-index:40;background:${bg}`;
  await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
}, background);

async function open(page: Page, s: (typeof SIZES)[number]) {
  if (s.lite) await page.addInitScript(() => addEventListener('DOMContentLoaded', () => document.documentElement.setAttribute('data-lite', '1')));
  await page.setViewportSize({ width: s.w, height: s.h });
  await page.goto(`/profiles?${s.q}mockSpeed=6`);
  await page.getByTestId('profile-edison').click();
  await expect(page.getByTestId('home')).toBeVisible();
  await page.goto(`/title/show/s-lowtide?${s.q}mockSpeed=6`);
  await expect(page.getByRole('heading', { name: 'Episodes' })).toBeVisible();
  await behind(page, STRIPES);
  await page.evaluate(() => scrollTo(0, 400));
  await expect(page.locator('.tabbar-wrap')).toHaveClass(/scrolled/);
  await page.waitForTimeout(800);
}
type Clip = { x: number; y: number; width: number; height: number };
/** the pixels of a strip of the screen. (Cut out of a picture of the whole window: a photo of the strip alone cuts off what the glass's blur can see) */
async function pixels(page: Page, clip: Clip) {
  const all = PNG.sync.read(await page.screenshot());
  const [x, y, width, height] = [clip.x, clip.y, clip.width, clip.height].map(Math.round) as [number, number, number, number];
  const cut = new PNG({ width, height });
  PNG.bitblt(all, cut, x, y, width, height, 0, 0);
  return cut.data;
}
/** the average colour of a strip of the screen */
async function colour(page: Page, clip: Clip) {
  const data = await pixels(page, clip);
  const sum = [0, 0, 0];
  for (let i = 0; i < data.length; i += 4) for (let c = 0; c < 3; c++) sum[c]! += data[i + c]!;
  return sum.map((v) => v / (data.length / 4));
}
/** brightest and darkest pixel (0 to 255) of a strip of the screen */
async function range(page: Page, clip: Clip) {
  const data = await pixels(page, clip);
  let lo = 255, hi = 0;
  for (let i = 0; i < data.length; i += 4) {
    const l = 0.2126 * data[i]! + 0.7152 * data[i + 1]! + 0.0722 * data[i + 2]!;
    lo = Math.min(lo, l);
    hi = Math.max(hi, l);
  }
  return { lo, hi };
}

/** does this browser draw a live blur at all? Playwright's own Chromium 141 (GitHub's machines) paints none, not even on a bare page; newer ones do */
async function drawsBlur(page: Page) {
  const p = await page.context().newPage();
  await p.setContent(`<div style="position:absolute;inset:0;background:repeating-linear-gradient(90deg,#fff 0 12px,#000 12px 24px)"></div>
    <div style="position:fixed;top:0;left:0;width:600px;height:100px;-webkit-backdrop-filter:blur(22px);backdrop-filter:blur(22px)"></div>`);
  const r = await range(p, { x: 200, y: 40, width: 200, height: 4 });
  await p.close();
  return r.hi - r.lo < 100;
}

for (const s of SIZES)
  test(`${s.name}: the bar is clear glass, its words read over any page, and the page beside it is untouched`, async ({ page }) => {
    await open(page, s);
    const phone = s.w < 761;
    const glass = page.locator(phone ? '.phonebar' : '.tabbar');
    const bar = (await glass.boundingBox())!;
    // inside the bar, under its words (the phone's words sit lower), clear of the rim, where the glass bends the page
    const strip = { x: bar.x + bar.height, y: bar.y + bar.height - (phone ? 6 : 11), width: bar.width - 2 * bar.height, height: 3 };
    // (the simple look has no live blur: a deeper tint does the dimming there. The full look counts on the browser drawing its blur and tone curve)
    const full = s.q.startsWith('glass=full') && !s.lite;
    const real = !full || (await drawsBlur(page));
    // no strip: well away from the bar and the buttons, the page is as sharp and bright as anywhere else
    const free = await range(page, phone ? { x: 90, y: 2, width: 60, height: 8 } : { x: bar.x / 2, y: 4, width: 60, height: 8 });
    expect(free.hi).toBeGreaterThan(240);
    expect(free.lo).toBeLessThan(15);
    // words under the bar turn soft (full look) or faint (simple look)
    const inside = await range(page, strip);
    if (real) expect(inside.hi - inside.lo, 'stripes seen through the bar').toBeLessThan(full ? 45 : 150);
    if (full) await expect(glass).toHaveAttribute('data-gl', 'lens');
    // not matte: a red page and a blue page give the bar two clearly different colours (the matte bar of 26 Dec: 28 on a computer, 5 on a TV)
    await behind(page, '#f00');
    const red = await colour(page, strip);
    await behind(page, '#00f');
    const blue = await colour(page, strip);
    expect(red[0]! - blue[0]!, 'red comes through').toBeGreaterThan(80);
    expect(blue[2]! - red[2]!, 'blue comes through').toBeGreaterThan(80);
    // and over a white page it is still dark enough for its white words (4.5 to 1 is grey 118; a TV's large words need 3 to 1, grey 148)
    await behind(page, '#fff');
    if (real) expect((await range(page, strip)).hi, 'the ground under the words').toBeLessThan(s.q.includes('tv') ? 148 : 118);
  });

test('the round buttons and Back keep the bar\'s glass at rest, under the mouse and when focused by the page', async ({ page }) => {
  await open(page, SIZES[0]);
  const look = (el: Element) => { const s = getComputedStyle(el); const own = (v: string) => v.replace(/url\([^)]*\)/g, 'url'); return [s.backgroundColor, own(s.backgroundImage), own(s.backdropFilter), parseFloat(s.borderRadius) * 2 >= el.clientHeight ? 'round' : 'square'].join(' | '); };
  const bar = await page.locator('.tabbar').evaluate(look);
  expect(bar).toContain('| url saturate('); // its own lens
  expect(bar).toContain('round');
  for (const b of [page.locator('.top-right .icon-btn:not(.phone-search)'), page.getByTestId('route-back')]) {
    expect(await b.evaluate(look)).toBe(bar);
    await b.hover();
    await page.waitForTimeout(300);
    expect(await b.evaluate(look)).toBe(bar);
    await b.evaluate((e) => e.classList.add('is-focused'));
    await page.waitForTimeout(300);
    expect(await b.evaluate(look)).toBe(bar);
    await b.evaluate((e) => e.classList.remove('is-focused'));
  }
});

test('Back moves out of the way of the text while the page is scrolled, and back again', async ({ page }) => {
  await open(page, SIZES[0]);
  const back = page.getByTestId('route-back');
  const gutter = await page.evaluate(() => document.querySelector('.tabbar-wrap .brand')!.getBoundingClientRect().left);
  const box = (await back.boundingBox())!;
  expect(box.x + box.width).toBeLessThanOrEqual(gutter);
  expect(box.width).toBeGreaterThanOrEqual(44);
  await page.evaluate(() => scrollTo(0, 0));
  await expect.poll(async () => (await back.boundingBox())!.y).toBeGreaterThan(box.y + 20);
});

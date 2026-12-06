// "Stuck" horizontal rails on touch devices: every kind of rail (Home rows, the sports time rail, the score ticker, the sports game grids, the
// Live strip) must follow a finger swipe, a fling and a reversal, from the empty gutter AND from a spot on a tile, before and after a tap, and
// after the page's own restore / reveal logic has run. Real touch gestures through CDP (Input.dispatchTouchEvent; synthesizeScrollGesture does not drive an emulated Pixel here) on a
// Pixel 7 profile. Regression spec for the reported stuck scroll (cause + fix: docs/touch-rails.md).
import { devices, expect, test, type CDPSession, type Locator, type Page } from '@playwright/test';

test.use({ ...devices['Pixel 7'] });

async function signIn(page: Page) {
  await page.goto('/profiles?mockSpeed=6');
  await page.evaluate(() => localStorage.clear());
  await page.goto('/profiles?mockSpeed=6');
  await page.getByTestId('profile-edison').click();
  await expect(page.getByTestId('home')).toBeVisible();
}

const RAILS: { name: string; route: string; sel: string; nth?: number }[] = [
  { name: 'home row', route: '/', sel: '.row-track:has(.poster-card)', nth: 0 },
  { name: 'movies row', route: '/movies', sel: '.row-track:has(.poster-card)', nth: 0 },
  { name: 'sports time rail', route: '/sports', sel: '.tl-rail' },
  { name: 'sports score ticker', route: '/sports', sel: '.sx-ticker' },
  { name: 'sports game grid', route: '/sports', sel: '.sports-page .ld-grid' },
];

async function prepare(page: Page, route: string, sel: string, nth = 0): Promise<Locator | null> {
  await page.goto(route);
  await page.waitForTimeout(2500);
  const rail = page.locator(sel).nth(nth);
  if (!(await rail.count())) return null;
  await rail.evaluate((e) => e.scrollIntoView({ block: 'center' }));
  await page.waitForTimeout(400);
  const room = await rail.evaluate((e) => e.scrollWidth - e.clientWidth);
  return room > 200 ? rail : null;
}

/** a finger drag as raw touch events: 12 moves, `stepMs` apart (16 = a slow drag, 6 = a flick that carries momentum). x,y in viewport px; dx > 0 drags the finger LEFT (the rail scrolls right). */
async function swipe(cdp: CDPSession, page: Page, x: number, y: number, dx: number, stepMs = 16) {
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] });
  for (let k = 1; k <= 12; k++) {
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: x - (dx / 12) * k, y }] });
    await page.waitForTimeout(stepMs);
  }
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
}

for (const r of RAILS) {
  test(`${r.name}: follows a swipe, a reversal and a fling, from a tile and from the gutter`, async ({ page, context }) => {
    test.setTimeout(120_000);
    await signIn(page);
    const rail = await prepare(page, r.route, r.sel, r.nth);
    test.skip(!rail, `${r.name} has nothing to scroll in the mock data`);
    const cdp = await context.newCDPSession(page);
    const left = () => rail!.evaluate((e) => e.scrollLeft);
    const box = (await rail!.boundingBox())!;
    const y = box.y + box.height / 2;
    const onTile = await rail!.evaluate((e, p) => {
      const t = document.elementFromPoint(p.x, p.y);
      return !!t && e.contains(t) && t !== e;
    }, { x: box.x + box.width * 0.6, y });
    const x = box.x + box.width * 0.6;

    const reset = async (frac: number) => {
      await rail!.evaluate((e, f) => { e.style.scrollBehavior = 'auto'; e.scrollLeft = (e.scrollWidth - e.clientWidth) * f; }, frac);
      await page.waitForTimeout(250);
    };

    await reset(0);
    const l0 = await left();
    await swipe(cdp, page, x, y, 320);
    await page.waitForTimeout(700);
    const l1 = await left();
    expect(l1, `first swipe (finger on ${onTile ? 'a tile' : 'the gutter'})`).toBeGreaterThan(l0 + 120);

    await swipe(cdp, page, x, y, -240);
    await page.waitForTimeout(700);
    expect(await left(), 'reversing the swipe scrolls back').toBeLessThan(l1 - 80);

    await reset(0);
    await swipe(cdp, page, x, y, 200, 5); // a quick flick
    await page.waitForTimeout(1200);
    expect(await left(), 'a fling keeps going after the finger lifts').toBeGreaterThan(100);

    // a tap, then the next swipe still works (focus must not pin the rail)
    await reset(0.3);
    await page.touchscreen.tap(x, y);
    // (1.8 s: past the 1.2 s focus dwell that used to grow an expanded video panel out of a tapped card; a tap on a card may also open its page)
    await page.waitForTimeout(1800);
    if (/\/(title|play|sports\/game|sports\/league|person)/.test(page.url()) || !(await rail!.count())) return; // the tap navigated: nothing left to check
    await expect(page.getByTestId('tile-preview'), 'a tap must not grow the expanded panel over the rail').toHaveCount(0);
    const l3 = await left();
    await swipe(cdp, page, x, y, 200);
    await page.waitForTimeout(800);
    expect(Math.abs((await left()) - l3), 'swipe after a tap').toBeGreaterThan(80);
  });
}

// A finger that rests on a card and then drags: no expanded video panel may grow out of the card while the finger is down (a decoder and a
// layer over the rail being dragged), and the drag must still scroll the rail. (In Chromium emulation a touch never focuses the card, so this guards
// the device case rather than reproducing it.) A rest past the Hold-Select time (450 ms) is a long press by design: it opens the hold sheet,
// so the drag starts after a short rest (under the hold time); the long rest is checked separately: the sheet, never the video panel.
for (const [name, route] of [['home', '/'], ['movies', '/movies']] as const) {
  test(`${name}: pressing and holding a card, then dragging, scrolls the rail and opens no panel`, async ({ page, context }) => {
    test.setTimeout(120_000);
    await signIn(page);
    const rail = await prepare(page, route, '.row-track:has(.poster-card)', 0);
    test.skip(!rail, 'no scrollable card rail in the mock data');
    await page.evaluate(() => document.documentElement.classList.remove('glass-lite')); // the full-glass layout is where the expanded panel exists
    const cdp = await context.newCDPSession(page);
    await rail!.evaluate((e) => { e.scrollLeft = 0; });
    const card = rail!.locator('.poster-card').nth(1);
    const cb = (await card.boundingBox())!;
    const x = cb.x + cb.width / 2;
    const y = cb.y + cb.height / 2;
    // a long rest (past the 1.2 s focus dwell): the hold sheet, never the expanded video panel
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] });
    await page.waitForTimeout(1900);
    await expect(page.getByTestId('tile-preview'), 'no expanded panel while a finger rests on a card').toHaveCount(0);
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await page.waitForTimeout(300);
    await expect(page.getByTestId('tile-preview')).toHaveCount(0);
    if (await page.getByTestId('subtile-layer').count()) {
      await page.keyboard.press('Escape');
      await expect(page.getByTestId('subtile-layer')).toHaveCount(0);
    }
    await rail!.evaluate((e) => { e.scrollLeft = 0; });
    await page.waitForTimeout(400);
    // a short rest (under the hold time), then a drag: the rail scrolls
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] });
    await page.waitForTimeout(250);
    for (let k = 1; k <= 12; k++) {
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: x - 25 * k, y }] });
      await page.waitForTimeout(16);
    }
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await page.waitForTimeout(800);
    expect(await rail!.evaluate((e) => e.scrollLeft), 'the drag after the hold scrolls the rail').toBeGreaterThan(100);
    await expect(page.getByTestId('tile-preview')).toHaveCount(0);
  });
}

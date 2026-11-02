// Round 41: (1) the expanded-tile trailer panel opens from every kind of card on every page of tiles — Home's
// landscape (Continue / Up Next) rows included, brand / service pages; (2) a touch tap on a rail card never scrolls the
// rail (it fought the flick: "stuck rail"), while D-pad focus still scrolls it.
import { expect, test, type Page } from '@playwright/test';

async function signIn(page: Page) {
  await page.goto('/profiles?mockSpeed=6');
  await page.evaluate(() => localStorage.clear());
  await page.goto('/profiles?mockSpeed=6');
  await page.getByTestId('profile-edison').click();
  await expect(page.getByTestId('home')).toBeVisible();
}
const full = (page: Page) => page.evaluate(() => document.documentElement.classList.remove('glass-lite'));

async function hoverFirst(page: Page, sel: string) {
  await page.waitForSelector(sel);
  const card = page.locator(sel).first();
  await card.scrollIntoViewIfNeeded();
  const box = (await card.boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 3);
  await page.mouse.move(box.x + box.width / 2 + 10, box.y + box.height / 3 + 4);
}

for (const [route, sel] of [
  ['/', '.row-track .land-card'],
  ['/', '.row-track .poster-card'],
  ['/service/netflix', '.row-track .poster-card'],
  ['/brand/disney', '.row-track .poster-card'],
] as const) {
  test(`hover dwell opens the trailer panel: ${route} ${sel}`, async ({ page }) => {
    await signIn(page);
    await page.goto(route);
    await page.waitForTimeout(1500); // the skeleton gives way to the rows
    await full(page);
    await hoverFirst(page, sel);
    await expect(page.getByTestId('tile-preview')).toBeVisible({ timeout: 6000 });
  });
}

test.describe('touch', () => {
  test.use({ hasTouch: true, isMobile: true, viewport: { width: 700, height: 900 } });
  test('a touch drag scrolls the rail freely and it stays where it was left (D-pad reveal: tests/unit/rail-reveal.test.ts)', async ({ page }) => {
    await signIn(page);
    await page.goto('/brand/disney');
    await page.waitForTimeout(1500); // the skeleton gives way to the rows
    const track = page.locator('.row-track', { has: page.locator('.poster-card') }).first();
    await track.waitFor();
    await track.scrollIntoViewIfNeeded();
    const left = () => track.evaluate((e) => e.scrollLeft);
    // a finger drag (CDP touch events) moves the rail and it keeps the position it was left at (no snap-back)
    const box = (await track.boundingBox())!;
    const cdp = await page.context().newCDPSession(page);
    const y = box.y + box.height / 2;
    const at = (x: number) => [{ x, y }];
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: at(600) });
    for (let x = 600; x >= 200; x -= 40) await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: at(x) });
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await page.waitForTimeout(600);
    const flicked = await left();
    expect(flicked).toBeGreaterThan(150);
    await page.waitForTimeout(900);
    expect(Math.abs((await left()) - flicked)).toBeLessThan(2);
  });
});

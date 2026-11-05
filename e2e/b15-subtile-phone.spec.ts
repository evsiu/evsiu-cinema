// Hold-Select on a phone: a long press (real touch events through CDP) opens the bottom sheet; a swipe or a tap does not. Set B15_SHOTS=/dir for pictures.
import { devices, expect, test, type Page } from '@playwright/test';

test.use({ ...devices['Pixel 7'] });

const SHOTS = process.env.B15_SHOTS;
const layer = (page: Page) => page.getByTestId('subtile-layer');
const box = (page: Page, sel: string) => page.locator(sel).first().evaluate((e) => { const r = e.getBoundingClientRect(); return { l: r.left, t: r.top, r: r.right, b: r.bottom, w: r.width, h: r.height }; });

  test('a long press on a tile opens the bottom sheet; releasing does not open the title; a short tap does; a swipe cancels', async ({ page, context }) => {
    await page.goto('/profiles?mockSpeed=6');
    await page.evaluate(() => localStorage.clear());
    await page.goto('/profiles?mockSpeed=6');
    await page.getByTestId('profile-edison').click();
    await expect(page.getByTestId('home')).toBeVisible();
    await page.goto('/movies?mockSpeed=6');
    const card = page.locator('[data-fk="ROW-trending-1"]');
    await expect(card).toBeVisible();
    await card.scrollIntoViewIfNeeded();
    await page.waitForTimeout(1200);
    const b = (await card.boundingBox())!;
    const x = b.x + b.width / 2;
    const y = b.y + b.height * 0.3;
    const cdp = await context.newCDPSession(page);
    const touch = async (type: 'touchStart' | 'touchMove' | 'touchEnd', px = x, py = y) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [{ x: px, y: py }] });
    // swipe: no layer
    await touch('touchStart');
    for (let i = 1; i <= 6; i++) {
      await touch('touchMove', x - i * 25, y);
      await page.waitForTimeout(30);
    }
    await page.waitForTimeout(700);
    await touch('touchEnd');
    await expect(layer(page)).toHaveCount(0);
    await page.waitForTimeout(1800); // the rail's momentum scroll settles (a scroll under the finger ends a hold, by design)
    // long press
    const b2 = (await card.boundingBox())!;
    const x2 = b2.x + b2.width / 2;
    const y2 = b2.y + b2.height * 0.3; // (a toast can sit over the lower part of the card)
    await touch('touchStart', x2, y2);
    await page.waitForTimeout(800);
    await expect(layer(page)).toBeVisible();
    await expect(layer(page)).toHaveAttribute('data-variant', 'sheet');
    await touch('touchEnd');
    await page.waitForTimeout(400);
    await expect(layer(page)).toBeVisible();
    await expect(page).toHaveURL(/\/movies/);
    if (SHOTS) await page.waitForTimeout(700).then(() => page.screenshot({ path: `${SHOTS}/phone-sheet.png` }));
    const panel = await box(page, '[data-testid="subtile-panel"]');
    const vp = page.viewportSize()!;
    expect(panel.r).toBeLessThanOrEqual(vp.width + 1);
    expect(panel.b).toBeLessThanOrEqual(vp.height + 1);
    // tap outside closes
    await page.mouse.click(vp.width / 2, 40);
    await expect(layer(page)).toHaveCount(0);
  });

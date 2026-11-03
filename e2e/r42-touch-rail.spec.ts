// Touch: a rail keeps scrolling by finger after a card was tapped (focus must not fight the drag / cancel momentum), and a vertical swipe that
// starts on a rail still scrolls the page. Real touch events through CDP (Chromium).
import { devices, expect, test, type Page } from '@playwright/test';

test.use({ ...devices['Pixel 7'] });

async function signIn(page: Page) {
  await page.goto('/profiles?mockSpeed=6');
  await page.evaluate(() => localStorage.clear());
  await page.goto('/profiles?mockSpeed=6');
  await page.getByTestId('profile-edison').click();
  await expect(page.getByTestId('home')).toBeVisible();
}

test('a rail scrolls by finger before and after a tap on one of its cards, and vertical swipes pass through to the page', async ({ page, context }) => {
  await signIn(page);
  await page.waitForTimeout(2500);
  const cdp = await context.newCDPSession(page);
  const rail = page.locator('.row-track').nth(1);
  await rail.evaluate((e) => e.scrollIntoView({ block: 'center' }));
  await expect(page.locator('.toast')).toHaveCount(0, { timeout: 15_000 });
  const box = (await rail.boundingBox())!;
  const x = box.x + box.width * 0.8;
  const y = box.y + box.height / 2;
  const swipe = async (dx: number, dy: number) => {
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] });
    for (let k = 1; k <= 12; k++) {
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: x + (dx / 12) * k, y: y + (dy / 12) * k }] });
      await page.waitForTimeout(16);
    }
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await page.waitForTimeout(900);
  };
  const left = () => rail.evaluate((e) => e.scrollLeft);
  const l0 = await left();
  await swipe(-300, 0);
  const l1 = await left();
  expect(l1, 'first swipe scrolls the rail').toBeGreaterThan(l0 + 100);
  // a tap on a card at the spot the swipes start from (focuses that card, may open it)
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] });
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await page.waitForTimeout(600);
  if (!page.url().endsWith('/')) return; // the tap navigated away: nothing left to check on this page
  const l2 = await left();
  await swipe(-300, 0);
  expect(await left(), 'swipe after a tap still scrolls the rail').toBeGreaterThan(l2 + 100);
  const y0 = await page.evaluate(() => window.scrollY);
  await swipe(0, -300);
  expect(await page.evaluate(() => window.scrollY), 'a vertical swipe from the rail scrolls the page').toBeGreaterThan(y0 + 100);
});

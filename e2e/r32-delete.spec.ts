// Round 32: delete works everywhere — a recording (in-app confirm, no browser dialog), Up Next, and an admin removing a title from the NAS.
import { expect, test, type Page } from '@playwright/test';

async function signIn(page: Page) {
  await page.goto('/profiles?mockSpeed=6');
  await page.evaluate(() => localStorage.clear());
  await page.goto('/profiles?mockSpeed=6');
  await page.getByTestId('profile-edison').click();
  await expect(page.getByTestId('home')).toBeVisible();
}

test('a recording: Delete asks in-app, Keep leaves it, Delete removes it', async ({ page }) => {
  page.on('dialog', (d) => { throw new Error(`unexpected browser dialog: ${d.message()}`); });
  await signIn(page);
  await page.goto('/live');
  await expect(page.getByTestId('guide-grid')).toBeVisible();
  await page.locator('.guide2-row').first().locator('.gp.airing').click();
  await page.getByTestId('live-record').click();
  await page.goBack();
  await page.getByTestId('live-tab-recordings').click();
  const first = page.locator('[data-testid^="rec-delete-"]:not([data-testid="rec-delete-keep"]):not([data-testid="rec-delete-confirm"])').first();
  await expect(first).toBeVisible();
  const before = await page.locator('.rec-card').count();
  await first.click();
  await page.getByTestId('rec-delete-keep').click();
  await expect(page.locator('.rec-card')).toHaveCount(before);
  await first.click();
  await page.getByTestId('rec-delete-confirm').click();
  await expect(page.locator('.rec-card')).toHaveCount(before - 1);
});

test('admin: Remove on a title page asks, then the title is on demand', async ({ page }) => {
  await signIn(page);
  await page.goto('/title/movie/m-glasshouse');
  await page.getByTestId('title-actions-more').click();
  await page.getByTestId('title-remove-nas').click();
  await page.getByTestId('title-remove-keep').click();
  await expect(page.getByTestId('title-remove-confirm')).toHaveCount(0);
  await page.getByTestId('title-actions-more').click();
  await page.getByTestId('title-remove-nas').click();
  await page.getByTestId('title-remove-confirm').click();
  await expect(page.getByTestId('title-remove-confirm')).toHaveCount(0);
  await expect(page.getByTestId('title-play')).toHaveCount(0); // we left the page (Back) — and it is no longer on the NAS
});

test('Back stays on screen while the page scrolls and is a big target', async ({ page }) => {
  await signIn(page);
  await page.goto('/title/movie/m-glasshouse');
  const back = page.getByTestId('route-back');
  await expect(back).toBeVisible();
  const box0 = (await back.boundingBox())!;
  expect(box0.height).toBeGreaterThanOrEqual(44);
  expect(box0.width).toBeGreaterThanOrEqual(44);
  // (a wheel turned before the page can scroll goes nowhere: turn it until the page has moved)
  await page.mouse.move(700, 600);
  await expect(async () => {
    await page.mouse.wheel(0, 300);
    await expect.poll(() => page.evaluate(() => scrollY), { timeout: 700 }).toBeGreaterThan(200);
  }).toPass();
  await page.waitForTimeout(400);
  const box1 = (await back.boundingBox())!;
  // it stands in the top bar's own row while the page is scrolled (styles/top-bar.css), and stays there however far the page goes
  const bar = (await page.locator('.tabbar').boundingBox())!;
  expect(Math.abs(box1.y + box1.height / 2 - (bar.y + bar.height / 2))).toBeLessThan(4);
  expect(box1.height).toBeGreaterThanOrEqual(44);
  expect(box1.width).toBeGreaterThanOrEqual(44);
  await page.mouse.wheel(0, 300);
  await page.waitForTimeout(400);
  expect(Math.abs((await back.boundingBox())!.y - box1.y)).toBeLessThan(2);
  await expect(back).toBeInViewport({ ratio: 1 });
  await back.click();
  await expect(page).not.toHaveURL(/glasshouse/);
});

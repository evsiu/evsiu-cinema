// Round 29: Formula 1 season analytics (mock): reachable from the F1 league page, hidden behind the spoiler veil until you ask,
// then the animated points race (follow a driver), podium, constructors, the latest race with places gained, the calendar.
import { expect, test, type Page } from '@playwright/test';

async function signIn(page: Page) {
  await page.goto('/profiles?mockSpeed=6');
  await page.evaluate(() => localStorage.clear());
  await page.goto('/profiles?mockSpeed=6');
  await page.getByTestId('profile-edison').click();
  await expect(page.getByTestId('home')).toBeVisible();
}
const shot = (page: Page, n: string) => page.screenshot({ path: `test-results/shots/r29-${n}.png`, fullPage: true });

test('F1 analytics: veil first, then the points race, podium, constructors, latest race and calendar', async ({ page }) => {
  await signIn(page);
  await page.goto('/sports/league/f1');
  await page.getByTestId('league-f1').click();
  await expect(page.getByTestId('f1-page')).toBeVisible();
  await expect(page.getByTestId('f1-veil')).toBeVisible(); // scores are hidden by default: no spoilers
  await expect(page.getByTestId('f1-race')).toHaveCount(0);
  await page.getByTestId('f1-reveal').click();
  await expect(page.getByTestId('f1-race')).toBeVisible();
  expect(await page.locator('.f1-line').count()).toBe(8);
  await page.waitForTimeout(2200); // the lines draw in
  await shot(page, 'f1');
  // follow a driver: the others fade
  const first = page.locator('[data-testid^="f1-driver-"]').first();
  await first.click();
  await expect(page.locator('.f1-line.on')).toHaveCount(1);
  expect(await page.locator('.f1-line.dim').count()).toBe(7);
  await first.click();
  await expect(page.locator('.f1-line.on')).toHaveCount(0);
  await expect(page.getByTestId('f1-podium').locator('.f1-step')).toHaveCount(3);
  expect(await page.getByTestId('f1-teams').locator('.f1-team').count()).toBeGreaterThan(3);
  expect(await page.getByTestId('f1-last').locator('.f1-row').count()).toBeGreaterThan(5);
  expect(await page.getByTestId('f1-calendar').locator('.f1-round.done').count()).toBeGreaterThan(0);
});

test('F1 analytics: "Always show scores" turns the setting off and the page opens straight to the data', async ({ page }) => {
  await signIn(page);
  await page.goto('/sports/f1');
  await page.getByTestId('f1-always').click();
  await expect(page.getByTestId('f1-race')).toBeVisible();
  await page.goto('/sports/f1');
  await expect(page.getByTestId('f1-race')).toBeVisible();
  await expect(page.getByTestId('f1-veil')).toHaveCount(0);
});

test('F1 analytics: phone width stays inside the screen', async ({ browser }) => {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const page = await ctx.newPage();
  await signIn(page);
  await page.goto('/sports/f1');
  await page.getByTestId('f1-reveal').click();
  await expect(page.getByTestId('f1-last')).toBeVisible();
  await page.waitForTimeout(1500);
  const over = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  expect(over).toBeLessThanOrEqual(1);
  await shot(page, 'f1-phone');
  await ctx.close();
});

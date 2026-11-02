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
  await expect(page.getByTestId('f1-drivers')).toHaveCount(0);
  // the schedule is not a spoiler: next race countdown, sessions in local time and the circuit card show behind the veil
  await expect(page.getByTestId('f1-next')).toBeVisible();
  await expect(page.getByTestId('f1-countdown')).toBeVisible();
  expect(await page.getByTestId('f1-sessions').locator('li').count()).toBeGreaterThan(3);
  await expect(page.getByTestId('f1-circuit')).toBeVisible();
  await expect(page.getByTestId('f1-hero-last')).toContainText('Result hidden');
  await expect(page.getByTestId('f1-hero-last').locator('.f1h-podium')).toHaveCount(0);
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
  // drivers table with movement arrows, results with the fastest-lap badge, the starting grid, a calendar pick changes the weekend
  expect(await page.getByTestId('f1-drivers').locator('.f1-trow').count()).toBeGreaterThanOrEqual(8);
  expect(await page.getByTestId('f1-drivers').locator('.f1-move.up, .f1-move.down').count()).toBeGreaterThan(0);
  expect(await page.getByTestId('f1-teams').locator('.f1-move.up, .f1-move.down').count()).toBeGreaterThan(0);
  await expect(page.getByTestId('f1-last').locator('.f1-fl')).toHaveCount(1);
  await expect(page.getByTestId('f1-hero-last').locator('.f1h-podium li')).toHaveCount(3);
  expect(await page.getByTestId('f1-grid').locator('.f1-slot').count()).toBeGreaterThan(5);
  await page.getByTestId('f1-round-3').click();
  await expect(page.getByTestId('f1-sessions')).toContainText('Round 3');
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
  await expect(page.getByTestId('f1-next')).toBeVisible();
  const over = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  expect(over).toBeLessThanOrEqual(1);
  await shot(page, 'f1-phone');
  await ctx.close();
});

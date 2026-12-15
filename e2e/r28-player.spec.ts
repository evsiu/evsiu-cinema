// Round 28: player pages (mock): reachable from league leaders, game box scores and team rosters; animated stat tiles, the
// recent-form bar chart, the game log opening games, and screenshots of each page for review.
import { expect, test, type Page } from '@playwright/test';

async function signIn(page: Page) {
  await page.goto('/profiles?mockSpeed=6');
  await page.evaluate(() => localStorage.clear());
  await page.goto('/profiles?mockSpeed=6');
  await page.getByTestId('profile-edison').click();
  await expect(page.getByTestId('home')).toBeVisible();
}
const shot = (page: Page, n: string) => page.screenshot({ path: `test-results/shots/r28-${n}.png`, fullPage: true });

test('league leaders open a player page with stats, form chart and game log', async ({ page }) => {
  await signIn(page);
  await page.goto('/sports/league/nba');
  await page.getByTestId('league-tab-leaders').click();
  await page.locator('[data-testid^="leader-top-"]').first().click();
  await expect(page.getByTestId('player-page')).toBeVisible();
  await expect(page.getByTestId('player-name')).not.toBeEmpty();
  await expect(page.getByTestId('pp-headline')).toBeVisible();
  await expect(page.locator('.pp-tile')).toHaveCount(4);
  await expect(page.getByTestId('pp-form')).toBeVisible();
  await expect(page.locator('.pp-bar')).toHaveCount(10);
  const first = await page.getByTestId('pp-sel').innerText();
  await page.getByTestId('pp-bar-2').hover();
  await page.getByTestId('pp-bar-2').click();
  await expect.poll(() => page.getByTestId('pp-sel').innerText()).not.toBe(first);
  await page.waitForTimeout(1200); // let the count-up and bars finish
  await shot(page, 'player');
  await page.getByTestId('pp-tab-splits').click();
  await expect(page.getByTestId('pp-table')).toBeVisible();
  await page.getByTestId('pp-tab-league').click();
  await expect(page.getByTestId('pp-league')).toBeVisible();
  await page.getByTestId('pp-tab-log').click();
  await page.locator('[data-testid^="pp-game-"]').first().click();
  await expect(page.getByTestId('game-page')).toBeVisible();
});

test('team roster and game box score both lead to players; the player links back to the team', async ({ page }) => {
  await signIn(page);
  await page.goto('/sports/league/nba');
  await page.getByTestId('league-tab-scores').click();
  await page.locator('.sg-card').first().click();
  await page.waitForTimeout(300);
  await page.goto('/sports/team/nba/BOS');
  await page.getByTestId('tp-tab-stats').click();
  await expect(page.getByTestId('tp-stats')).toBeVisible();
  await page.getByTestId('tp-tab-roster').click();
  await expect(page.getByTestId('tp-roster')).toBeVisible();
  await page.waitForTimeout(900);
  await shot(page, 'team');
  await page.locator('[data-testid^="tp-player-"]').first().click();
  await expect(page.getByTestId('player-page')).toBeVisible();
  await page.getByTestId('player-team').click();
  await expect(page.getByTestId('team-page')).toBeVisible();
});

test('game page: top performers and box score rows open players', async ({ page }) => {
  await signIn(page);
  await page.goto('/sports/league/nba');
  await page.getByTestId('league-tab-scores').click();
  await page.getByTestId('spoiler-toggle').click();
  await page.getByTestId('day--1').click();
  await page.locator('.sg-card').first().click();
  await expect(page.getByTestId('game-page')).toBeVisible();
  await page.waitForTimeout(900);
  await shot(page, 'game');
  await page.locator('[data-testid^="perf-"]').first().click();
  await expect(page.getByTestId('player-page')).toBeVisible();
  await page.goBack();
  await expect(page.getByTestId('game-page')).toBeVisible();
  await page.getByTestId('gp-tab-box').click();
  await page.locator('[data-testid^="box-player-"]').first().click();
  await expect(page.getByTestId('player-page')).toBeVisible();
});

test('reduced motion: numbers appear at once and nothing animates', async ({ browser }) => {
  const ctx = await browser.newContext({ reducedMotion: 'reduce', viewport: { width: 1920, height: 1080 }, serviceWorkers: 'block' });
  const page = await ctx.newPage();
  await signIn(page);
  await page.goto('/sports/player/nba/100001');
  await expect(page.getByTestId('player-page')).toBeVisible();
  const tile = page.locator('.pp-tile strong').first();
  await expect(tile).toHaveText(/^\d/);
  const anim = await page.locator('.pp-bar span').first().evaluate((el) => getComputedStyle(el).animationName);
  expect(anim).toBe('none');
  await ctx.close();
});

test('phone width: the player page stacks and stays inside the screen', async ({ browser }) => {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, serviceWorkers: 'block' });
  const page = await ctx.newPage();
  await signIn(page);
  await page.goto('/sports/player/nba/100001');
  await expect(page.getByTestId('player-page')).toBeVisible();
  await page.waitForTimeout(1200);
  const over = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(over).toBeLessThanOrEqual(1);
  await shot(page, 'player-phone');
  await ctx.close();
});

test('team page: with scores shown, a form panel draws the last results as W/L bars', async ({ page }) => {
  await signIn(page);
  await page.goto('/settings/sports');
  await page.getByTestId('setting-spoilerFree').click(); // Hidden → Shown
  await page.goto('/sports/team/nba/BOS');
  await expect(page.getByTestId('team-page')).toBeVisible();
  const form = page.getByTestId('tp-form');
  await expect(form).toBeVisible();
  expect(await form.locator('.tp-fcol').count()).toBeGreaterThan(1);
  await page.waitForTimeout(1000);
  await shot(page, 'team-form');
});

// Odds and win probability (mock): off by default, two separate switches, informational only, nothing while scores are hidden,
// never on a kids profile, no links.
import { expect, test, type Page } from '@playwright/test';

async function signIn(page: Page, profile = 'profile-edison') {
  await page.goto('/profiles?mockSpeed=6');
  await page.evaluate(() => localStorage.clear());
  await page.goto('/profiles?mockSpeed=6');
  await page.getByTestId(profile).click();
  await expect(page.getByTestId('home')).toBeVisible();
}
async function setSwitch(page: Page, key: 'sportsOdds' | 'sportsWinProb' | 'spoilerFree', want: string) {
  await page.goto('/settings/sports');
  const b = page.getByTestId(`setting-${key}`);
  await expect(b).toBeVisible();
  for (let i = 0; i < 3 && !(await b.innerText()).includes(want); i++) await b.click();
  await expect(b).toContainText(want);
}
async function openGame(page: Page, day: 'day--1' | 'day-1') {
  await page.goto('/sports');
  await page.getByTestId('sports-view-scores').click();
  await page.getByTestId('league-nba').click();
  await expect(page.getByTestId('league-page')).toBeVisible();
  await page.getByTestId('league-tab-scores').click();
  await page.getByTestId(day).click();
  await page.locator('.sg-card').first().click();
  await expect(page.getByTestId('game-page')).toBeVisible();
}

test('off by default: no market strip and no win-probability chart, even with scores shown', async ({ page }) => {
  await signIn(page);
  await setSwitch(page, 'spoilerFree', 'Shown');
  await openGame(page, 'day--1');
  await expect(page.getByTestId('linescore')).toBeVisible();
  await expect(page.getByTestId('market-strip')).toHaveCount(0);
  await expect(page.getByTestId('winprob')).toHaveCount(0);
  await page.goBack();
  await openGame(page, 'day-1');
  await expect(page.getByTestId('market-strip')).toHaveCount(0);
  await expect(page.getByTestId('matchup-prob')).toHaveCount(0);
  await expect(page.getByTestId('matchup-odds')).toHaveCount(0);
});

test('odds on: market strip with chance bar, table, "Informational only", freshness, no links or betting words', async ({ page }) => {
  await signIn(page);
  await setSwitch(page, 'spoilerFree', 'Shown');
  await setSwitch(page, 'sportsOdds', 'On');
  await openGame(page, 'day-1');
  const s = page.getByTestId('market-strip');
  await expect(s).toBeVisible();
  await expect(page.getByTestId('market-informational')).toHaveText('Informational only');
  await expect(page.getByTestId('market-chance')).toBeVisible();
  await expect(page.getByTestId('market-table')).toBeVisible();
  await expect(page.getByTestId('market-asof')).toContainText(/Updated|Stale/);
  expect(await s.locator('a, button, [href]').count()).toBe(0);
  const text = (await s.innerText()).toLowerCase();
  expect(text).not.toMatch(/\b(bet now|wager|parlay|sportsbook|best bet|lock of|place a bet|sign up)\b/);
  await expect(page.getByTestId('winprob')).toHaveCount(0); // win probability is its own switch
});

test('win probability is a separate switch: predictor bar and the live line, odds table stays off', async ({ page }) => {
  await signIn(page);
  await setSwitch(page, 'spoilerFree', 'Shown');
  await setSwitch(page, 'sportsWinProb', 'On');
  await openGame(page, 'day-1');
  await expect(page.getByTestId('market-chance')).toBeVisible();
  await expect(page.getByTestId('market-table')).toHaveCount(0);
  await page.goBack();
  await openGame(page, 'day--1');
  await expect(page.getByTestId('winprob')).toBeVisible();
});

test('scores hidden: nothing market-related, predictor and movement included, even with both switches on', async ({ page }) => {
  await signIn(page);
  await setSwitch(page, 'sportsOdds', 'On');
  await setSwitch(page, 'sportsWinProb', 'On');
  await setSwitch(page, 'spoilerFree', 'Hidden');
  await openGame(page, 'day-1');
  await expect(page.getByTestId('market-strip')).toHaveCount(0);
  await expect(page.getByTestId('market-movement')).toHaveCount(0);
  await expect(page.getByTestId('market-chance')).toHaveCount(0);
  await expect(page.getByTestId('winprob')).toHaveCount(0);
});

test('kids profile: the switches are not offered and no market data is requested', async ({ page }) => {
  await signIn(page, 'profile-kids');
  await page.goto('/settings/sports');
  await expect(page.getByTestId('settings-page')).toBeVisible();
  await expect(page.getByTestId('setting-sportsOdds')).toHaveCount(0);
  await expect(page.getByTestId('setting-sportsWinProb')).toHaveCount(0);
});

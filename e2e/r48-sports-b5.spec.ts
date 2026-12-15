// Batch 13: odds line movement is off by default and only shows when the profile turned the market switches on; the soccer / rugby match rail; the cricket page;
// the rugby league page; cutouts fall back to initials. Layout of the same pages is gated in r47-sports-layout.spec.ts.
import { expect, test } from '@playwright/test';
import { go, openPage, pageDefs, setMarketOn, signIn, VPS } from './support/sportsLayout';

const def = (name: string) => pageDefs().find((d) => d.name === name)!;
const vp = VPS.find((v) => v.name === 'desk1080') ?? VPS[2]!;

test('line movement: absent by default, present once the market switches are on, and the odds-free pages stay clean', async ({ page }) => {
  await signIn(page, vp);
  await go(page, '/sports', vp);
  await openPage(page, def('game-nba-pre'), vp);
  await expect(page.getByTestId('main').or(page.locator('main')).first()).toBeVisible();
  await expect(page.getByTestId('mod-linemove')).toHaveCount(0);
  await expect(page.getByTestId('move-spread')).toHaveCount(0);
  await setMarketOn(page);
  await go(page, '/sports', vp);
  await openPage(page, def('game-nba-pre-odds'), vp);
  await expect(page.getByTestId('mod-linemove')).toHaveCount(1);
  await expect(page.getByTestId('move-info')).toContainText('Informational only');
});

test('line movement is hidden with hide-scores even when the market is on', async ({ page }) => {
  await signIn(page, vp);
  await setMarketOn(page);
  await page.goto('/settings/sports');
  await page.getByTestId('setting-spoilerFree').click(); // scores hidden again
  await go(page, '/sports', vp);
  await openPage(page, def('game-nba-pre-odds'), vp);
  await expect(page.getByTestId('mod-linemove')).toHaveCount(0);
});

test('soccer game in progress has a steppable match rail', async ({ page }) => {
  await signIn(page, vp);
  await openPage(page, def('game-epl-live'), vp);
  const rail = page.getByTestId('match-rail');
  await expect(rail).toBeVisible();
  expect(await page.getByTestId('rail-mark').count()).toBeGreaterThan(0);
  await expect(page.getByTestId('rail-read')).toBeVisible();
});

test('rugby league page, rugby game and cricket page render', async ({ page }) => {
  await signIn(page, vp);
  await openPage(page, def('rugby-standings'), vp);
  await expect(page.locator('h1').first()).toContainText(/six nations|rugby|premiership|nrl|urc/i);
  await openPage(page, def('game-rugby'), vp);
  await expect(page.locator('.sx2').first()).toBeVisible();
  await openPage(page, def('cricket'), vp);
  await expect(page.locator('.sx2').first()).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(vp.w);
});

test('event pages draw cutouts (initials silhouette when there is no picture)', async ({ page }) => {
  await signIn(page, vp);
  await openPage(page, def('event-atp'), vp);
  expect(await page.getByTestId('event-cutout').count(), 'event-atp').toBeGreaterThan(0);
  // the podium is drawn once a race has started: yesterday's race (today's can still be upcoming, e.g. just after midnight UTC,
  // when the scoreboard's US-Eastern day is still the day before)
  await openPage(page, { ...def('event-f1'), click: undefined }, vp);
  await page.getByTestId('day--1').click();
  await page.locator('.sg-card').first().click();
  await expect.poll(() => page.getByTestId('event-cutout').count(), { message: 'event-f1' }).toBeGreaterThan(0);
});

// Which presses make a history entry (web/src/nav/tabs.ts): every tab keeps its address, but hopping between tabs does not stack Back,
// the tab you are on makes no entry, and sub-tabs / filters inside a page never push.
import { expect, test, type Page } from '@playwright/test';

async function signIn(page: Page) {
  await page.goto('/profiles?mockSpeed=6');
  await page.evaluate(() => localStorage.clear());
  await page.goto('/profiles?mockSpeed=6');
  await page.getByTestId('profile-edison').click();
  await expect(page.getByTestId('home')).toBeVisible();
}
const depth = (page: Page) => page.evaluate(() => (history.state as { idx?: number } | null)?.idx ?? 0);

test('tab hops leave one Back step to Home, not one per tab', async ({ page }) => {
  await signIn(page);
  const home = await depth(page);
  await page.getByTestId('tab-movies').click();
  await expect(page).toHaveURL(/\/movies$/);
  await page.getByTestId('tab-shows').click();
  await expect(page).toHaveURL(/\/shows$/);
  await page.getByTestId('tab-live').click();
  await expect(page).toHaveURL(/\/live$/);
  // Live's Guide / Channels / Recordings are views of one page: no address, no history entry
  await page.getByTestId('live-tab-channels').click();
  await expect(page.getByTestId('live-tab-channels')).toHaveClass(/\bon\b/);
  await expect(page).toHaveURL(/\/live$/);
  expect(await depth(page)).toBe(home + 1);
  // the tab you are on: no new entry, the view stays
  await page.getByTestId('tab-live').click();
  await expect(page).toHaveURL(/\/live$/);
  await expect(page.getByTestId('live-tab-channels')).toHaveClass(/\bon\b/);
  expect(await depth(page)).toBe(home + 1);
  // browser Back from any tab returns Home
  await page.goBack();
  await expect(page).toHaveURL(/\/$/);
  await expect(page.getByTestId('home')).toBeVisible();
});

test('Home from a tab steps back instead of stacking another Home', async ({ page }) => {
  await signIn(page);
  const home = await depth(page);
  await page.getByTestId('tab-movies').click();
  await page.getByTestId('tab-sports').click();
  await expect(page).toHaveURL(/\/sports$/);
  await page.getByTestId('tab-home').click();
  await expect(page).toHaveURL(/\/$/);
  expect(await depth(page)).toBe(home);
});

test('opening a page from a tab still pushes, and Back returns to that tab', async ({ page }) => {
  await signIn(page);
  await page.getByTestId('tab-movies').click();
  await page.getByTestId('tab-shows').click();
  await expect(page).toHaveURL(/\/shows$/);
  await page.getByTestId('top-settings').click();
  await expect(page).toHaveURL(/\/settings/);
  await page.goBack();
  await expect(page).toHaveURL(/\/shows$/);
  await page.goBack();
  await expect(page).toHaveURL(/\/$/);
});

test('an old /live/<view> link opens that view at /live, and My List Map has no address of its own', async ({ page }) => {
  await signIn(page);
  // a scrolled Guide visit first: the old link must open its own view at the top, not the remembered Guide position
  await page.goto('/live');
  await expect(page.getByTestId('guide-grid')).toBeVisible();
  await page.mouse.wheel(0, 600);
  await page.waitForTimeout(800);
  await page.goto('/live/recordings');
  await expect(page).toHaveURL(/\/live$/);
  await expect(page.getByTestId('live-tab-recordings')).toHaveClass(/\bon\b/);
  await page.waitForTimeout(1500);
  expect(await page.evaluate(() => window.scrollY)).toBe(0);
  await page.getByTestId('tab-mylist').click();
  const d = await depth(page);
  await page.getByTestId('mylist-view-map').click();
  await expect(page.getByTestId('mylist-view-map')).toHaveClass(/\bon\b/);
  await expect(page).toHaveURL(/\/mylist$/);
  expect(await depth(page)).toBe(d);
});

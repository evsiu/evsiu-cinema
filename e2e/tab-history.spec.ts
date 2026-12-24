// Which presses make a history entry (web/src/nav/tabs.ts): every tab keeps its address, but hopping between tabs does not stack Back,
// the tab you are on makes no entry, and sub-tabs / filters inside a page never push.
import { expect, test, type Page } from '@playwright/test';
import { loadFresh } from './support/reload';

async function signIn(page: Page) {
  await loadFresh(page, '/profiles?mockSpeed=6');
  await page.evaluate(() => localStorage.clear());
  await loadFresh(page, '/profiles?mockSpeed=6');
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

test('an old /live/<view> link opens that view at /live, and a tab hop replaces rather than stacking Back', async ({ page }) => {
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
  // a tab hop replaces rather than stacking Back
  await page.getByTestId('tab-movies').first().click();
  await expect(page).toHaveURL(/\/movies$/);
  expect(await depth(page)).toBe(d);
});

// 15 Dec 2026, Edison: a friend searched "cnn" on Live, switched tab, came back and the search was still there. A tab press opens its page
// fresh (find text, filters, sub-tab, scroll); history Back still returns to the page as it was left.
test('a tab press resets the page it opens; Back restores it', async ({ page }) => {
  await signIn(page);
  await page.getByTestId('tab-live').click();
  await expect(page).toHaveURL(/\/live$/);
  await page.getByTestId('live-tab-channels').click();
  await expect(page.getByTestId('live-tab-channels')).toHaveClass(/\bon\b/);
  const find = page.getByTestId('live-find');
  await find.fill('cnn');
  await expect(find).toHaveValue('cnn');
  // away with a tab, back with a tab: fresh
  await page.getByTestId('tab-movies').click();
  await expect(page).toHaveURL(/\/movies$/);
  await page.getByTestId('tab-live').click();
  await expect(page).toHaveURL(/\/live$/);
  await expect(page.getByTestId('live-tab-guide')).toHaveClass(/\bon\b/);
  await expect(page.getByTestId('live-find')).toHaveValue('');
  // the same again, but come back with Back from a page opened on Live: kept
  await page.getByTestId('live-tab-channels').click();
  await find.fill('cnn');
  await page.getByTestId('top-settings').click();
  await expect(page).toHaveURL(/\/settings/);
  await page.goBack();
  await expect(page).toHaveURL(/\/live$/);
  await expect(page.getByTestId('live-tab-channels')).toHaveClass(/\bon\b/);
  await expect(page.getByTestId('live-find')).toHaveValue('cnn');
});

test('Sports opens on its first view after a tab press, not the view picked last time', async ({ page }) => {
  await signIn(page);
  await page.getByTestId('tab-sports').click();
  await expect(page).toHaveURL(/\/sports$/);
  await page.getByTestId('sports-view-scores').click();
  await expect(page.getByTestId('sports-view-scores')).toHaveClass(/\bon\b/);
  await page.getByTestId('tab-home').click();
  await expect(page).toHaveURL(/\/$/);
  await page.getByTestId('tab-sports').click();
  await expect(page.getByTestId('sports-view-home')).toHaveClass(/\bon\b/);
});

// Audit fixes (2026-10-17) in the browser, mock mode: "Reconnecting to evsiu…" instead of the demo when /api/config
// fails, the PIN pad (4–8 digits, OK), Manage profiles as a scoped admin elevation (the viewer stays), Sports cards
// that aren't on the NAS say so instead of opening a broken player.
import { expect, test, type Page } from '@playwright/test';

async function fresh(page: Page) {
  await page.goto('/profiles?mockSpeed=6');
  await page.evaluate(() => localStorage.clear());
  await page.goto('/profiles?mockSpeed=6');
}

test('a failing /api/config shows "Reconnecting to evsiu…" and continues on its own (never silently the demo)', async ({ page }) => {
  let n = 0;
  await page.route('**/api/config', async (route) => {
    if (n++ < 2) return route.fulfill({ status: 503, contentType: 'application/json', body: JSON.stringify({ error: 'starting' }) });
    return route.continue();
  });
  await page.goto('/profiles');
  await expect(page.getByTestId('boot-reconnecting')).toBeVisible();
  await expect(page.getByTestId('boot-reconnecting')).toContainText('Reconnecting to evsiu');
  // the BFF answers (MODE=mock here): the app starts by itself
  await expect(page.getByTestId('profile-edison')).toBeVisible({ timeout: 15_000 });
  expect(n).toBeGreaterThanOrEqual(3);
});

test('Manage profiles from Who’s watching is a scoped admin elevation: the signed-in viewer stays who they were', async ({ page }) => {
  await fresh(page);
  await page.getByTestId('profile-guest').click();
  await expect(page.getByTestId('home')).toBeVisible();
  await page.goto('/profiles');
  await page.getByTestId('profiles-manage').click();
  await expect(page.getByTestId('manage-profiles')).toBeVisible();
  await expect(page.getByTestId('manage-edison')).toBeVisible();
  await page.getByTestId('manage-done').click();
  await expect(page).toHaveURL(/\/profiles$/);
  // still Guest on this device (it used to become Edison, the admin)
  await page.goto('/settings');
  await expect(page.getByTestId('switch-profile')).toContainText('Guest');
});

test('Sports: a game that hasn’t started opens its game page (when it airs), never the player', async ({ page }) => {
  // (the old Sportarr fixture tiles are gone in the Sports redesign: every game card leads to its game page)
  await fresh(page);
  await page.getByTestId('profile-guest').click();
  await expect(page.getByTestId('home')).toBeVisible();
  await page.goto('/sports');
  const upcoming = page.locator('.b3-card.k-pre, .b3-trow').first();
  await expect(upcoming).toBeVisible({ timeout: 15_000 });
  await upcoming.click();
  await expect(page).toHaveURL(/\/sports\/game\//);
  await expect(page).not.toHaveURL(/\/play\//);
});

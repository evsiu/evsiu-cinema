// Audit fixes (2026-10-17) in the browser, mock mode: "Reconnecting to Lumen…" instead of the demo when /api/config
// fails, the PIN pad (4–8 digits, OK), Manage profiles as a scoped admin elevation (the viewer stays), Sports cards
// that aren't on the NAS say so instead of opening a broken player.
import { expect, test, type Page } from '@playwright/test';

async function fresh(page: Page) {
  await page.goto('/profiles?mockSpeed=6');
  await page.evaluate(() => localStorage.clear());
  await page.goto('/profiles?mockSpeed=6');
}

test('a failing /api/config shows "Reconnecting to Lumen…" and continues on its own (never silently the demo)', async ({ page }) => {
  let n = 0;
  await page.route('**/api/config', async (route) => {
    if (n++ < 2) return route.fulfill({ status: 503, contentType: 'application/json', body: JSON.stringify({ error: 'starting' }) });
    return route.continue();
  });
  await page.goto('/profiles');
  await expect(page.getByTestId('boot-reconnecting')).toBeVisible();
  await expect(page.getByTestId('boot-reconnecting')).toContainText('Reconnecting to Lumen');
  // the BFF answers (MODE=mock here): the app starts by itself
  await expect(page.getByTestId('profile-edison')).toBeVisible({ timeout: 15_000 });
  expect(n).toBeGreaterThanOrEqual(3);
});

test('PIN pad: OK stays off below 4 digits; a PIN of known length submits by itself', async ({ page }) => {
  await fresh(page);
  await page.getByTestId('profile-edison').click();
  await expect(page.getByTestId('pin-ok')).toBeVisible();
  for (const k of '123') await page.getByTestId(`pin-${k}`).click();
  await expect(page.getByTestId('pin-ok')).toBeDisabled();
  await expect(page.getByTestId('pin-dots').locator('span')).toHaveCount(4);
  await page.getByTestId('pin-4').click();
  await expect(page.getByTestId('home')).toBeVisible();
});

test('Manage profiles from Who’s watching is a scoped admin elevation: the signed-in viewer stays who they were', async ({ page }) => {
  await fresh(page);
  await page.getByTestId('profile-guest').click();
  await expect(page.getByTestId('home')).toBeVisible();
  await page.goto('/profiles');
  await page.getByTestId('profiles-manage').click();
  for (const k of '1234') await page.getByTestId(`pin-${k}`).click();
  await expect(page.getByTestId('manage-profiles')).toBeVisible();
  await expect(page.getByTestId('manage-edison')).toBeVisible();
  await page.getByTestId('manage-done').click();
  await expect(page).toHaveURL(/\/profiles$/);
  // still Guest on this device (it used to become Edison, the admin)
  await page.goto('/settings');
  await expect(page.getByTestId('switch-profile')).toContainText('Guest');
  // and the admin scope ended with the manage screens: admin calls need the PIN again
  await page.goto('/profiles');
  await page.getByTestId('profiles-manage').click();
  await expect(page.getByTestId('pin-dots')).toBeVisible();
});

test('Sports: a fixture that isn’t on the NAS says when it airs instead of opening the player', async ({ page }) => {
  await fresh(page);
  await page.getByTestId('profile-guest').click();
  await expect(page.getByTestId('home')).toBeVisible();
  await page.goto('/sports');
  await page.getByTestId('event-e-open').click();
  await expect(page.locator('.toast').filter({ hasText: /Women’s Final starts .*Sportarr records it after it airs/ })).toBeVisible();
  await expect(page).toHaveURL(/\/sports$/);
  // a replay on the NAS still plays
  await page.getByTestId('event-e-cup').click();
  await expect(page).toHaveURL(/\/play\/e-cup\?event=1/);
});

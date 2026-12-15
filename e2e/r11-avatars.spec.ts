// Round 11 (mock project): every profile changes its own picture from Settings → Profile → Change picture. Category
// tabs and search filter the TMDB-poster avatars (grouped by series); the pick shows at once in the sidebar and the top bar, and on Who's
// watching after a reload. The art itself loads (a TMDB poster via /api/avatar-art; the demo shows initials), and the TMDB credit is in Settings.
import { expect, test, type Page } from '@playwright/test';

async function signIn(page: Page, who = 'edison') {
  await page.goto('/profiles?mockSpeed=6&layout=web');
  await page.evaluate(() => localStorage.clear());
  await page.goto('/profiles?mockSpeed=6&layout=web');
  await page.getByTestId(`profile-${who}`).click();
  if (await page.getByTestId('pin-1').waitFor({ timeout: 1500 }).then(() => true, () => false)) for (const k of '1234') await page.getByTestId(`pin-${k}`).click();
  await expect(page.getByTestId('home')).toBeVisible();
}

test('Settings → Change picture: pick a style row, search, pick a face, see it everywhere — also after a reload', async ({ page }) => {
  await signIn(page);
  await page.goto('/settings/about');
  await expect(page.getByTestId('licenses')).toContainText('TMDB');
  await page.getByTestId('settings-nav-profile').click();
  await page.getByTestId('change-picture').click();
  await expect(page.getByTestId('change-picture-page')).toBeVisible();
  const grid = page.getByTestId('avatar-picker');
  const tiles = grid.locator('.avatar-choice');
  await expect(page.getByTestId('cp-save')).toBeDisabled();
  // a style row: 24 faces in it
  await page.getByTestId('avatar-tab-adventurer').click();
  await expect(page.getByTestId('avatar-tab-adventurer')).toHaveClass(/\bon\b/);
  await expect(page.getByTestId('avatar-d-adventurer-biscuit')).toBeVisible();
  expect(await tiles.count()).toBe(24);
  // a search looks through every style
  await page.getByTestId('avatar-search').fill('nothing-like-this');
  await expect(page.getByTestId('avatar-empty')).toBeVisible();
  await page.getByTestId('avatar-search').fill('biscuit');
  expect(await tiles.count()).toBeGreaterThan(10);
  await page.getByTestId('avatar-search').fill('');
  await page.getByTestId('avatar-tab-adventurer').click();
  await page.getByTestId('avatar-d-adventurer-biscuit').click();
  await expect(page.getByTestId('avatar-d-adventurer-biscuit')).toHaveClass(/selected/);
  await page.getByTestId('cp-save').click();
  await expect(page.getByTestId('change-picture-page')).toHaveCount(0);
  const ID = 'd-adventurer-biscuit';
  // at once: the top-bar corner and the sidebar
  await expect(page.locator(`[data-testid="avatar"] [data-avatar="${ID}"]`).first()).toBeVisible();
  // after a reload, and on Who's watching
  await page.reload();
  await expect(page.locator(`[data-testid="avatar"] [data-avatar="${ID}"]`).first()).toBeVisible();
  await page.goto('/profiles');
  await expect(page.locator(`[data-testid="profile-edison"] [data-avatar="${ID}"]`)).toBeVisible();
  await page.reload();
  await expect(page.locator(`[data-testid="profile-edison"] [data-avatar="${ID}"]`)).toBeVisible();
  // the pick is offered again under "Recently used"
  await page.getByTestId('profile-edison').click();
  if (await page.getByTestId('pin-1').waitFor({ timeout: 1500 }).then(() => true, () => false)) for (const k of '1234') await page.getByTestId(`pin-${k}`).click();
  await page.goto('/settings/picture');
  await page.getByTestId('avatar-tab-recent').click();
  await expect(page.getByTestId(`avatar-${ID}`)).toBeVisible();
});

test('a non-admin profile changes its own picture (no admin, no PIN prompt)', async ({ page }) => {
  await signIn(page, 'kids');
  await page.goto('/settings');
  await expect(page.getByTestId('settings-manage-profiles')).toHaveCount(0);
  await page.getByTestId('change-picture').click();
  await page.getByTestId('avatar-tab-adventurer').click();
  await page.getByTestId('avatar-d-adventurer-pepper').click();
  await page.getByTestId('cp-save').click();
  await expect(page.getByTestId('change-picture-page')).toHaveCount(0);
  await expect(page.locator('[data-testid="avatar"] [data-avatar="d-adventurer-pepper"]').first()).toBeVisible();
  await page.goto('/profiles');
  await expect(page.locator('[data-testid="profile-kids"] [data-avatar="d-adventurer-pepper"]')).toBeVisible();
});

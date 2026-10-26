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

test('Settings → Change picture: filter by category and search, pick, see it everywhere — also after a reload', async ({ page }) => {
  await signIn(page);
  await page.goto('/settings');
  await expect(page.getByTestId('licenses')).toContainText('TMDB');
  await page.getByTestId('change-picture').click();
  await expect(page.getByTestId('change-picture-page')).toBeVisible();
  const grid = page.getByTestId('avatar-picker');
  const tiles = grid.locator('.avatar-choice');
  // All: the whole set, the current one marked
  expect(await tiles.count()).toBeGreaterThanOrEqual(300);
  await expect(grid.locator('.avatar-choice.selected')).toHaveCount(1);
  await expect(page.getByTestId('cp-save')).toBeDisabled();
  // a category
  await page.getByTestId('avatar-tab-pixar').click();
  await expect(page.getByTestId('avatar-tab-pixar')).toHaveClass(/\bon\b/);
  await expect(page.getByTestId('avatar-wall-e')).toBeVisible();
  await expect(page.getByTestId('avatar-the-mandalorian')).toHaveCount(0);
  const space = await tiles.count();
  expect(space).toBeGreaterThanOrEqual(15);
  expect(space).toBeLessThan(40);
  // search within the category, then across everything
  await page.getByTestId('avatar-search').fill('monsters');
  await expect(page.getByTestId('avatar-monsters-inc')).toBeVisible();
  await expect(page.getByTestId('avatar-wall-e')).toHaveCount(0);
  await page.getByTestId('avatar-search').fill('');
  await page.getByTestId('avatar-tab-all').click();
  await page.getByTestId('avatar-search').fill('coc');
  await expect(tiles).toHaveCount(1);
  await page.getByTestId('avatar-search').fill('nothing-like-this');
  await expect(page.getByTestId('avatar-empty')).toBeVisible();
  await page.getByTestId('avatar-search').fill('coco');
  await page.getByTestId('avatar-coco').click();
  await expect(page.getByTestId('avatar-coco')).toHaveClass(/selected/);
  await page.getByTestId('cp-save').click();
  await expect(page.getByTestId('change-picture-page')).toHaveCount(0);
  // at once: the top-bar corner and the sidebar
  await expect(page.locator('[data-testid="avatar"] [data-avatar="coco"]').first()).toBeVisible();
  await expect(page.locator('[data-testid="sb-profile"] [data-avatar="coco"]')).toHaveCount(1);
  // after a reload, and on Who's watching
  await page.reload();
  await expect(page.locator('[data-testid="avatar"] [data-avatar="coco"]').first()).toBeVisible();
  await page.goto('/profiles');
  await expect(page.locator('[data-testid="profile-edison"] [data-avatar="coco"]')).toBeVisible();
  await page.reload();
  await expect(page.locator('[data-testid="profile-edison"] [data-avatar="coco"]')).toBeVisible();
  // the pick is offered again under "Recently used"
  await page.getByTestId('profile-edison').click();
  if (await page.getByTestId('pin-1').waitFor({ timeout: 1500 }).then(() => true, () => false)) for (const k of '1234') await page.getByTestId(`pin-${k}`).click();
  await page.goto('/settings/picture');
  await page.getByTestId('avatar-tab-recent').click();
  await expect(page.getByTestId('avatar-coco')).toBeVisible();
});

test('a non-admin profile changes its own picture (no admin, no PIN prompt)', async ({ page }) => {
  await signIn(page, 'kids');
  await page.goto('/settings');
  await expect(page.getByTestId('settings-manage-profiles')).toHaveCount(0);
  await page.getByTestId('change-picture').click();
  await page.getByTestId('avatar-tab-pixar').click();
  await page.getByTestId('avatar-up').click();
  await page.getByTestId('cp-save').click();
  await expect(page.getByTestId('change-picture-page')).toHaveCount(0);
  await expect(page.locator('[data-testid="avatar"] [data-avatar="up"]').first()).toBeVisible();
  await page.goto('/profiles');
  await expect(page.locator('[data-testid="profile-kids"] [data-avatar="up"]')).toBeVisible();
});

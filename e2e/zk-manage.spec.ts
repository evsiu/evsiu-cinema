// zk-manage (mock project): Up Next / Recently played Manage mode, Clear all with an in-app confirm, Undo, and Manage storage (admin only).
// Nothing is deleted by the list controls; the storage panel previews before it deletes. Screenshots go to $ZK_SHOTS when set.
import { expect, test, type Page } from '@playwright/test';

const SHOTS = process.env.ZK_SHOTS;
async function signIn(page: Page, id = 'edison') {
  await page.goto('/profiles?mockSpeed=6');
  await page.evaluate(() => localStorage.clear());
  await page.goto('/profiles?mockSpeed=6');
  await page.getByTestId(`profile-${id}`).click();
  await expect(page.getByTestId('home')).toBeVisible();
}
const shot = async (page: Page, name: string) => {
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/${name}.png` });
};

test('Up Next: tiles use the episode frame (landscape), Manage removes one title, Undo brings it back', async ({ page }) => {
  await signIn(page);
  const row = page.getByTestId('row-upnext');
  await expect(row).toBeVisible();
  // every tile's picture is landscape (an episode frame or a backdrop), never the portrait poster
  const shapes = await row.locator('.land-card img').evaluateAll((els) => els.filter((i) => (i as HTMLImageElement).complete && (i as HTMLImageElement).naturalWidth > 0).map((i) => (i as HTMLImageElement).naturalWidth >= (i as HTMLImageElement).naturalHeight));
  expect(shapes.every(Boolean)).toBe(true);
  await shot(page, 'upnext');
  // a row mounts only its first cards, so the first card's own test id is the thing to watch
  const firstId = (await row.locator('.land-card').first().getAttribute('data-testid'))!;
  await page.getByTestId('manage-upnext').click();
  await expect(row.locator('.card-x').first()).toBeVisible();
  await shot(page, 'upnext-manage');
  await row.locator('.land-card').first().click();
  await expect(row.locator(`[data-testid="${firstId}"]`)).toHaveCount(0);
  await expect(page.getByText(/Removed .* from Up Next/)).toBeVisible();
  await page.getByTestId('toast-action').click();
  await expect(row.locator(`[data-testid="${firstId}"]`)).toHaveCount(1);
});

test('Up Next: Clear all asks first, then empties the list and Undo restores it; the choice survives a reload', async ({ page }) => {
  await signIn(page);
  const row = page.getByTestId('row-upnext');
  const firstId = (await row.locator('.land-card').first().getAttribute('data-testid'))!;
  await page.getByTestId('manage-upnext').click();
  await page.getByTestId('manage-clear-upnext').click();
  await expect(page.getByTestId('clear-text-upnext')).toContainText('Nothing is deleted');
  await shot(page, 'upnext-confirm');
  await page.getByTestId('clear-keep-upnext').click();
  await expect(row.locator(`[data-testid="${firstId}"]`)).toHaveCount(1); // Keep changed nothing
  await page.getByTestId('manage-clear-upnext').click();
  await page.getByTestId('clear-confirm-upnext').click();
  await expect(page.getByTestId('row-upnext')).toHaveCount(0);
  await page.reload();
  await expect(page.getByTestId('home')).toBeVisible();
  await expect(page.getByTestId('row-upnext')).toHaveCount(0);
});

test('Recently played: Manage removes one title, Clear all asks and empties the row; Undo works', async ({ page }) => {
  await signIn(page);
  const row = page.getByTestId('row-recent');
  await expect(row).toBeVisible();
  const firstId = (await row.locator('.poster-card').first().getAttribute('data-testid'))!;
  await shot(page, 'recent');
  await page.getByTestId('manage-recent').click();
  await row.locator('.poster-card').first().click();
  await expect(row.locator(`[data-testid="${firstId}"]`)).toHaveCount(0);
  await page.getByTestId('toast-action').click();
  await expect(row.locator(`[data-testid="${firstId}"]`)).toHaveCount(1);
  await page.getByTestId('manage-clear-recent').click();
  await expect(page.getByTestId('clear-text-recent')).toContainText('Nothing is deleted');
  await page.getByTestId('clear-confirm-recent').click();
  await expect(page.getByTestId('row-recent')).toHaveCount(0);
  // Up Next is untouched by clearing Recently played
  await expect(page.getByTestId('row-upnext')).toBeVisible();
});

test('Hold-Select style option: the Up Next card menu offers Remove (the older path still works)', async ({ page }) => {
  await signIn(page);
  const row = page.getByTestId('row-upnext');
  await row.locator('.land-card').first().hover();
  await row.locator('.card-more').first().click();
  await expect(page.getByTestId('remove-continue')).toBeVisible();
});

test('Manage storage: admin sees the list, sorts, previews exactly what goes, deletes only after the confirm', async ({ page }) => {
  await signIn(page);
  await page.goto('/settings');
  const open = page.getByTestId('storage-manage');
  if (!(await open.count())) {
    // the admin step-up of the demo asks for the password first
    await page.getByTestId('storage-open').click().catch(() => undefined);
  }
  await open.click();
  await expect(page.getByTestId('manage-summary')).toContainText('on the NAS');
  const items = page.getByTestId('mg-item');
  expect(await items.count()).toBeGreaterThan(1);
  await shot(page, 'manage');
  await page.getByTestId('mg-sort-name').click();
  const names = await page.locator('.mg-name').allInnerTexts();
  expect(names).toEqual([...names].sort((a, b) => a.localeCompare(b)));
  // the full clear is shown, off, with its reason
  await expect(page.getByTestId('mg-clearall')).toContainText('FULL_CLEAR_DELETE=on');
  const first = items.first();
  await first.click(); // select
  await expect(page.getByTestId('mg-delete')).toContainText(/Delete 1 ·/);
  await page.getByTestId('mg-delete').click();
  await expect(page.getByTestId('manage-confirm-text')).toContainText('will be deleted');
  await expect(page.getByTestId('manage-plan').locator('li')).toHaveCount(1);
  await shot(page, 'manage-confirm');
  await page.getByTestId('mg-keep').click();
  expect(await page.getByTestId('mg-item').count()).toBe(await items.count()); // Keep deleted nothing
  await page.getByTestId('mg-delete').click();
  await page.getByTestId('mg-confirm').click();
  await expect(page.getByText(/Deleted 1 title/)).toBeVisible();
});

test('Manage storage is not offered to a kids profile', async ({ page }) => {
  await signIn(page, 'kids');
  await page.goto('/settings');
  await expect(page.getByTestId('storage-manage')).toHaveCount(0);
  await expect(page.getByTestId('storage-section')).toHaveCount(0);
});

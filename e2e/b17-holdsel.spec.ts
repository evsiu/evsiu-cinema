// Batch 17: Hold-Select on sports tiles, Live channel tiles and the guide cell, profile tiles; the hold speed saved with the profile;
// the liquid indicator on the Live and Sports tabs (capable devices only).
import { expect, test, type Page } from '@playwright/test';

async function signIn(page: Page, q = '&layout=tv') {
  await page.goto(`/profiles?mockSpeed=6${q}`);
  await page.evaluate(() => localStorage.clear());
  await page.goto(`/profiles?mockSpeed=6${q}`);
  await page.getByTestId('profile-edison').click();
  await expect(page.getByTestId('home')).toBeVisible();
}

type Nav = { setFocus: (k: string) => void; getCurrentFocusKey: () => string | null };
const key = (page: Page) => page.evaluate(() => (window as unknown as { __evsiuNav: Nav }).__evsiuNav.getCurrentFocusKey());
const focus = (page: Page, k: string) => page.evaluate((x) => (window as unknown as { __evsiuNav: Nav }).__evsiuNav.setFocus(x), k);
const layer = (page: Page) => page.getByTestId('subtile-layer');

async function focusTile(page: Page, k: string) {
  await expect(page.locator(`[data-fk="${k}"]`)).toBeAttached({ timeout: 15_000 });
  await expect.poll(async () => { await focus(page, k); return key(page); }, { timeout: 15_000 }).toBe(k);
  await expect(page.locator(`[data-fk="${k}"]`)).toHaveAttribute('data-focused', 'true');
  await page.waitForTimeout(450);
}

async function holdOk(page: Page, ms: number) {
  await page.keyboard.down('Enter');
  const t0 = Date.now();
  while (Date.now() - t0 < ms) {
    await page.waitForTimeout(40);
    await page.keyboard.down('Enter');
  }
  await page.keyboard.up('Enter');
}

test.describe('Hold-Select on the new tiles (TV layout, D-pad)', () => {
  test('a Live channel tile: Watch / Favorite; the favourite flips and the layer closes', async ({ page }) => {
    await signIn(page);
    await page.goto('/live/channels?mockSpeed=6&layout=tv');
    await focusTile(page, 'CHT-0');
    await holdOk(page, 650);
    await expect(layer(page)).toBeVisible();
    await expect(page.getByTestId('subtile-watch')).toBeVisible();
    await expect(page.getByTestId('subtile-fav')).toBeVisible();
    const before = await page.locator('[data-fk="CHT-0"] .ch-star').getAttribute('aria-pressed');
    await page.waitForTimeout(250);
    await page.getByTestId('subtile-fav').evaluate((e) => (e as HTMLElement).click());
    await expect(layer(page)).toHaveCount(0);
    await expect.poll(() => page.locator('[data-fk="CHT-0"] .ch-star').getAttribute('aria-pressed')).not.toBe(before);
    // a plain press still plays the channel
    await focusTile(page, 'CHT-0');
    await page.keyboard.down('Enter');
    await page.waitForTimeout(100);
    await page.keyboard.up('Enter');
    await expect(page).toHaveURL(/\/play\//);
  });

  test('the guide: hold OK on a programme cell opens the layer for that cell (Details opens its sheet); a short press still plays what is on now', async ({ page }) => {
    await signIn(page);
    await page.goto('/live?mockSpeed=6&layout=tv');
    await expect(page.locator('.gp').first()).toBeVisible({ timeout: 15_000 });
    await focusTile(page, 'GUIDE');
    await holdOk(page, 650);
    await expect(layer(page)).toBeVisible();
    await expect(page.getByTestId('subtile-details')).toBeVisible();
    // anchored on the focused cell, not the whole grid: with room beside it the lit hole is one cell tall (a wide cell gets the bottom sheet instead, which has no hole)
    if (await page.getByTestId('subtile-spot').count()) {
      const hole = (await page.getByTestId('subtile-spot').getAttribute('data-hole'))!.split(',').map(Number);
      const grid = await page.getByTestId('guide-grid').boundingBox();
      expect(hole[3]!, 'the lit area is one cell tall, not the grid').toBeLessThan(grid!.height / 2);
    } else {
      await expect(layer(page)).toHaveAttribute('data-variant', 'sheet');
    }
    await page.waitForTimeout(250);
    await page.getByTestId('subtile-details').evaluate((e) => (e as HTMLElement).click());
    await expect(page.getByTestId('sheet-when')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('sheet-when')).toHaveCount(0);
    await focusTile(page, 'GUIDE');
    // a short press is the guide's own: the focused programme is on now, so it plays
    await page.keyboard.down('Enter');
    await page.waitForTimeout(100);
    await page.keyboard.up('Enter');
    await expect(page).toHaveURL(/\/play\//);
  });

  test('a sports game card: Open game and Follow; following puts the team in My teams', async ({ page }) => {
    await signIn(page);
    await page.goto('/sports?mockSpeed=6&mockQuiet=0&layout=tv');
    const tile = page.locator('[data-testid^="band-"][data-hold]').first();
    await expect(tile).toBeVisible({ timeout: 15_000 });
    const fk = (await tile.getAttribute('data-fk'))!;
    await focusTile(page, fk);
    await holdOk(page, 650);
    await expect(layer(page)).toBeVisible();
    await expect(page.getByTestId('subtile-open')).toBeVisible();
    const follow = page.locator('[data-testid^="subtile-follow-"]').first();
    await expect(follow).toBeVisible();
    await expect(follow).toContainText('Follow');
    await page.waitForTimeout(250);
    await follow.evaluate((e) => (e as HTMLElement).click());
    await expect(layer(page)).toHaveCount(0);
    await expect(page.locator('[data-testid^="mine-"]').first()).toBeVisible({ timeout: 10_000 });
  });
});

test.describe('profile tiles', () => {
  test('hold OK on a profile tile: Switch to X; running it signs in', async ({ page }) => {
    await page.goto('/profiles?mockSpeed=6&layout=tv');
    await page.evaluate(() => localStorage.clear());
    await page.goto('/profiles?mockSpeed=6&layout=tv');
    const tile = page.getByTestId('profile-edison');
    await expect(tile).toBeVisible();
    const fk = (await tile.getAttribute('data-fk'))!;
    await focusTile(page, fk);
    await holdOk(page, 650);
    await expect(layer(page)).toBeVisible();
    await expect(page.getByTestId('subtile-switch')).toContainText('Switch to');
    await page.waitForTimeout(250);
    await page.getByTestId('subtile-switch').evaluate((e) => (e as HTMLElement).click());
    await expect(page.getByTestId('home')).toBeVisible();
  });
});

test.describe('hold speed is a profile setting', () => {
  test('the Settings row cycles Quick / Normal / Slow, saves it in the profile settings and the detector follows it', async ({ page }) => {
    await signIn(page, '&layout=web');
    await page.goto('/settings?mockSpeed=6&layout=web');
    const row = page.getByTestId('setting-hold');
    await expect(row).toBeVisible();
    await expect(row.locator('[data-hold-ms]')).toHaveAttribute('data-hold-ms', '450');
    await row.click();
    await expect(row.locator('[data-hold-ms]')).toHaveAttribute('data-hold-ms', '600');
    await row.click();
    await expect(row.locator('[data-hold-ms]')).toHaveAttribute('data-hold-ms', '350');
    // it lives in the profile's settings object, not only in the device's own key
    await expect.poll(() => page.evaluate(() => Object.values(localStorage).some((v) => v.includes('"holdMs":350')))).toBe(true);
  });
});

test.describe('liquid indicator on the Live and Sports tabs', () => {
  test('desktop ?fx=full: both tab bars draw it; ?fx=lite and the TV layout draw none', async ({ page }) => {
    await signIn(page, '&layout=web&fx=full&glass=full');
    await page.goto('/live?mockSpeed=6&layout=web&fx=full&glass=full');
    await expect(page.locator('[data-testid="live-tab-guide"]')).toBeVisible();
    await expect(page.locator('.sg-seg .seg-goo')).toBeAttached({ timeout: 10_000 });
    await expect(page.locator('.sg-seg.has-seg-goo')).toHaveCount(1);
    await page.goto('/sports?mockSpeed=6&layout=web&fx=full&glass=full');
    await expect(page.getByTestId('sports-view-home')).toBeVisible();
    await expect(page.locator('.sp-views .seg-goo')).toBeAttached({ timeout: 10_000 });
    // switching tab moves the blob under the new selection
    await page.getByTestId('sports-view-scores').click();
    await expect.poll(async () => {
      const tab = await page.locator('.sp-views .seg.on').boundingBox();
      const blob = await page.locator('.sp-views .seg-goo-blob').boundingBox();
      return tab && blob ? Math.abs(tab.x - blob.x) < 6 : false;
    }, { timeout: 5000 }).toBe(true);
    await page.goto('/live?mockSpeed=6&layout=web&fx=lite');
    await expect(page.getByTestId('live-tab-guide')).toBeVisible();
    await page.waitForTimeout(1200);
    expect(await page.locator('.seg-goo, .seg-goo-blob').count()).toBe(0);
    await page.goto('/live?mockSpeed=6&layout=tv&fx=full');
    await expect(page.getByTestId('live-tab-guide')).toBeVisible();
    await page.waitForTimeout(1200);
    expect(await page.locator('.seg-goo, .seg-goo-blob').count()).toBe(0);
  });
});

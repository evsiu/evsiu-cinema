// Settings › Setup (demo data): long jobs show a bar (Update now), the indexer row reads what Prowlarr has and Add puts
// one more in, and a test shows a working bar while it runs. Phone, desktop and TV layouts.
import { expect, test } from '@playwright/test';
import { loadFresh } from './support/reload';

async function openSetup(page: import('@playwright/test').Page, q: string) {
  await loadFresh(page, `/profiles?${q}`);
  await page.evaluate(() => localStorage.clear());
  await loadFresh(page, `/profiles?${q}`);
  await page.getByTestId('profile-edison').click();
  await page.waitForSelector('[data-testid="home"]', { timeout: 20000 });
  await page.goto(`/settings/setup?${q}`);
  await expect(page.getByTestId('setup-open-indexer')).toBeVisible();
}

for (const layout of ['', '&layout=tv']) {
  test(`Update now: a bar with its step, gone when the check is done${layout ? ' (TV)' : ''}`, async ({ page }) => {
    await openSetup(page, `mockSpeed=6&fx=off${layout}`);
    await page.getByTestId('setup-update-now').click();
    const bar = page.getByTestId('setup-update-bar');
    await expect(bar).toBeVisible();
    await expect(bar).toHaveAttribute('role', 'progressbar');
    // a check with nothing newer yet: the row says so once, no step count
    await expect(page.getByTestId('setup-update-now')).toContainText('Checking for updates');
    await expect(page.getByTestId('setup-update-line')).not.toContainText('1 of 6');
    // no border on the bar, a thin track
    const look = await bar.evaluate((el) => ({ border: getComputedStyle(el).borderTopWidth, h: el.getBoundingClientRect().height }));
    expect(look.border).toBe('0px');
    expect(look.h).toBeLessThanOrEqual(4);
    await expect(bar).toHaveCount(0, { timeout: 15000 });
    await expect(page.getByTestId('setup-update-line')).toHaveText(/Last checked/);
  });
}

test('the indexer row says what Prowlarr has, and Add puts another one in', async ({ page }) => {
  await openSetup(page, 'mockSpeed=6&fx=off');
  const row = page.getByTestId('setup-open-indexer');
  await expect(row).toContainText('NZBgeek in Prowlarr');
  await expect(row.locator('.setup-dot')).toHaveClass(/\bok\b/);
  await row.click();
  await expect(page.getByTestId('setup-indexers')).toHaveText(/NZBgeek/);
  await page.getByTestId('setup-input-USENET_INDEXER_NAME').fill('NZBFinder');
  await page.getByTestId('setup-input-USENET_INDEXER_API_KEY').fill('k'.repeat(32));
  await expect(page.getByTestId('setup-save-indexer')).toHaveText('Add another');
  await page.getByTestId('setup-save-indexer').click();
  await expect(page.getByTestId('setup-indexers')).toContainText('NZBFinder');
  await expect(row).toContainText('NZBgeek, NZBFinder in Prowlarr');
});

test('the provider row says what AltMount has, and Add another provider puts a backup in', async ({ page }) => {
  await openSetup(page, 'mockSpeed=6&fx=off');
  const row = page.getByTestId('setup-open-usenet');
  await expect(row).toContainText('news.newshosting.com in AltMount');
  await expect(row.locator('.setup-dot')).toHaveClass(/\bok\b/);
  await row.click();
  await expect(page.getByTestId('setup-providers')).toHaveText(/news\.newshosting\.com/);
  await page.getByTestId('setup-provider-add-open').click();
  await page.getByTestId('setup-provider-host').fill('news.eweka.nl');
  await page.getByTestId('setup-provider-user').fill('me');
  await page.getByTestId('setup-provider-pass').fill('secret-pass');
  await expect(page.getByTestId('setup-provider-backup')).toHaveAttribute('aria-pressed', 'true');
  await page.getByTestId('setup-provider-add').click();
  await expect(page.getByTestId('setup-providers')).toContainText('news.eweka.nl (backup)');
  await expect(page.getByTestId('setup-provider-add')).toHaveCount(0);
  await expect(row).toContainText('news.newshosting.com, news.eweka.nl (backup) in AltMount');
});

for (const layout of ['', '&layout=tv']) {
  test(`a service that needs attention has a red light, everything that works a green one${layout ? ' (TV)' : ''}`, async ({ page }) => {
    await openSetup(page, `mockSpeed=6&fx=off&mockProwlarr=paused${layout}`);
    const row = page.getByTestId('setup-open-prowlarr');
    await expect(row.locator('.setup-dot')).toHaveClass(/\bbad\b/);
    // and says why without being pointed at
    await expect(row.locator('small')).toBeVisible();
    await expect(row.locator('small')).toContainText('NZBgeek paused by Prowlarr');
    await expect(page.getByTestId('setup-open-indexer').locator('.setup-dot')).toHaveClass(/\bbad\b/);
    await expect(page.getByTestId('setup-open-jellyfin').locator('.setup-dot')).toHaveClass(/\bok\b/);
    // set up nowhere: an empty ring, not a light
    await expect(page.getByTestId('setup-open-alerts').locator('.setup-dot')).toHaveClass(/\boff\b/);
    await page.screenshot({ path: test.info().outputPath('setup-lights.png') });
    // the line on Settings > Server says the same
    await page.goto(`/settings/server?mockSpeed=6&fx=off&mockProwlarr=paused${layout}`);
    await expect(page.getByTestId('setup-attention')).toContainText('Needs attention: Prowlarr');
  });
}

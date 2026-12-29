// Settings › Software update (demo data, ?mockUpdate=): from Settings' first screen to a clear end. A press answers at once, every step
// shows, the page lives through the server's restart, and it always says how it ended, also when the updater itself says nothing.
import { expect, test, type Page } from '@playwright/test';

async function openAt(page: Page, path: string, q: string) {
  await page.goto(`/profiles?${q}`);
  await page.evaluate(() => (localStorage.clear(), sessionStorage.clear()));
  await page.goto(`/profiles?${q}`);
  await page.getByTestId('profile-edison').click();
  await page.waitForSelector('[data-testid="home"]', { timeout: 20000 });
  await page.goto(`${path}?${q}`);
}
const focused = (page: Page) => page.evaluate(() => document.querySelector('.is-focused')?.getAttribute('data-testid'));

for (const layout of ['', '&layout=tv']) {
  const on = layout ? ' (TV)' : '';
  const q = `mockSpeed=6&fx=off${layout}`;

  test(`a new version is said in words on Settings, and one press opens it${on}`, async ({ page }) => {
    await openAt(page, '/settings', `${q}&mockUpdate=ok`);
    const row = page.getByTestId('software-update-top');
    await expect(row).toContainText('Version 1.5.0 is available');
    await expect(page.getByTestId('settings-word-server')).toHaveText('Update');
    if (layout) {
      await page.keyboard.press('ArrowUp');
      await expect.poll(() => focused(page)).toBe('software-update-top');
      await page.keyboard.press('Enter');
    } else await row.click();
    await expect(page.getByTestId('update-heading')).toHaveText('Version 1.5.0 is available');
  });

  test(`Update now: steps, the restart, then the new version${on}`, async ({ page }) => {
    await openAt(page, '/settings/update', `${q}&mockUpdate=ok`);
    const start = page.getByTestId('update-start');
    await expect(start).toHaveText('Update now');
    if (layout) {
      await expect.poll(() => focused(page)).toBe('update-start');
      await page.keyboard.press('Enter');
    } else await start.click();
    // the press answers before the server has done anything
    await expect(page.getByTestId('update-heading')).toHaveText('Updating to version 1.5.0', { timeout: 1000 });
    await expect(page.getByTestId('update-bar')).toHaveAttribute('role', 'progressbar');
    const step = page.getByTestId('update-steps').locator('[aria-current="step"]');
    await expect(step).toContainText(/Prepare \d+%/);
    await expect(page.getByTestId('update-aside')).toContainText('Elapsed time');
    // the remote still has something to press while it runs
    if (layout) {
      expect(await focused(page)).toBe('update-details');
      await page.keyboard.press('Enter');
    } else await page.getByTestId('update-details').click();
    await expect(page.getByTestId('update-log')).toContainText('installing v1.5.0');
    await expect(step).toContainText(/Start up|Connect the services/, { timeout: 15000 });
    await expect(page.getByTestId('update-heading')).toHaveText('Updated to version 1.5.0', { timeout: 15000 });
    await expect(page.getByTestId('update-version')).toHaveText('Installed version: 1.5.0');
    await expect(page.getByTestId('update-bar')).toHaveCount(0);
    if (layout) await expect.poll(() => focused(page)).toBe('update-done');
    await page.getByTestId('update-done').click();
    await expect(page.getByTestId('settings-page')).toBeVisible();
    await expect(page.getByTestId('software-update-top')).toHaveCount(0);
  });

  test(`a version that does not start: says so, and offers to try again${on}`, async ({ page }) => {
    await openAt(page, '/settings/update', `${q}&mockUpdate=fail`);
    await page.getByTestId('update-start').click();
    await expect(page.getByTestId('update-heading')).toHaveText('Version 1.5.0 did not start correctly', { timeout: 25000 });
    await expect(page.getByTestId('update-why')).toHaveText('The server has been returned to version 1.4.2.');
    await expect(page.getByTestId('update-again')).toBeVisible();
    if (layout) await expect.poll(() => focused(page)).toBe('update-again');
    await page.getByTestId('update-details').click();
    await expect(page.getByTestId('update-log')).toContainText('rolling back');
  });
}

test('an updater that stops without a word still ends in an answer', async ({ page }) => {
  await openAt(page, '/settings/update', 'mockSpeed=6&fx=off&mockUpdate=silent');
  await page.getByTestId('update-start').click();
  await expect(page.getByTestId('update-heading')).toHaveText('Version 1.5.0 was not installed', { timeout: 25000 });
});

test('Check for updates with nothing newer says that', async ({ page }) => {
  await openAt(page, '/settings/update', 'mockSpeed=6&fx=off');
  await expect(page.getByTestId('update-heading')).toHaveText('evsiu Media is up to date');
  await page.getByTestId('update-start').click();
  await expect(page.getByTestId('update-heading')).toHaveText('Checking for updates');
  await expect(page.getByTestId('update-heading')).toHaveText('No new version found', { timeout: 15000 });
});

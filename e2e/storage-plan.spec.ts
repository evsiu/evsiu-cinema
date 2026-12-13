// Settings › Setup › Storage and speed (demo data): the times follow every change at once, the D-pad changes a value
// with Left/Right, touch/mouse with − and +, and Save says it switches over when nothing is playing.
import { expect, test } from '@playwright/test';

async function openStorage(page: import('@playwright/test').Page, q: string) {
  await page.goto(`/profiles?${q}`);
  await page.evaluate(() => localStorage.clear());
  await page.goto(`/profiles?${q}`);
  await page.getByTestId('profile-edison').click();
  await page.waitForSelector('[data-testid="home"]', { timeout: 20000 });
  await page.goto(`/settings/setup?${q}`);
  await page.getByTestId('setup-open-storage').click();
  await expect(page.getByTestId('storage-times')).toBeVisible();
}

test('fewer parallel parts: cold starts get slower on screen at once; Recommended puts it back; Save', async ({ page }) => {
  await openStorage(page, 'mockSpeed=6&fx=off');
  const times = page.getByTestId('storage-times');
  const before = (await times.textContent()) ?? '';
  for (let i = 0; i < 6; i++) await page.getByTestId('storage-parts-less').click();
  await expect(page.getByTestId('storage-parts-value')).toHaveText('2');
  await expect(times).not.toHaveText(before);
  await page.getByTestId('storage-recommended').click();
  await expect(times).toHaveText(before);
  await page.getByTestId('storage-openingsGb-more').click();
  await page.getByTestId('storage-save').click();
  await expect(page.getByTestId('storage-pending')).toContainText('nothing is playing');
});

test('TV: Left/Right on a value changes it and the disk line follows', async ({ page }) => {
  await openStorage(page, 'mockSpeed=6&layout=tv&fx=off');
  const use = page.getByTestId('storage-use');
  const value = page.getByTestId('storage-openingsGb-value');
  const start = await value.innerText();
  const startUse = await use.innerText();
  await page.evaluate(() => (window as unknown as { __evsiuNav: { setFocus: (k: string) => void } }).__evsiuNav.setFocus('SETUP-storage-openingsGb'));
  await page.keyboard.press('ArrowRight');
  await expect(value).not.toHaveText(start);
  await expect(use).not.toHaveText(startUse);
  await page.keyboard.press('ArrowLeft');
  await expect(value).toHaveText(start);
});

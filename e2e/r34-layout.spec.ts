// Layout sweep: no page scrolls sideways or has an element wider than the screen, on a phone, a tablet and a laptop; the Movies / Shows
// action bar on a phone is a search line over an even 2 × 2 grid; an Info box is never empty.
import { expect, test } from '@playwright/test';

const SIZES = [
  { name: 'phone', width: 390, height: 844 },
  { name: 'tablet', width: 820, height: 1180 },
  { name: 'laptop', width: 1366, height: 800 },
];
const PAGES = ['/', '/movies', '/shows', '/live', '/sports', '/my-list', '/title/show/s-lowtide', '/title/movie/m-meridian'];

for (const sz of SIZES) {
  test(`no sideways overflow on ${sz.name}`, async ({ page }) => {
    await page.setViewportSize({ width: sz.width, height: sz.height });
    await page.goto('/profiles?mockSpeed=6');
    await page.evaluate(() => localStorage.clear());
    await page.goto('/profiles?mockSpeed=6');
    await page.getByTestId('profile-edison').click();
    await expect(page.getByTestId('home')).toBeVisible();
    for (const path of PAGES) {
      await page.goto(path);
      await page.waitForTimeout(700);
      const over = await page.evaluate(() => {
        const de = document.documentElement;
        return { sw: de.scrollWidth, cw: de.clientWidth };
      });
      const who =
        over.sw > over.cw + 1
          ? await page.evaluate((cw) => [...document.querySelectorAll('body *')].filter((e) => e.getBoundingClientRect().right > cw + 1 && e.getBoundingClientRect().width > 0).slice(0, 6).map((e) => `${e.tagName}.${String((e as HTMLElement).className).slice(0, 40)}`), over.cw)
          : [];
      expect(over.sw, `${path} scrollWidth ${over.sw} > ${over.cw}: ${who.join(' | ')}`).toBeLessThanOrEqual(over.cw + 1);
    }
  });
}

test('phone: the shows action bar is ONE line (search, then icon tools) and has no "On your NAS" chip', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/profiles?mockSpeed=6');
  await page.evaluate(() => localStorage.clear());
  await page.goto('/profiles?mockSpeed=6');
  await page.getByTestId('profile-edison').click();
  await expect(page.getByTestId('home')).toBeVisible();
  await page.goto('/shows');
  const bar = page.locator('.kind-actions');
  await expect(bar).toBeVisible();
  await expect(bar).not.toContainText('On your NAS');
  const boxes = await Promise.all([page.getByTestId('kind-show-find').boundingBox(), page.getByTestId('browse-all').boundingBox(), page.getByTestId('kind-show-4k').boundingBox(), page.getByTestId('kind-show-language').boundingBox()]);
  const tops = boxes.map((b) => Math.round(b!.y + b!.height / 2));
  expect(Math.max(...tops) - Math.min(...tops)).toBeLessThanOrEqual(6); // all on one line
  const b = await bar.boundingBox();
  expect(b!.x + b!.width).toBeLessThanOrEqual(390);
  await page.screenshot({ path: 'test-results/screens/r34-shows-phone.png' });
});

test('title page: no empty Info box', async ({ page }) => {
  await page.goto('/profiles?mockSpeed=6');
  await page.evaluate(() => localStorage.clear());
  await page.goto('/profiles?mockSpeed=6');
  await page.getByTestId('profile-edison').click();
  await expect(page.getByTestId('home')).toBeVisible();
  await page.goto('/title/show/s-lowtide');
  await page.waitForTimeout(800);
  const empties = await page.evaluate(() => [...document.querySelectorAll('.info-grid .details-col')].filter((c) => !(c.textContent ?? '').trim()).length);
  expect(empties).toBe(0);
});

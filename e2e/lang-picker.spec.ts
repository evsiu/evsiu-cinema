import { test, expect, type Page } from '@playwright/test';

async function signIn(page: Page) {
  await page.goto('/profiles?mockSpeed=6');
  await page.evaluate(() => localStorage.clear());
  await page.goto('/profiles?mockSpeed=6');
  await page.getByTestId('profile-edison').click();
  await expect(page.getByTestId('home')).toBeVisible();
}

// "More" languages picker (Edison, 14 Dec): found first, then regions, plus Find. The panel keeps its height while you browse or type
// (a short region or a few Find hits must not pull the menu up and down), and Find knows other names (Chrome calls tl "Filipino").
test('language picker: regions, Find by any name, and a panel that never jumps', async ({ page }) => {
  await page.setViewportSize({ width: 1920, height: 1080 });
  await signIn(page);
  await page.goto('/title/movie/m-glasshouse');
  await page.getByTestId('title-actions-more').click();
  await page.getByTestId('audio-more').click();
  const picker = page.getByTestId('lang-picker');
  await expect(picker).toBeVisible();
  await expect(page.getByTestId('lang-picker-found')).not.toContainText('checking');
  await page.getByTestId('lang-region-af').click();
  await page.waitForTimeout(150);
  const box0 = await picker.evaluate((el) => ({ h: (el as HTMLElement).offsetHeight, top: (el as HTMLElement).offsetTop }));
  await page.getByTestId('lang-region-ot').click();
  await page.waitForTimeout(150);
  const box1 = await picker.evaluate((el) => ({ h: (el as HTMLElement).offsetHeight, top: (el as HTMLElement).offsetTop }));
  await page.getByTestId('lang-picker-find').click();
  await page.getByTestId('lang-picker-find-input').fill('tag');
  await expect(page.getByTestId('lang-pick-tl')).toBeVisible();
  const box2 = await picker.evaluate((el) => ({ h: (el as HTMLElement).offsetHeight, top: (el as HTMLElement).offsetTop }));
  // Find opened on the region that fills the panel (the one it starts with): the field must not make it taller either
  await page.getByTestId('lang-picker-find').click();
  await page.getByTestId('lang-region-ew').click();
  await page.waitForTimeout(150);
  await page.getByTestId('lang-picker-find').click();
  await expect(page.getByTestId('lang-picker-find-input')).toBeVisible();
  const box3 = await picker.evaluate((el) => ({ h: (el as HTMLElement).offsetHeight, top: (el as HTMLElement).offsetTop }));
  for (const b of [box1, box2, box3]) {
    expect(b.top).toBe(box0.top);
    expect(b.h).toBe(box0.h);
  }
});

// OK on a TV presses the control the D-pad ring is on, once (mock project). Some TV web views (the Fire TV app's) also click the
// DOM-focused element for the same OK, and DOM focus trails the ring by a frame on a slow TV: OK on a row's See all opened the
// row's last film (7 Dec 2026). The click that follows an OK press is the same press and is dropped.
import { expect, test } from '@playwright/test';
import { focusedId, press } from './support/dpad';

test("OK on a row's See all opens the list, even when the web view also clicks the card DOM focus is still on", async ({ page }) => {
  await page.goto('/profiles?layout=tv');
  await page.evaluate(() => localStorage.clear());
  await page.goto('/profiles?layout=tv');
  await page.getByTestId('profile-edison').click();
  await expect(page.getByTestId('home')).toBeVisible();
  // down to My List (a short row: its See all is the row's last stop), then right to the See all
  for (let i = 0; i < 12; i++) {
    const row = await page.evaluate(() => document.querySelector('[data-focused="true"]')?.closest('[data-row-id]')?.getAttribute('data-row-id'));
    if (row === 'mylist') break;
    await press(page, 'ArrowDown');
  }
  for (let i = 0; i < 20 && !(await focusedId(page))?.startsWith('seeall-'); i++) await press(page, 'ArrowRight');
  expect(await focusedId(page)).toBe('seeall-mylist');
  // the TV state: DOM focus still on the last card (a frame behind the ring), and the web view's own click on it right after OK
  const card = page.locator('[data-row-id="mylist"] .poster-card').last();
  const cardId = await card.getAttribute('data-testid');
  // the web view's click comes with the key itself (before the app can navigate away), so it is sent from a keyup listener
  await card.evaluate((el) => {
    (el as HTMLElement).focus();
    window.addEventListener('keyup', (e) => e.key === 'Enter' && (el as HTMLElement).click(), { once: true });
  });
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(/\/mylist$/);
  await page.waitForTimeout(800);
  await expect(page).toHaveURL(/\/mylist$/);
  expect(cardId).toMatch(/^card-/);
});

test('a pointer click with no OK press before it still works', async ({ page }) => {
  await page.goto('/profiles');
  await page.evaluate(() => localStorage.clear());
  await page.goto('/profiles');
  await page.getByTestId('profile-edison').click();
  await expect(page.getByTestId('home')).toBeVisible();
  const card = page.locator('[data-row-id="mylist"] .poster-card').first();
  await card.scrollIntoViewIfNeeded();
  await card.click();
  await expect(page).toHaveURL(/\/title\//);
});

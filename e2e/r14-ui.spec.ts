// Round 14 UI: a show's seasons are one dropdown (mouse, keyboard, D-pad).
import { expect, test, type Page } from '@playwright/test';
import { loadFresh } from './support/reload';

async function signIn(page: Page) {
  await loadFresh(page, '/profiles?mockSpeed=6');
  await page.evaluate(() => localStorage.clear());
  await loadFresh(page, '/profiles?mockSpeed=6');
  await page.getByTestId('profile-guest').click();
  await expect(page.getByTestId('home')).toBeVisible();
}

// the phone swipe (drag-follow, neighbour peek, commit / spring back, vertical scroll) is in r14-hero-swipe.spec.ts

test('seasons: one dropdown that lists them, picks one, and closes on Escape', async ({ page }) => {
  await signIn(page);
  await page.goto('/title/show/s-lowtide');
  const btn = page.getByTestId('season-select');
  await expect(btn).toBeVisible();
  await expect(page.getByTestId('season-menu')).toHaveCount(0);
  const first = ((await btn.textContent()) ?? '').trim();
  await btn.click();
  const menu = page.getByTestId('season-menu');
  await expect(menu).toBeVisible();
  const opts = menu.locator('[data-testid^="season-"]');
  expect(await opts.count()).toBeGreaterThan(1);
  await opts.nth(1).click();
  await expect(menu).toHaveCount(0);
  expect(((await btn.textContent()) ?? '').trim()).not.toBe(first);
  await expect(page.locator('.episodes-track .episode-tile').first()).toBeVisible();
  // keyboard: Enter opens on the current season, Escape closes and returns to the button
  await btn.focus();
  await page.keyboard.press('Enter');
  await expect(menu).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(menu).toHaveCount(0);
});

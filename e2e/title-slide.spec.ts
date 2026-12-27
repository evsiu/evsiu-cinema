// A title page's rows (episodes, cast, more like this) have the same ‹ › buttons as the rows on Home, Movies and Shows.
import { expect, test, type Page } from '@playwright/test';

async function signIn(page: Page, q = '') {
  await page.goto(`/profiles?mockSpeed=6${q}`);
  await page.evaluate(() => localStorage.clear());
  await page.goto(`/profiles?mockSpeed=6${q}`);
  await page.getByTestId('profile-edison').click();
  await expect(page.getByTestId('home')).toBeVisible();
}

/** the button's middle is level with the middle of the row's first picture, at rest (a card under the pointer lifts by 6 px, so the pointer leaves first) */
async function level(page: Page, section: string, pic: string) {
  await page.mouse.move(2, 2);
  await expect
    .poll(() =>
      page.getByTestId(section).evaluate((el, sel) => {
        const mid = (e: Element) => { const r = e.getBoundingClientRect(); return r.top + r.height / 2; };
        return Math.abs(mid(el.querySelector('[data-testid="slide-right"]')!) - mid(el.querySelector(sel)!));
      }, pic), { timeout: 5000 })
    .toBeLessThan(1);
}

test('the arrows page the episodes, stop at both ends and start over with a new season', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await signIn(page);
  await page.goto('/title/show/s-harbor');
  const eps = page.getByTestId('section-episodes');
  const rail = eps.locator('.episodes-track');
  const right = eps.getByTestId('slide-right');
  const left = eps.getByTestId('slide-left');
  await rail.scrollIntoViewIfNeeded();
  await expect(right).toBeEnabled();
  await expect(left).toBeDisabled();
  await level(page, 'section-episodes', '.card-art');
  await right.click();
  await expect.poll(() => rail.evaluate((e) => e.scrollLeft)).toBeGreaterThan(200);
  await expect(left).toBeEnabled();
  await expect(page).toHaveURL(/\/title\/show\/s-harbor/); // the click moved the row, it did not play what is under it
  await rail.evaluate((e) => { e.scrollLeft = e.scrollWidth; });
  await expect(right).toBeDisabled();
  await left.click();
  await expect(right).toBeEnabled();
  await page.getByTestId('season-select').click();
  await page.locator('.season-opt:not(.on)').first().click();
  await expect.poll(() => rail.evaluate((e) => e.scrollLeft)).toBe(0);
  await expect(left).toBeDisabled();
  await expect(right).toBeEnabled();
});

test('cast and more-like-this have them too, level with the pictures', async ({ page }) => {
  await page.setViewportSize({ width: 1000, height: 800 });
  await signIn(page);
  await page.goto('/title/show/s-ceiling');
  await page.getByTestId('section-more').scrollIntoViewIfNeeded();
  await expect(page.getByTestId('section-more').locator('.card-art').first()).toBeVisible();
  await level(page, 'section-more', '.card-art');
  await level(page, 'section-cast', '.person-photo');
  await page.getByTestId('cast-tabs').locator('.rail-chip').last().click({ timeout: 5000 }); // the row under the tabs does not cover them
});

test('no arrows on a TV or a phone-sized window', async ({ page }) => {
  await signIn(page, '&layout=tv');
  await page.goto('/title/show/s-ceiling?layout=tv');
  await expect(page.getByTestId('section-episodes').locator('.episode-tile').first()).toBeVisible();
  await expect(page.locator('html')).toHaveClass(/layout-tv/);
  await expect(page.getByTestId('section-episodes').getByTestId('slide-right')).toBeHidden();
  await page.goto('/title/show/s-ceiling?layout=web');
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(page.getByTestId('section-episodes').locator('.episode-tile').first()).toBeVisible();
  await expect(page.getByTestId('section-episodes').getByTestId('slide-right')).toBeHidden();
});

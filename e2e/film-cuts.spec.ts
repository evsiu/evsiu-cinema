// A film with several versions has one page and a small dropdown beside Play, the season picker's twin (Edison, 26 Dec 2026).
import { expect, test, type Page } from '@playwright/test';

async function open(page: Page, tv: boolean, film = 'm-granite') {
  const q = `mockSpeed=6${tv ? '&layout=tv' : ''}`;
  await page.goto(`/profiles?${q}`);
  await page.evaluate(() => localStorage.clear());
  await page.goto(`/profiles?${q}`);
  await page.getByTestId('profile-edison').click();
  await expect(page.getByTestId('home')).toBeVisible();
  await page.goto(`/title/movie/${film}?${q}`);
  await expect(page.getByTestId('title-play')).toBeVisible();
}
type Nav = { setFocus: (k: string) => void; getCurrentFocusKey: () => string | null };
const key = (page: Page) => page.evaluate(() => (window as unknown as { __evsiuNav: Nav }).__evsiuNav.getCurrentFocusKey());

test('with a remote: Right from Play, OK opens the menu, OK picks, Back closes, Play starts that version', async ({ page }) => {
  await open(page, true);
  const btn = page.getByTestId('cut-select');
  await expect(btn).toHaveText('Theatrical');
  await expect.poll(() => key(page)).toBe('TITLE-play');
  await page.waitForTimeout(300);
  await page.keyboard.press('ArrowRight');
  await expect.poll(() => key(page)).toBe('TITLE-cut');
  await page.keyboard.press('Enter');
  await expect.poll(() => key(page), 'the menu opens on the version in use').toBe('CUTMENU-theatrical');
  await expect(page.getByTestId('cut-menu').locator('.season-opt')).toHaveText([/^Theatrical.*2h 18m/, /^Director’s Cut.*2h 43m/, /^Extended.*2h 31m/]);
  await page.waitForTimeout(150);
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('cut-menu')).toHaveCount(0);
  await expect.poll(() => key(page)).toBe('TITLE-cut');
  await page.waitForTimeout(150);
  await page.keyboard.press('Enter');
  await expect.poll(() => key(page)).toBe('CUTMENU-theatrical');
  for (const k of ['CUTMENU-directors', 'CUTMENU-extended']) {
    await page.waitForTimeout(150);
    await page.keyboard.press('ArrowDown');
    await expect.poll(() => key(page)).toBe(k);
  }
  await page.keyboard.press('Enter');
  await expect(btn).toHaveText('Extended');
  await expect.poll(() => key(page), 'the ring goes back to the button').toBe('TITLE-cut');
  await expect(page.locator('.title-meta')).toContainText('2h 31m');
  await page.waitForTimeout(150);
  await page.keyboard.press('ArrowLeft');
  await expect.poll(() => key(page)).toBe('TITLE-play');
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(/\/play\/m-granite-extended/);
  await expect(page.locator('video').first()).toBeAttached();
});

test('with a mouse: a click beside the menu closes it; a version that is not here is loaded by Play', async ({ page }) => {
  await open(page, false);
  await page.getByTestId('cut-select').click();
  await expect(page.getByTestId('cut-menu')).toBeVisible();
  await page.mouse.click(1500, 200);
  await expect(page.getByTestId('cut-menu')).toHaveCount(0);
  await page.getByTestId('cut-select').click();
  await page.getByTestId('cut-directors').click();
  await expect(page.getByTestId('cut-select')).toHaveText('Director’s Cut');
  await page.getByTestId('title-play').click();
  await expect(page).toHaveURL(/\/play\/m-granite-directors/);
  await expect(page.locator('video').first()).toBeAttached({ timeout: 30_000 });
});

test('a film with one version has no dropdown', async ({ page }) => {
  await open(page, false, 'm-glasshouse');
  await expect(page.getByTestId('cut-select')).toHaveCount(0);
});

for (const [name, width, height, tv] of [['phone', 390, 844, false], ['iPad', 820, 1180, false], ['laptop', 1280, 800, false], ['TV', 1920, 1080, true]] as const) {
  test(`${name}: the button and its menu stay on the screen`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    await open(page, tv);
    await page.getByTestId('cut-select').click();
    const menu = page.getByTestId('cut-menu');
    await expect(menu).toBeVisible();
    await page.waitForTimeout(250);
    for (const el of [page.getByTestId('cut-select'), menu]) {
      const b = (await el.boundingBox())!;
      expect(b.x).toBeGreaterThanOrEqual(0);
      expect(b.x + b.width).toBeLessThanOrEqual(width);
      expect(b.y + b.height).toBeLessThanOrEqual(height + 1);
    }
    // nothing lies over the choices
    for (const id of ['cut-theatrical', 'cut-directors', 'cut-extended']) expect(await page.getByTestId(id).evaluate((el) => { const r = el.getBoundingClientRect(); return el.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)); }), id).toBe(true);
  });
}

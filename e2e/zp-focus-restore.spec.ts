// A page that opens on remembered state (a sub-view, a filter, a find) must give the remote a focus that is really on the page:
// the initial focus never names a control that state leaves out (Live's guide or first tile behind a find that matches nothing).
import { expect, test, type Page } from '@playwright/test';

type Nav = { setFocus: (k: string) => void; getCurrentFocusKey: () => string | null };
const key = (page: Page) => page.evaluate(() => (window as unknown as { __evsiuNav: Nav }).__evsiuNav.getCurrentFocusKey());
const onPage = (page: Page) =>
  page.evaluate(() => {
    const k = (window as unknown as { __evsiuNav: Nav }).__evsiuNav.getCurrentFocusKey();
    const el = k ? document.querySelector(`[data-fk="${CSS.escape(k)}"]`) : null;
    return el && !el.closest('.tabbar') ? k : null; // on the page itself, not left on the top bar
  });

async function signIn(page: Page) {
  await page.goto('/profiles?mockSpeed=6&layout=tv');
  await page.evaluate(() => localStorage.clear());
  await page.goto('/profiles?mockSpeed=6&layout=tv');
  await page.getByTestId('profile-edison').click();
  await expect(page.getByTestId('home')).toBeVisible();
  await settled(page);
}

/** the page's own first focus (or a restored one) has landed and stays: the top bar is pressed only after it */
async function settled(page: Page) {
  await expect
    .poll(async () => {
      const a = await onPage(page);
      await page.waitForTimeout(400);
      return a !== null && a === (await onPage(page));
    })
    .toBe(true);
}

/** the top bar, by remote */
async function tab(page: Page, label: string) {
  await page.evaluate((l) => (window as unknown as { __evsiuNav: Nav }).__evsiuNav.setFocus(`TAB-${l}`), label);
  await expect.poll(() => key(page)).toBe(`TAB-${label}`);
  await page.keyboard.press('Enter');
}

/**
 * Leave the page for Settings and come Back: Back restores the page as it was left. (A tab PRESS opens a tab fresh, its view and find
 * reset: PR 320, Edison 15 Dec. So this returns with Back, which is where remembered state is restored.)
 */
async function away(page: Page, back: string) {
  // (a click, so the remote's focus stays where the page left it)
  await page.getByTestId('top-settings').click();
  await expect(page).toHaveURL(/\/settings/);
  await expect.poll(() => key(page)).toMatch(/^SET-/);
  await settled(page);
  await page.goBack();
  await expect(page).toHaveURL(new RegExp(`/${back.toLowerCase()}`));
}

test.describe('initial focus after state restore (TV layout)', () => {
  test('Sports reopens on Leagues and Watch with the focus on that view', async ({ page }) => {
    await signIn(page);
    await tab(page, 'Sports');
    await expect.poll(() => onPage(page)).toBe('SPORTS-view-home');
    for (const v of ['scores', 'watch'] as const) {
      await page.getByTestId(`sports-view-${v}`).click();
      await away(page, 'Sports');
      await expect.poll(() => onPage(page)).toBe(`SPORTS-view-${v}`);
    }
  });

  test('Live reopens on a find that matches nothing: the focus goes to the view tab, not a guide or tile that is not drawn', async ({ page }) => {
    await signIn(page);
    await tab(page, 'Live');
    await expect.poll(() => onPage(page)).toBe('GUIDE');
    await page.getByTestId('live-tab-channels').click();
    await page.getByTestId('live-find').fill('zzzzqq');
    await expect(page.getByTestId('live-find-empty')).toBeVisible();
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    await away(page, 'Live');
    await expect(page.getByTestId('live-find-empty')).toBeVisible();
    await expect.poll(() => onPage(page)).toBe('LIVE-TAB-channels');

    await page.getByTestId('live-tab-guide').click();
    await expect(page.getByTestId('live-tab-guide')).toHaveClass(/\bon\b/);
    await away(page, 'Live');
    await expect(page.getByTestId('live-find-empty')).toBeVisible();
    await expect.poll(() => onPage(page)).toBe('LIVE-TAB-guide');
  });

  test('Live reopens on Channels with tiles: the first tile', async ({ page }) => {
    await signIn(page);
    await tab(page, 'Live');
    await expect.poll(() => onPage(page)).toBe('GUIDE');
    await page.getByTestId('live-tab-channels').click();
    await expect(page.locator('[data-fk="CHT-0"]')).toBeAttached();
    await away(page, 'Live');
    await expect.poll(() => onPage(page)).toBe('CHT-0');
  });
});

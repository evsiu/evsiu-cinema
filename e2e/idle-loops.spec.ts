// 11 Dec 2026 performance pass: decorative loops rest while nobody uses the app, and a short page wait shows no loader.
import { expect, test, type Page } from '@playwright/test';
import { pretendDesktop } from './support/desktop';

async function signIn(page: Page) {
  await pretendDesktop(page, 16); // the loops run only on the full tier (CI Chromium draws in software and reads as low-end)
  await page.goto('/profiles?mockSpeed=6&layout=web&glass=full&fx=full');
  await page.evaluate(() => localStorage.clear());
  await page.goto('/profiles?mockSpeed=6&layout=web&glass=full&fx=full');
  await page.getByTestId('profile-edison').click();
  await expect(page.getByTestId('home')).toBeVisible();
}

/** play state of the Play ring's spin and the backdrop's drift on a title page */
const loops = (page: Page) =>
  page.evaluate(() =>
    document
      .getAnimations()
      .filter((a) => ['mp-spin', 'kenburns'].includes((a as CSSAnimation).animationName))
      .map((a) => a.playState),
  );

test('decorative loops pause in the background and wake on input, from the same frame', async ({ page }) => {
  await signIn(page);
  await page.goto('/title/movie/m-meridian');
  await page.mouse.move(400, 400);
  await expect.poll(() => loops(page)).toContain('running');
  expect(await page.evaluate(() => document.documentElement.classList.contains('motion-rest'))).toBe(false);
  // the window went to the background
  await page.evaluate(() => window.dispatchEvent(new Event('blur')));
  await expect.poll(() => page.evaluate(() => document.documentElement.classList.contains('motion-rest')), { timeout: 4000 }).toBe(true);
  const paused = await loops(page);
  expect(paused.length).toBeGreaterThan(0);
  expect(paused.every((s) => s === 'paused')).toBe(true);
  await page.mouse.move(420, 420);
  await expect.poll(() => page.evaluate(() => document.documentElement.classList.contains('motion-rest'))).toBe(false);
  expect((await loops(page)).every((s) => s === 'running')).toBe(true);
});

test('a quick page move shows no loader', async ({ page }) => {
  await signIn(page);
  await page.waitForTimeout(1500);
  // count every swarm loader that appears while moving to an already-warm page
  await page.evaluate(() => {
    (window as unknown as { __loaders: number }).__loaders = 0;
    new MutationObserver((ms) => ms.forEach((m) => m.addedNodes.forEach((n) => {
      if (n instanceof HTMLElement && (n.matches('.swarm-loader') || n.querySelector('.swarm-loader'))) (window as unknown as { __loaders: number }).__loaders++;
    }))).observe(document.body, { childList: true, subtree: true });
  });
  await page.getByTestId('tab-movies').click();
  await expect(page.getByTestId('page-movie')).toBeVisible();
  await page.getByTestId('tab-home').click();
  await expect(page.getByTestId('home')).toBeVisible();
  expect(await page.evaluate(() => (window as unknown as { __loaders: number }).__loaders)).toBe(0);
});

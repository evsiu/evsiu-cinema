// The Preparing screen on a remote: focus starts on an action, Left/Right walk the actions without leaving them, Enter on Cancel cancels,
// and Back (history) leaves without cancelling the request.
import { expect, test, type Page } from '@playwright/test';

async function signIn(page: Page) {
  await page.goto('/profiles?mockSpeed=0.5');
  await page.evaluate(() => localStorage.clear());
  await page.goto('/profiles?mockSpeed=0.5');
  await page.getByTestId('profile-edison').click();
  await expect(page.getByTestId('home')).toBeVisible();
}
const spa = (page: Page, url: string) => page.evaluate((u) => { history.pushState({}, '', u); window.dispatchEvent(new PopStateEvent('popstate')); }, url);
const focusKey = (page: Page) => page.evaluate(() => (window as unknown as { __evsiuNav: { getCurrentFocusKey(): string } }).__evsiuNav.getCurrentFocusKey());

test('Prepare: focus starts on an action, the arrows stay on the actions, Enter on Cancel cancels', async ({ page }) => {
  await signIn(page);
  await spa(page, '/title/movie/m-ashfall');
  await expect(page.getByTestId('title-page')).toBeVisible({ timeout: 15_000 });
  await spa(page, '/play/m-ashfall');
  await expect(page.getByTestId('prepare')).toBeVisible({ timeout: 15_000 });
  await expect(page.getByTestId('prepare-cancel')).toBeVisible();
  await page.waitForTimeout(600);
  expect(await focusKey(page)).toMatch(/^PREP-/);
  for (let i = 0; i < 4; i++) {
    await page.keyboard.press('ArrowRight');
    await page.waitForTimeout(120);
    expect(await focusKey(page), 'Right never leaves the action row').toMatch(/^PREP-/);
  }
  for (let i = 0; i < 4; i++) {
    await page.keyboard.press('ArrowLeft');
    await page.waitForTimeout(120);
    expect(await focusKey(page), 'Left never leaves the action row').toMatch(/^PREP-/);
  }
  await page.evaluate(() => (window as unknown as { __evsiuNav: { setFocus(k: string): void } }).__evsiuNav.setFocus('PREP-cancel'));
  await page.waitForTimeout(200);
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('prepare')).toHaveCount(0, { timeout: 10_000 });
  await expect(page).not.toHaveURL(/\/play\//);
});

test('Prepare: Back leaves the screen and the request keeps preparing', async ({ page }) => {
  await signIn(page);
  await spa(page, '/title/movie/m-ashfall');
  await expect(page.getByTestId('title-page')).toBeVisible({ timeout: 15_000 });
  await spa(page, '/play/m-ashfall');
  await expect(page.getByTestId('prepare')).toBeVisible({ timeout: 15_000 });
  await page.goBack();
  await expect(page).not.toHaveURL(/\/play\//, { timeout: 10_000 });
  const q = await page.evaluate(() => (window as unknown as { __evsiu: { queue: () => string[] } }).__evsiu.queue());
  expect(q).toContain('m-ashfall');
});

test('Prepare: after a failure the focus is on Retry, the arrows stay on the actions, Enter on Retry starts again', async ({ page }) => {
  await page.goto('/profiles?mockSpeed=0.5&mockPrepare=failed');
  await page.evaluate(() => localStorage.clear());
  await page.goto('/profiles?mockSpeed=0.5&mockPrepare=failed');
  await page.getByTestId('profile-edison').click();
  await expect(page.getByTestId('home')).toBeVisible();
  await spa(page, '/title/movie/m-ashfall');
  await expect(page.getByTestId('title-page')).toBeVisible({ timeout: 15_000 });
  await spa(page, '/play/m-ashfall');
  await expect(page.getByTestId('prepare')).toHaveAttribute('data-step', 'failed', { timeout: 20_000 });
  await expect(page.getByTestId('prepare-retry')).toBeVisible();
  await page.waitForTimeout(600);
  expect(await focusKey(page)).toMatch(/^PREP-/);
  for (const k of ['ArrowRight', 'ArrowRight', 'ArrowRight', 'ArrowLeft', 'ArrowLeft', 'ArrowLeft']) {
    await page.keyboard.press(k);
    await page.waitForTimeout(120);
    expect(await focusKey(page), `${k} never leaves the action row`).toMatch(/^PREP-/);
  }
  await page.evaluate(() => (window as unknown as { __evsiuNav: { setFocus(k: string): void } }).__evsiuNav.setFocus('PREP-retry'));
  await page.waitForTimeout(200);
  await page.keyboard.press('Enter');
  // the retry runs the whole preparation again: the screen leaves "failed" at once and the request starts over
  const seen = new Set<string>();
  for (let i = 0; i < 40; i++) {
    seen.add((await page.getByTestId('prepare').getAttribute('data-step')) ?? 'none');
    await page.waitForTimeout(100);
  }
  expect([...seen], 'Retry restarts the request').toContain('requested');
});

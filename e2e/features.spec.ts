// Round 6: features from the traceability matrix (FEATURES.md) that had no end-to-end test yet, plus the round-6
// quality features in the browser (8K on a 4K screen, the audio track the BFF/mock chose).
import { expect, test, type Page } from '@playwright/test';

test.describe.configure({ mode: 'serial' });

async function signIn(page: Page, speed = 6) {
  await page.goto(`/profiles?mockSpeed=${speed}`);
  await page.evaluate(() => localStorage.clear());
  await page.goto(`/profiles?mockSpeed=${speed}`);
  await page.getByTestId('profile-edison').click();
  for (const k of '1234') await page.getByTestId(`pin-${k}`).click();
  await expect(page.getByTestId('home')).toBeVisible();
}
const video = (page: Page) => page.evaluate(() => (window as unknown as { __evsiuPlayer?: { video: HTMLVideoElement } }).__evsiuPlayer?.video.currentTime ?? 0);

test('rate a title: thumbs toggle and persist', async ({ page }) => {
  await signIn(page);
  await page.goto('/title/movie/m-glasshouse');
  await page.getByTestId('title-actions-more').click();
  await page.getByTestId('rate-up').click();
  await expect(page.getByTestId('rate-up')).toHaveClass(/\bon\b/);
  await page.reload();
  await page.getByTestId('title-actions-more').click();
  await expect(page.getByTestId('rate-up')).toHaveClass(/\bon\b/);
  await page.getByTestId('rate-love').click();
  await expect(page.getByTestId('rate-love')).toHaveClass(/\bon\b/);
  await expect(page.getByTestId('rate-up')).not.toHaveClass(/\bon\b/);
});

test('share copies the title link', async ({ page, context }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await signIn(page);
  await page.goto('/title/movie/m-glasshouse');
  await page.evaluate(() => Object.defineProperty(navigator, 'share', { value: undefined, configurable: true }));
  await page.getByTestId('title-actions-more').click();
  await page.getByTestId('title-share').click();
  await expect(page.locator('.toast').filter({ hasText: 'Link copied' })).toBeVisible();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toMatch(/\/title\/movie\/m-glasshouse$/);
});

test('trailer plays from the title page', async ({ page }) => {
  await signIn(page);
  await page.goto('/title/movie/m-meridian');
  await page.getByTestId('title-trailer').click();
  await expect(page).toHaveURL(/extra=trailer/);
  await expect.poll(() => video(page), { timeout: 20_000 }).toBeGreaterThan(0.3);
});

test('remove from Up Next (options menu)', async ({ page }) => {
  await signIn(page);
  const row = page.getByTestId('row-upnext');
  // a film in progress (a show would come back as its next episode, which is Up Next too)
  const first = row.locator('[data-testid^="continue-m-"]').first();
  const id = (await first.getAttribute('data-testid'))!;
  await first.hover();
  await first.locator('.card-more').click();
  await page.getByTestId('remove-continue').click();
  await expect(page.locator('.toast').filter({ hasText: 'Removed' })).toBeVisible();
  await expect(row.getByTestId(id)).toHaveCount(0);
});

test('recent searches come back as chips', async ({ page }) => {
  await signIn(page);
  await page.goto('/search');
  await page.getByTestId('search-input').fill('glasshouse');
  await expect(page.getByTestId('top-hit')).toBeVisible();
  await page.getByTestId('top-hit').click();
  await page.goto('/search');
  await expect(page.locator('[data-testid^="recent-"]').first()).toBeVisible();
});

test('“Still watching?” after N autoplayed episodes', async ({ page }) => {
  await signIn(page);
  // one autoplayed episode is enough to ask: save the full settings once through the UI, then lower the threshold
  await page.goto('/settings');
  await page.getByTestId('setting-stillWatchingAfter').click();
  await page.evaluate(() => {
    const k = Object.keys(localStorage).find((x) => x.startsWith('evsiu.cinema.state.'))!;
    const st = JSON.parse(localStorage.getItem(k)!);
    st.settings.stillWatchingAfter = 1;
    localStorage.setItem(k, JSON.stringify(st));
  });
  await page.goto('/play/s-lowtide?episode=s-lowtide-s1e1&restart=1&mockSpeed=6');
  await expect.poll(() => video(page), { timeout: 20_000 }).toBeGreaterThan(0.3);
  await page.evaluate(() => {
    const v = (window as unknown as { __evsiuPlayer: { video: HTMLVideoElement } }).__evsiuPlayer.video;
    v.currentTime = v.duration - 6;
  });
  await expect(page.getByTestId('still-watching')).toBeVisible({ timeout: 30_000 });
});

test('download a movie → Downloads page (simulated offline copy)', async ({ browser }) => {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
  const page = await ctx.newPage();
  await signIn(page);
  await page.goto('/title/movie/m-glasshouse');
  await page.getByTestId('title-actions-more').click();
  await page.getByTestId('title-download').click();
  await expect(page.locator('.toast').filter({ hasText: 'Downloading' })).toBeVisible();
  await page.goto('/downloads');
  await expect(page.getByTestId('downloads-page')).toContainText('The Glasshouse');
  await ctx.close();
});

test('a background request that finishes shows a Ready toast (notification)', async ({ page }) => {
  await signIn(page, 12);
  await page.goto('/title/movie/m-tangram?mockSpeed=12'); // On demand: round 9 — nothing is requested until Get
  await page.getByTestId('title-get').click();
  await expect(page.locator('.toast').filter({ hasText: 'ready to watch' })).toBeVisible({ timeout: 45_000 });
});

test('8K-only Best version on a smaller screen: the quality path says so and offers the 4K version', async ({ page }) => {
  await signIn(page);
  await page.goto('/play/m-temple?lane=best&restart=1');
  await expect(page.getByTestId('quality-path-top')).toContainText(/8K file on a (4K|HD) screen/, { timeout: 20_000 });
  await page.mouse.move(500, 300); // the transport (and the offer) shows on pointer movement
  await page.getByTestId('request-4k').click();
  await expect(page).toHaveURL(/lane=now/);
  await expect(page.getByTestId('quality-path-top')).not.toContainText('8K', { timeout: 20_000 });
});

test('the player shows the audio track it chose and why (object audio first, converted on Chrome)', async ({ page }) => {
  await signIn(page);
  await page.goto('/play/m-meridian?restart=1');
  await expect.poll(() => video(page), { timeout: 20_000 }).toBeGreaterThan(0.3);
  const choice = await page.evaluate(() => (window as unknown as { __evsiuPlayer: { session: { audioChoice?: { index: number; mode: string; reason: string } } } }).__evsiuPlayer.session.audioChoice);
  // headless Chrome has no E-AC-3: the English TrueHD Atmos original is chosen and converted (not the Spanish AAC)
  expect(choice).toMatchObject({ index: 1, mode: 'convert' });
  expect(choice!.reason).toMatch(/TrueHD Atmos/);
});

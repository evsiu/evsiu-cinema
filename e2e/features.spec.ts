// Round 6: features from the traceability matrix (FEATURES.md) that had no end-to-end test yet, plus the round-6
// quality features in the browser (8K on a 4K screen, the audio track the BFF/mock chose).
import { expect, test, type Page } from '@playwright/test';
import { pickSetting } from './support/settings';
import { reload } from './support/reload';
import { allowClipboard } from './support/clipboard';

test.describe.configure({ mode: 'serial' });

async function signIn(page: Page, speed = 6) {
  await page.goto(`/profiles?mockSpeed=${speed}`);
  await page.evaluate(() => localStorage.clear());
  await page.goto(`/profiles?mockSpeed=${speed}`);
  await page.getByTestId('profile-edison').click();
  await expect(page.getByTestId('home')).toBeVisible();
}
const video = (page: Page) => page.evaluate(() => (window as unknown as { __evsiuPlayer?: { video: HTMLVideoElement } }).__evsiuPlayer?.video.currentTime ?? 0);

test('rate a title: thumbs toggle and persist', async ({ page }) => {
  await signIn(page);
  await page.goto('/title/movie/m-glasshouse');
  await page.getByTestId('title-actions-more').click();
  await page.getByTestId('rate-up').click();
  await expect(page.getByTestId('rate-up')).toHaveClass(/\bon\b/);
  await reload(page);
  await page.getByTestId('title-actions-more').click();
  await expect(page.getByTestId('rate-up')).toHaveClass(/\bon\b/);
  await page.getByTestId('rate-love').click();
  await expect(page.getByTestId('rate-love')).toHaveClass(/\bon\b/);
  await expect(page.getByTestId('rate-up')).not.toHaveClass(/\bon\b/);
});

test('share copies the title link', async ({ page, context }) => {
  await allowClipboard(context);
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
  await page.goto('/settings/playback');
  await pickSetting(page, 'stillWatchingAfter', '2 episodes');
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

test('a background request that finishes shows a Ready toast (notification)', async ({ page }) => {
  // (at 12 the whole request took 1.5 s, and a slow machine that no longer waits for the tick had left Preparing before the press)
  await signIn(page, 3);
  await page.goto('/title/movie/m-tangram?mockSpeed=3'); // On demand: nothing is requested until Play
  await page.getByTestId('title-play').click();
  await expect(page.getByTestId('prepare')).toBeVisible();
  await page.getByTestId('prepare-leave').click(); // leave Preparing; the request keeps going in the background
  await expect(page.locator('.toast').filter({ hasText: 'ready to watch' })).toBeVisible({ timeout: 45_000 });
});

test('an 8K-only file on a smaller screen: the quality path says so, and offers no other version (there is none)', async ({ page }) => {
  await signIn(page);
  await page.goto('/play/m-temple?restart=1');
  await expect(page.getByTestId('quality-path-top')).toContainText(/8K file on a (4K|HD) screen/, { timeout: 20_000 });
  await page.mouse.move(500, 300);
  await expect(page.getByTestId('request-4k')).toHaveCount(0);
});

test('the player shows the audio track it chose and why (object audio first, converted where the browser has no Dolby)', async ({ page }) => {
  await signIn(page);
  await page.goto('/play/m-meridian?restart=1');
  await expect.poll(() => video(page), { timeout: 20_000 }).toBeGreaterThan(0.3);
  const choice = await page.evaluate(() => (window as unknown as { __evsiuPlayer: { session: { audioChoice?: { index: number; mode: string; reason: string } } } }).__evsiuPlayer.session.audioChoice);
  // a browser that plays Dolby Digital Plus itself (Safari) gets the film's English Dolby Digital Plus Atmos track as it is; one that doesn't
  // (headless Chrome, Firefox) gets the English TrueHD Atmos original converted. Never the Spanish AAC, which every browser plays
  if (await page.evaluate(() => document.createElement('video').canPlayType('audio/mp4; codecs="ec-3"') !== '')) {
    expect(choice).toMatchObject({ index: 8, mode: 'decode' });
    expect(choice!.reason).toMatch(/Atmos/);
  } else {
    expect(choice).toMatchObject({ index: 1, mode: 'convert' });
    expect(choice!.reason).toMatch(/TrueHD Atmos/);
  }
});

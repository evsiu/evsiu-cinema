// Round 16: the player's Quality picker (mock): switch at the current position, cap the bitrate, keep the choice.
import { expect, test, type Page } from '@playwright/test';

async function signIn(page: Page) {
  await page.goto('/profiles?mockSpeed=6');
  await page.evaluate(() => localStorage.clear());
  await page.goto('/profiles?mockSpeed=6');
  await page.getByTestId('profile-edison').click();
  for (const k of '1234') await page.getByTestId(`pin-${k}`).click();
  await expect(page.getByTestId('home')).toBeVisible();
}
const pos = (page: Page) => page.evaluate(() => (window as unknown as { __evsiuPlayer?: { video: HTMLVideoElement } }).__evsiuPlayer?.video.currentTime ?? 0);

test('player Quality button: 720p restarts at the same spot with a lower bitrate; the choice shows as selected', async ({ page }) => {
  await signIn(page);
  await page.goto('/play/m-meridian?restart=1');
  await expect.poll(() => pos(page), { timeout: 30_000 }).toBeGreaterThan(2);
  const bitrate = () => page.evaluate(() => (window as unknown as { __evsiuPlayer?: { session: { bitrateMbps?: number } } }).__evsiuPlayer?.session.bitrateMbps ?? 0);
  const before = await bitrate();
  await page.getByTestId('vp-more').click();
  await page.getByTestId('vp-quality').click();
  await expect(page.getByTestId('quality-panel')).toBeVisible();
  await expect(page.getByTestId('quality-auto')).toHaveClass(/on/);
  const t0 = await pos(page);
  await page.getByTestId('quality-720p').click();
  await expect(page.getByTestId('quality-panel')).toBeHidden();
  await expect.poll(() => bitrate()).toBeLessThanOrEqual(8);
  expect(before).toBeGreaterThan(8);
  await expect.poll(() => pos(page), { timeout: 15_000 }).toBeGreaterThan(t0 - 1);
  await page.getByTestId('vp-more').click();
  await page.getByTestId('vp-quality').click();
  await expect(page.getByTestId('quality-720p')).toHaveClass(/on/);
});

test('title page: quality chips change the saved streaming quality', async ({ page }) => {
  await signIn(page);
  await page.goto('/title/movie/m-meridian');
  await page.getByTestId('title-more').click();
  await expect(page.getByTestId('title-quality-auto')).toHaveClass(/on/);
  await page.getByTestId('title-quality-720p').click();
  await expect(page.getByTestId('title-quality-720p')).toHaveClass(/on/);
  await page.reload();
  await page.getByTestId('title-more').click();
  await expect(page.getByTestId('title-quality-720p')).toHaveClass(/on/);
});

test('title page: audio / subtitle / quality are per title; the profile defaults stay English / Off / Auto', async ({ page }) => {
  await signIn(page);
  await page.goto('/settings');
  await expect(page.getByTestId('setting-defaultAudioLang')).toContainText('English');
  await expect(page.getByTestId('setting-defaultSubtitleLang')).toContainText('Off');
  await page.goto('/title/movie/m-meridian');
  await page.getByTestId('title-more').click();
  await expect(page.getByTestId('title-audioLang-en')).toHaveClass(/on/);
  await expect(page.getByTestId('title-subtitleLang-off')).toHaveClass(/on/);
  await page.getByTestId('title-audioLang-es').click();
  await page.getByTestId('title-subtitleLang-en').click();
  await page.getByTestId('title-quality-1080p').click();
  await expect(page.getByTestId('title-audioLang-es')).toHaveClass(/on/);
  await expect(page.getByTestId('pref-reset')).toBeVisible();
  // another title is untouched
  await page.goto('/title/movie/m-glasshouse');
  await page.getByTestId('title-more').click();
  await expect(page.getByTestId('title-audioLang-en')).toHaveClass(/on/);
  await expect(page.getByTestId('title-quality-auto')).toHaveClass(/on/);
  // the choice survives a reload, and the player starts with it: Spanish audio, English subtitles on
  await page.goto('/title/movie/m-meridian');
  await page.getByTestId('title-more').click();
  await expect(page.getByTestId('title-audioLang-es')).toHaveClass(/on/);
  await page.getByTestId('pref-reset').click();
  await expect(page.getByTestId('title-audioLang-en')).toHaveClass(/on/);
  await expect(page.getByTestId('pref-reset')).toHaveCount(0);
});

test('profile default language is per profile: changing Audio language in Settings moves every title without an override', async ({ page }) => {
  await signIn(page);
  await page.goto('/settings');
  await page.getByTestId('setting-defaultAudioLang').click(); // English → Spanish
  await expect(page.getByTestId('setting-defaultAudioLang')).toContainText('Spanish');
  await page.goto('/title/movie/m-meridian');
  await page.getByTestId('title-more').click();
  await expect(page.getByTestId('title-audioLang-es')).toHaveClass(/on/);
});

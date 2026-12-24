// Round 16: the player's Quality picker (mock): switch at the current position, cap the bitrate, keep the choice.
import { expect, test, type Page } from '@playwright/test';
import { loadFresh } from './support/reload';

async function signIn(page: Page) {
  await loadFresh(page, '/profiles?mockSpeed=6');
  await page.evaluate(() => localStorage.clear());
  await loadFresh(page, '/profiles?mockSpeed=6');
  await page.getByTestId('profile-edison').click();
  await expect(page.getByTestId('home')).toBeVisible();
}
// The player hides its controls when idle; a real user moves the pointer first, so the test does too.
const wake = async (page: Page) => { await page.mouse.move(300, 300); await page.mouse.move(340, 320); };
const pos = (page: Page) => page.evaluate(() => (window as unknown as { __evsiuPlayer?: { video: HTMLVideoElement } }).__evsiuPlayer?.video.currentTime ?? 0);

test('player Quality button: 720p restarts at the same spot with a lower bitrate; the choice shows as selected', async ({ page }) => {
  await signIn(page);
  await page.goto('/play/m-meridian?restart=1');
  await expect.poll(() => pos(page), { timeout: 30_000 }).toBeGreaterThan(2);
  const bitrate = () => page.evaluate(() => (window as unknown as { __evsiuPlayer?: { session: { bitrateMbps?: number } } }).__evsiuPlayer?.session.bitrateMbps ?? 0);
  const before = await bitrate();
  await wake(page);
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
  await wake(page);
  await page.getByTestId('vp-more').click();
  await page.getByTestId('vp-quality').click();
  await expect(page.getByTestId('quality-720p')).toHaveClass(/on/);
});

test('title page: no per-title Quality chips (Auto + the player menu cover it); the "..." menu has the language rows', async ({ page }) => {
  await signIn(page);
  await page.goto('/title/movie/m-meridian');
  await page.getByTestId('title-actions-more').click();
  await expect(page.getByTestId('actions-menu')).toBeVisible();
  await expect(page.getByTestId('title-quality-auto')).toHaveCount(0);
  await expect(page.getByTestId('title-audioLang-orig')).toHaveClass(/on/);
});

test('title page: audio / subtitles are per title; the profile plays everything in its original language', async ({ page }) => {
  await signIn(page);
  await page.goto('/settings/language');
  await expect(page.getByTestId('setting-defaultAudioLang')).toContainText('English');
  await expect(page.getByTestId('setting-originalLanguage')).toContainText('On');
  // the rule decides subtitles while it is on: no separate Subtitles row
  await expect(page.getByTestId('setting-defaultSubtitleLang')).toHaveCount(0);
  await page.goto('/title/movie/m-meridian');
  await page.getByTestId('title-actions-more').click();
  await expect(page.getByTestId('title-audioLang-orig')).toHaveClass(/on/);
  await expect(page.getByTestId('title-subtitleLang-off')).toHaveClass(/on/);
  await page.getByTestId('title-audioLang-es').click();
  await page.getByTestId('title-subtitleLang-en').click();
  await expect(page.getByTestId('title-audioLang-es')).toHaveClass(/on/);
  await expect(page.getByTestId('pref-reset')).toBeVisible();
  // another title is untouched
  await page.goto('/title/movie/m-glasshouse');
  await page.getByTestId('title-actions-more').click();
  await expect(page.getByTestId('title-audioLang-orig')).toHaveClass(/on/);
  // the choice survives a reload
  await page.goto('/title/movie/m-meridian');
  await page.getByTestId('title-actions-more').click();
  await expect(page.getByTestId('title-audioLang-es')).toHaveClass(/on/);
  await page.getByTestId('pref-reset').click();
  await expect(page.getByTestId('title-audioLang-orig')).toHaveClass(/on/);
  await expect(page.getByTestId('pref-reset')).toHaveCount(0);
});

test('with "Play in original language" off, Your language moves every title without an override', async ({ page }) => {
  await signIn(page);
  await page.goto('/settings/language');
  await page.getByTestId('setting-originalLanguage').click(); // On → Off
  await expect(page.getByTestId('setting-originalLanguage')).toContainText('Off');
  await expect(page.getByTestId('setting-defaultSubtitleLang')).toContainText('Off');
  await page.getByTestId('setting-defaultAudioLang').click(); // English → Spanish
  await expect(page.getByTestId('setting-defaultAudioLang')).toContainText('Spanish');
  await page.goto('/title/movie/m-meridian');
  await page.getByTestId('title-actions-more').click();
  await expect(page.getByTestId('title-audioLang-es')).toHaveClass(/on/);
});

test('original language: a Japanese title gets its own audio + subtitles in your language; English audio on it is its own choice', async ({ page }) => {
  await signIn(page);
  await page.goto('/title/movie/m-wren'); // the demo's anime-style title (Japanese, animation)
  await page.getByTestId('title-actions-more').click();
  await expect(page.getByTestId('title-audioLang-orig')).toHaveClass(/on/);
  await expect(page.getByTestId('title-audioLang-orig')).toContainText('Japanese');
  await expect(page.getByTestId('title-subtitleLang-en')).toHaveClass(/on/);
  await expect(page.locator('.tmenu-note')).toContainText(/original language/i);
  await page.getByTestId('title-audioLang-en').click();
  await expect(page.getByTestId('title-audioLang-en')).toHaveClass(/on/);
  await expect(page.getByTestId('title-subtitleLang-off')).toHaveClass(/on/);
  await page.getByTestId('pref-reset').click();
  await expect(page.getByTestId('title-audioLang-orig')).toHaveClass(/on/);
  // an English title: original audio, no subtitles
  await page.goto('/title/movie/m-meridian');
  await page.getByTestId('title-actions-more').click();
  await expect(page.getByTestId('title-audioLang-orig')).toHaveClass(/on/);
  await expect(page.getByTestId('title-subtitleLang-off')).toHaveClass(/on/);
});

test('title menu offers only languages we can get: the file\'s tracks on the NAS, else the original and yours', async ({ page }) => {
  await signIn(page);
  // on the NAS: the file's own languages, nothing more
  await page.goto('/title/movie/m-glasshouse');
  await page.getByTestId('title-actions-more').click();
  await expect(page.getByTestId('pref-audioLang').locator('.tmenu-chip:not(.tmenu-more)')).toHaveCount(3); // English, Spanish, Original
  await expect(page.getByTestId('title-audioLang-fr')).toHaveCount(0);
  // any other language is behind "More": it adds that audio from another copy (14 Dec), so it is never offered as if the file had it
  await expect(page.getByTestId('audio-more')).toBeVisible();
  await expect(page.getByTestId('audio-add-fr')).toHaveCount(0);
  await expect(page.getByTestId('pref-subtitleLang').locator('.tmenu-chip:not(.tmenu-more)')).toHaveCount(3); // Off, English, Spanish
  await expect(page.getByTestId('sub-more')).toBeVisible(); // every other subtitle language is behind "More" (14 Dec)
  // not on the NAS yet: no release has been picked, so only what the fetch aims for (an English original: just English + Original)
  await page.goto('/title/movie/m-ashfall');
  await page.getByTestId('title-actions-more').click();
  await expect(page.getByTestId('pref-audioLang').locator('.tmenu-chip:not(.tmenu-more)')).toHaveCount(2);
  await expect(page.getByTestId('title-audioLang-en')).toBeVisible();
  await expect(page.getByTestId('title-audioLang-es')).toHaveCount(0);
  await expect(page.getByTestId('pref-subtitleLang').locator('.tmenu-chip:not(.tmenu-more)')).toHaveCount(2); // Off, English
});

test('Settings › Streaming quality has the whole ladder, and the line under it follows the choice', async ({ page }) => {
  await signIn(page);
  await page.goto('/settings/playback');
  const row = page.getByTestId('setting-quality');
  await expect(row).toContainText('Auto');
  await expect(page.locator('[data-sk="SETTINGS-Playback"]')).toContainText('Auto plays the best this device handles');
  const seen: string[] = [];
  for (const label of ['Original', '4K', '1440p', '1080p', '720p', '480p', '360p', 'Auto']) {
    await row.click();
    await expect(row).toContainText(label);
    seen.push(label);
  }
  expect(seen).toHaveLength(8);
  // a fixed step says about how much data an hour it uses
  for (const label of ['Original', '4K', '1440p', '1080p', '720p']) {
    await row.click();
    await expect(row).toContainText(label);
  }
  await expect(page.locator('[data-sk="SETTINGS-Playback"]')).toContainText('Up to about 3.6 GB an hour');
});

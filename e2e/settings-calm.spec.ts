// Settings, kept calm: short rows, follow-up rows only when their switch is on, diagnostics behind About > Device details,
// and the Fire TV app's Soundbar audio + Check for updates in a "This TV" group (only when the app advertises them).
import { expect, test, type Page } from '@playwright/test';

const CAPS = JSON.stringify({
  cls: 'generic',
  video: { h264: true, hevc: true, hevcMain10: true, av1: false, vp9: true, maxWidth: 3840, h264Level: 51, hevcLevel: 153 },
  hdr: { hdr10: true, hdr10plus: true, hlg: true, dv: true, dvRequiresFallback: false },
  audio: { aac: true, opus: true, flac: true, ac3: true, eac3: true, eac3Atmos: true, truehd: true, dts: true, maxChannels: 8, dtsHd: true },
  passthrough: true,
  losslessBitstream: true,
  nativeHls: true,
  containers: ['mkv', 'mp4'],
});

async function signIn(page: Page) {
  await page.goto('/profiles?mockSpeed=6');
  await page.evaluate(() => localStorage.clear());
  await page.goto('/profiles?mockSpeed=6');
  await page.getByTestId('profile-edison').click();
  await expect(page.getByTestId('home')).toBeVisible();
}

test('follow-up rows appear only when the switch above them is on; diagnostics stay folded', async ({ page }) => {
  await signIn(page);
  await page.goto('/settings');
  await expect(page.getByTestId('setting-ads')).toContainText('Off');
  await expect(page.getByTestId('setting-adsEvery')).toHaveCount(0);
  await page.getByTestId('setting-ads').click();
  await expect(page.getByTestId('setting-adsEvery')).toBeVisible();
  await expect(page.getByTestId('this-tv')).toHaveCount(0); // a browser has no TV app
  await expect(page.getByTestId('perf-diag')).toHaveCount(0);
  await page.getByTestId('settings-details').click();
  await expect(page.getByTestId('perf-diag')).toBeVisible();
});

test('Fire TV app: This TV shows Soundbar audio and Check for updates through the bridge', async ({ page }) => {
  await page.addInitScript((caps) => {
    const w = window as unknown as Record<string, unknown>;
    const st = { choice: 'auto', fallback: true, set: [] as string[], checks: 0 };
    w.__tv = st;
    w.evsiuNative = {
      capabilities: () => caps,
      play: () => false,
      version: () => '0.1.0-main.57 (57)',
      features: () => 'live:1,sound:1,update:1',
      soundOutput: () => JSON.stringify({ choice: st.choice, fallback: st.choice === 'auto' && st.fallback }),
      setSoundOutput: (c: string) => { st.choice = c; st.fallback = false; st.set.push(c); },
      checkForUpdates: () => { st.checks++; },
    };
  }, CAPS);
  await signIn(page);
  await page.goto('/settings');
  const tv = page.getByTestId('this-tv');
  await expect(tv).toBeVisible();
  const sound = page.getByTestId('setting-sound');
  await expect(sound).toContainText('Auto');
  await expect(sound).toContainText('Dolby Digital 5.1 after stutters');
  await sound.click();
  await expect(sound).toContainText('Best');
  await sound.click();
  await expect(sound).toContainText('Dolby Digital 5.1');
  expect(await page.evaluate(() => (window as unknown as { __tv: { set: string[] } }).__tv.set)).toEqual(['best', 'dd']);
  await expect(page.getByTestId('setting-update')).toContainText('Version 0.1.0-main.57');
  await page.getByTestId('setting-update').click();
  expect(await page.evaluate(() => (window as unknown as { __tv: { checks: number } }).__tv.checks)).toBe(1);
  await expect(page.getByTestId('settings-jump-this-tv')).toBeVisible();
});

test('Fire TV app: a newer build on the server shows Update available at the top of Settings', async ({ page }) => {
  await page.addInitScript((caps) => {
    const w = window as unknown as Record<string, unknown>;
    const st = { checks: 0 };
    w.__tv = st;
    w.evsiuNative = {
      capabilities: () => caps,
      play: () => false,
      version: () => '0.1.0-main.57 (57)',
      features: () => 'live:1,update:1',
      checkForUpdates: () => { st.checks++; },
    };
  }, CAPS);
  await page.route('**/api/app/android/latest', (r) =>
    r.fulfill({ json: { versionCode: 58, versionName: '0.1.0-main.58', package: 'com.evsiu.cinema.tv', sha256: '0'.repeat(64), size: 1, url: '/get/x.apk', minSdk: 25 } }),
  );
  await signIn(page);
  await page.goto('/settings');
  const top = page.getByTestId('setting-update-top');
  await expect(top).toContainText('Update available');
  await expect(top).toContainText('Version 0.1.0-main.58 is ready');
  await expect(page.getByTestId('setting-update')).toContainText('Update available');
  await top.click();
  expect(await page.evaluate(() => (window as unknown as { __tv: { checks: number } }).__tv.checks)).toBe(1);
});

test('Fire TV app: no Update available row when the installed build is the newest', async ({ page }) => {
  await page.addInitScript((caps) => {
    (window as unknown as Record<string, unknown>).evsiuNative = {
      capabilities: () => caps, play: () => false, version: () => '0.1.0-main.58 (58)', features: () => 'update:1', checkForUpdates: () => {},
    };
  }, CAPS);
  await page.route('**/api/app/android/latest', (r) => r.fulfill({ json: { versionCode: 58, versionName: '0.1.0-main.58', package: 'com.evsiu.cinema.tv' } }));
  await signIn(page);
  await page.goto('/settings');
  await expect(page.getByTestId('setting-update')).toContainText('Version 0.1.0-main.58');
  await expect(page.getByTestId('setting-update')).toContainText('Check for updates');
  await expect(page.getByTestId('update-ready')).toHaveCount(0);
});

test('an older TV app without the flags: This TV says where its update lives and goes there', async ({ page }) => {
  await page.addInitScript((caps) => {
    (window as unknown as Record<string, unknown>).evsiuNative = { capabilities: () => caps, play: () => false, version: () => 'old (40)', features: () => 'live:1' };
  }, CAPS);
  await signIn(page);
  await page.goto('/settings');
  await expect(page.getByTestId('settings-page')).toBeVisible();
  await expect(page.getByTestId('setting-sound')).toHaveCount(0);
  const row = page.getByTestId('setting-update');
  await expect(row).toContainText('press Menu');
  await row.click();
  await expect(page).toHaveURL(/\/profiles$/);
});

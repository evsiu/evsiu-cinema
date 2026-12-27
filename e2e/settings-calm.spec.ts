// Settings, kept calm: short rows, follow-up rows only when their switch is on, diagnostics behind About > Device details,
// and the Fire TV app's Soundbar audio + Check for updates in a "This TV" group (only when the app advertises them).
import { expect, test, type Page } from '@playwright/test';
import './support/dpadCrawl'; // the __evsiuNav type
import { pickSetting } from './support/settings';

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
  await page.goto('/settings/ads');
  await expect(page.getByTestId('setting-ads')).toContainText('Off');
  await expect(page.getByTestId('setting-adsEvery')).toHaveCount(0);
  await page.getByTestId('setting-ads').click();
  await expect(page.getByTestId('setting-adsEvery')).toBeVisible();
  await expect(page.getByTestId('settings-nav-this-tv')).toHaveCount(0); // a browser has no TV app
  await page.getByTestId('settings-nav-about').click();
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
      version: () => '0.18.8-57 (57)',
      features: () => 'live:1,sound:1,update:1',
      soundOutput: () => JSON.stringify({ choice: st.choice, fallback: st.choice === 'auto' && st.fallback }),
      setSoundOutput: (c: string) => { st.choice = c; st.fallback = false; st.set.push(c); },
      checkForUpdates: () => { st.checks++; },
    };
  }, CAPS);
  await signIn(page);
  await page.goto('/settings/this-tv');
  const tv = page.getByTestId('this-tv');
  await expect(tv).toBeVisible();
  const sound = page.getByTestId('setting-sound');
  await expect(sound).toContainText('Auto');
  await expect(sound).toContainText('Dolby Digital 5.1 after stutters');
  await pickSetting(page, 'sound', 'Best');
  await pickSetting(page, 'sound', 'Dolby Digital 5.1');
  expect(await page.evaluate(() => (window as unknown as { __tv: { set: string[] } }).__tv.set)).toEqual(['best', 'dd']);
  await expect(page.getByTestId('setting-update')).toContainText('Version 0.18.8');
  await page.getByTestId('setting-update').click();
  expect(await page.evaluate(() => (window as unknown as { __tv: { checks: number } }).__tv.checks)).toBe(1);
  await expect(page.getByTestId('settings-nav-this-tv')).toBeVisible();
});

test('Fire TV app: a newer build on the server shows Update available at the top of Settings', async ({ page }) => {
  await page.addInitScript((caps) => {
    const w = window as unknown as Record<string, unknown>;
    const st = { checks: 0 };
    w.__tv = st;
    w.evsiuNative = {
      capabilities: () => caps,
      play: () => false,
      version: () => '0.18.8-57 (57)',
      features: () => 'live:1,update:1',
      checkForUpdates: () => { st.checks++; },
    };
  }, CAPS);
  await page.route('**/api/app/android/latest', (r) =>
    r.fulfill({ json: { versionCode: 58, versionName: '0.18.9', package: 'com.evsiu.cinema.tv', sha256: '0'.repeat(64), size: 1, url: '/get/x.apk', minSdk: 25 } }),
  );
  await signIn(page);
  await page.goto('/settings/this-tv');
  const top = page.getByTestId('setting-update-top');
  await expect(top).toContainText('Update available');
  await expect(top).toContainText('Version 0.18.9 is ready');
  await expect(page.getByTestId('setting-update')).toContainText('Update available');
  await top.click();
  expect(await page.evaluate(() => (window as unknown as { __tv: { checks: number } }).__tv.checks)).toBe(1);
});

test('Fire TV app: no Update available row when the installed build is the newest', async ({ page }) => {
  await page.addInitScript((caps) => {
    (window as unknown as Record<string, unknown>).evsiuNative = {
      capabilities: () => caps, play: () => false, version: () => '0.18.8 (58)', features: () => 'update:1', checkForUpdates: () => {},
    };
  }, CAPS);
  await page.route('**/api/app/android/latest', (r) => r.fulfill({ json: { versionCode: 58, versionName: '0.18.8', package: 'com.evsiu.cinema.tv' } }));
  await signIn(page);
  await page.goto('/settings/this-tv');
  await expect(page.getByTestId('setting-update')).toContainText('Version 0.18.8');
  await expect(page.getByTestId('setting-update')).toContainText('Check for updates');
  await expect(page.getByTestId('update-ready')).toHaveCount(0);
});

test('Fire TV app: a build between two releases is offered without a number, the version stays the shared one', async ({ page }) => {
  await page.addInitScript((caps) => {
    (window as unknown as Record<string, unknown>).evsiuNative = {
      capabilities: () => caps, play: () => false, version: () => '0.18.8 (58)', features: () => 'update:1', checkForUpdates: () => {},
    };
  }, CAPS);
  await page.route('**/api/app/android/latest', (r) => r.fulfill({ json: { versionCode: 61, versionName: '0.18.8-61', package: 'com.evsiu.cinema.tv' } }));
  await signIn(page);
  await page.goto('/settings/this-tv');
  await expect(page.getByTestId('setting-update')).toContainText('Update available');
  await expect(page.getByTestId('setting-update')).toContainText('A newer build is ready');
  await expect(page.getByTestId('setting-update')).not.toContainText('-61');
});

test('an older TV app without the flags: This TV says where its update lives and goes there', async ({ page }) => {
  await page.addInitScript((caps) => {
    (window as unknown as Record<string, unknown>).evsiuNative = { capabilities: () => caps, play: () => false, version: () => 'old (40)', features: () => 'live:1' };
  }, CAPS);
  await signIn(page);
  await page.goto('/settings/this-tv');
  await expect(page.getByTestId('settings-page')).toBeVisible();
  await expect(page.getByTestId('setting-sound')).toHaveCount(0);
  const row = page.getByTestId('setting-update');
  await expect(row).toContainText('press Menu');
  await row.click();
  await expect(page).toHaveURL(/\/profiles$/);
});

test('Settings opens in categories: a side list beside one category on a wide screen, every category reachable', async ({ page }) => {
  await signIn(page);
  await page.goto('/settings');
  await expect(page.getByTestId('settings-page')).toHaveAttribute('data-layout', 'split');
  await expect(page.getByTestId('settings-pane-profile')).toBeVisible();
  // every category opens its own pane, and the list never stacks Back entries
  const before = await page.evaluate(() => history.length);
  for (const id of ['playback', 'language', 'appearance', 'sports', 'ads', 'downloads', 'remote', 'together', 'family', 'install', 'stats', 'server', 'about']) {
    await page.getByTestId(`settings-nav-${id}`).click();
    await expect(page.getByTestId(`settings-pane-${id}`)).toBeVisible();
    await expect(page).toHaveURL(new RegExp(`/settings/${id}$`));
  }
  expect(await page.evaluate(() => history.length)).toBe(before);
  // old in-page anchors open the category that holds them
  await page.goto('/settings#notifications');
  await expect(page).toHaveURL(/\/settings\/notifications$/);
});

test('phone: Settings is a short list, each category opens its own page and Back returns to the list', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await signIn(page);
  await page.goto('/settings');
  await expect(page.getByTestId('settings-page')).toHaveAttribute('data-layout', 'list');
  await expect(page.getByTestId('change-picture')).toBeVisible();
  await page.getByTestId('settings-nav-playback').click();
  await expect(page).toHaveURL(/\/settings\/playback$/);
  await expect(page.getByTestId('setting-quality')).toBeVisible();
  await page.goBack();
  await expect(page.getByTestId('settings-page')).toHaveAttribute('data-layout', 'list');
});

test('Install the app: short steps for every device, with this server’s own address', async ({ page }) => {
  await signIn(page);
  await page.goto('/settings/install');
  const steps = page.getByTestId('install-steps');
  await expect(steps).toHaveAttribute('data-device', 'computer');
  const origin = new URL(page.url()).origin;
  for (const d of ['firetv', 'googletv', 'iphone', 'android', 'computer', 'lg', 'samsung', 'appletv', 'other']) {
    await page.getByTestId(`install-${d}`).click();
    await expect(steps).toHaveAttribute('data-device', d);
    const n = await steps.locator('li').count();
    expect(n, d).toBeGreaterThanOrEqual(2);
    expect(n, d).toBeLessThanOrEqual(5);
  }
  await page.getByTestId('install-firetv').click();
  await expect(steps).toContainText(`${origin}/get/firetv`);
  await page.getByTestId('install-googletv').click();
  await expect(steps).toContainText(`${origin}/get/googletv`);
});

test('TV remote: Right enters the open category, Left from its rows returns to it, Down stays in its column', async ({ page }) => {
  await signIn(page);
  await page.goto('/settings/install?layout=tv');
  const focused = () => page.evaluate(() => document.querySelector('.is-focused')?.getAttribute('data-testid') ?? '');
  await expect.poll(focused).toBe('settings-nav-install');
  await page.keyboard.press('ArrowRight');
  await expect.poll(focused).toBe('install-firetv');
  await page.keyboard.press('ArrowRight');
  await expect.poll(focused).toBe('install-googletv');
  await page.keyboard.press('ArrowLeft');
  await expect.poll(focused).toBe('install-firetv');
  await page.keyboard.press('ArrowLeft');
  await expect.poll(focused).toBe('settings-nav-install');
  for (let i = 0; i < 12 && (await focused()) !== 'settings-nav-language'; i++) {
    await page.keyboard.press('ArrowUp');
    await page.waitForTimeout(150);
  }
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(/\/settings\/language/);
  await expect(page.getByTestId('setting-defaultAudioLang')).toBeVisible(); // the pane's rows load lazily; Right waits for them
  await page.keyboard.press('ArrowRight');
  await expect.poll(focused).toBe('setting-defaultAudioLang');
  for (let i = 0; i < 8; i++) await page.keyboard.press('ArrowDown');
  await expect.poll(focused).toMatch(/^setting-/);
  await page.keyboard.press('ArrowLeft');
  await expect.poll(focused).toBe('settings-nav-language');
});

// 22 Dec 2026 (Edison, Zidoo): only the first group of a page could be reached; Down into the second one was swallowed because the side list sat level with it
for (const ids of [['notifications', 'playback', 'appearance', 'family'], ['install', 'stats', 'server', 'about']]) {
  test(`TV remote: every control of ${ids.join(', ')} is reached with the arrows alone, and Up leads back to the top bar`, async ({ page }) => {
    test.setTimeout(180_000); // hundreds of presses: 72 to 78 s of the usual 90 on Firefox in CI, so a slower machine ran out of time
    await signIn(page);
    const key = () => page.evaluate(() => document.querySelector('.is-focused')?.getAttribute('data-fk') ?? '');
    const press = async (k: string) => {
      const from = await key();
      const to = await page.evaluate((d) => window.__evsiuNav.nextFocusKey(window.__evsiuNav.getCurrentFocusKey()!, d as 'left'), k.replace('Arrow', '').toLowerCase());
      await page.keyboard.press(k);
      await page.waitForTimeout(130);
      // a slow machine moves later than that: read too early, every press after it was judged by the step before (WebKit in CI, 27 Dec 2026)
      if (to && to !== from) await expect.poll(key, { timeout: 5_000, intervals: [30] }).not.toBe(from).catch(() => undefined);
      return key();
    };
    for (const id of ids) {
      await page.goto(`/settings/${id}?layout=tv&fx=off`);
      const pane = page.getByTestId(`settings-pane-${id}`);
      await expect(pane.locator('[data-fk]').first()).toBeVisible();
      await expect.poll(key).toBe(`SET-nav-${id}`);
      await page.waitForTimeout(700); // the lazy groups (storage, sharing) are in
      const inPane = () => pane.locator('[data-fk]:not([data-nofocus])').evaluateAll((els) => els.map((e) => e.getAttribute('data-fk') ?? ''));
      const all = await inPane();
      const seen = new Set<string>();
      let cur = await press('ArrowRight');
      for (let row = 0; row < 40; row++) {
        // the whole row, both ways, then the next one
        for (const dir of ['ArrowRight', 'ArrowLeft']) {
          for (let i = 0; i < 9; i++) {
            seen.add(cur);
            const left = dir === 'ArrowLeft' && (await page.evaluate(() => window.__evsiuNav.nextFocusKey(window.__evsiuNav.getCurrentFocusKey()!, 'left')));
            if (dir === 'ArrowLeft' && (!left || !all.includes(left))) break; // the next Left goes to the side list
            const next = await press(dir);
            if (next === cur) break;
            cur = next;
          }
        }
        const next = await press('ArrowDown');
        if (next === cur) break;
        cur = next;
      }
      expect(all.filter((k) => !seen.has(k)), id).toEqual([]);
      for (let i = 0; i < 40 && all.includes(cur); i++) cur = await press('ArrowUp');
      expect(await page.evaluate(() => !!document.querySelector('.tabbar-wrap .is-focused')), id).toBe(true);
    }
  });
}

test('TV remote: Right on another category opens it and goes in; the whole list stays on screen; a long text scrolls', async ({ page }) => {
  await signIn(page);
  await page.goto('/settings/playback?layout=tv&fx=off');
  const key = () => page.evaluate(() => document.querySelector('.is-focused')?.getAttribute('data-fk') ?? '');
  await expect.poll(key).toBe('SET-nav-playback');
  await page.keyboard.press('ArrowDown');
  await expect.poll(key).toBe('SET-nav-language');
  await page.keyboard.press('ArrowRight');
  await expect(page).toHaveURL(/\/settings\/language/);
  await expect.poll(key).toBe('SET-defaultAudioLang');
  await page.keyboard.press('ArrowLeft');
  await expect.poll(key).toBe('SET-nav-language');
  for (let i = 0; i < 25 && (await key()) !== 'SET-nav-about'; i++) {
    await page.keyboard.press('ArrowDown');
    await page.waitForTimeout(130);
  }
  await expect(page.getByTestId('settings-nav-about')).toBeInViewport({ ratio: 1 });
  // device details: more text than fits under the last control is still read with Down
  await page.keyboard.press('ArrowRight');
  await expect.poll(key).toBe('SET-details');
  await page.setViewportSize({ width: 1920, height: 520 });
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('perf-diag')).toBeVisible();
  for (let i = 0; i < 8; i++) {
    await page.keyboard.press('ArrowDown');
    await page.waitForTimeout(150);
  }
  await expect(page.getByTestId('weather-credits')).toBeInViewport();
  // Down at the very end stays there: it does not jump up into the top bar
  await expect.poll(key).not.toMatch(/^TAB-/);
});

test('TV remote: a Setup field is a stop, OK puts the cursor in it and Down leaves it', async ({ page }) => {
  await signIn(page);
  await page.goto('/settings/setup?layout=tv&fx=off');
  await page.getByTestId('setup-open-jellyfin').click();
  const field = page.locator('[data-testid="setup-form-jellyfin"] .field-row');
  await expect(field.first()).toBeVisible();
  await page.keyboard.press('ArrowDown');
  await expect(field.first()).toHaveClass(/is-focused/);
  await page.keyboard.press('Enter');
  await expect(field.first().locator('input')).toBeFocused();
  await page.keyboard.type('abc');
  await expect(field.first().locator('input')).toHaveValue('abc');
  await page.keyboard.press('ArrowDown');
  await expect(field.first()).not.toHaveClass(/is-focused/);
});

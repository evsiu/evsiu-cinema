// Live tile previews on every device class (docs/live-previews.md): the decoder budget per device, the playback engine per browser family,
// stills when a device cannot / should not play, and the mini player keeping its decoder. The mock plays a looping reel through the same
// PreviewVideo / budget / policy code the real channels use; device families are emulated with UA overrides and init-script stubs.
import { expect, test, type Browser, type BrowserContextOptions, type Page } from '@playwright/test';

const UA = {
  iphone: 'Mozilla/5.0 (iPhone; CPU iPhone OS 16_4 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/16.4 Mobile/15E148 Safari/604.1',
  pixel: 'Mozilla/5.0 (Linux; Android 14; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Mobile Safari/537.36',
  fireTv: 'Mozilla/5.0 (Linux; Android 9; AFTMM Build/PS7233; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/85.0.4183.126 Mobile Safari/537.36',
  tizen: 'Mozilla/5.0 (SMART-TV; LINUX; Tizen 6.5) AppleWebKit/537.36 (KHTML, like Gecko) 85.0.4183.93/6.5 TV Safari/537.36',
  webos: 'Mozilla/5.0 (Web0S; Linux/SmartTV) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/87.0.4280.88 Safari/537.36 WebAppManager',
};
/** Safari before 17.1 on iPhone: no MediaSource at all, the browser's own HLS player */
const NO_MSE_NATIVE_HLS = () => {
  const w = window as unknown as Record<string, unknown>;
  delete w.MediaSource;
  delete w.ManagedMediaSource;
  delete w.WebKitMediaSource;
  const real = HTMLMediaElement.prototype.canPlayType;
  HTMLMediaElement.prototype.canPlayType = function (t: string) { return /mpegurl/i.test(t) ? 'maybe' : real.call(this, t); };
};
const NO_ENGINE = () => {
  const w = window as unknown as Record<string, unknown>;
  delete w.MediaSource;
  delete w.ManagedMediaSource;
  const real = HTMLMediaElement.prototype.canPlayType;
  HTMLMediaElement.prototype.canPlayType = function (t: string) { return /mpegurl/i.test(t) ? '' : real.call(this, t); };
};
/** iPhone Safari without MSE whose muted autoplay is refused (Low Power Mode) */
const NATIVE_HLS_PLAY_REFUSED = () => {
  const w = window as unknown as Record<string, unknown>;
  delete w.MediaSource;
  delete w.ManagedMediaSource;
  const real = HTMLMediaElement.prototype.canPlayType;
  HTMLMediaElement.prototype.canPlayType = function (t: string) { return /mpegurl/i.test(t) ? 'maybe' : real.call(this, t); };
  HTMLMediaElement.prototype.play = function () { return Promise.reject(new DOMException('refused', 'NotAllowedError')); };
};

async function ready(browser: Browser, opts: BrowserContextOptions, init?: () => void): Promise<Page> {
  const ctx = await browser.newContext({ serviceWorkers: 'block', ...opts });
  if (init) await ctx.addInitScript(init);
  const page = await ctx.newPage();
  await page.goto('/profiles?mockSpeed=6');
  await page.evaluate(() => localStorage.clear());
  await page.goto('/profiles?mockSpeed=6');
  await page.getByTestId('profile-edison').click();
  await expect(page.getByTestId('home')).toBeVisible();
  return page;
}
/** star four channels so the Live page shows its "Live now" strip */
async function starChannels(page: Page, n = 4) {
  // guide rows show only a small star mark now (calm guide); starring lives on the Channels tab tiles. With the browser's layout: on a TV a
  // tile shows its star only once it is a favourite (a remote holds OK for it), so the TV tests star here and open the TV's page after it
  await page.goto('/live?layout=web');
  await page.getByTestId('live-tab-channels').click();
  await page.waitForSelector('.channel-tile .ch-star');
  for (let i = 0; i < n; i++) {
    const s = page.locator('.channel-tile .ch-star:not(.on)').first();
    // centred, not just "in view": on a phone the bottom tab bar covers the last rows, and a tap there would open Movies
    await s.evaluate((e) => e.scrollIntoView({ block: 'center' }));
    await s.click();
    await expect(page.locator('.channel-tile .ch-star.on')).toHaveCount(i + 1);
  }
  // Live opens again where it was left, and nothing streams while the strip is off the screen: leave it at the top (Playwright scrolls further
  // down by itself when a star can't be tapped yet)
  await page.evaluate(() => window.scrollTo(0, 0));
  await expect.poll(() => page.evaluate(() => Math.round(window.scrollY))).toBe(0);
}
const strip = (page: Page) => page.getByTestId('live-preview-strip');
const vids = (page: Page, root = '[data-testid=live-preview-strip]') => page.locator(`${root} video.lps-video`);

test.describe('Live strip per device', () => {
  test('desktop: up to 4 tiles stream, a painted frame fades the picture in over the logo', async ({ browser }) => {
    const page = await ready(browser, { viewport: { width: 1920, height: 1080 } });
    await starChannels(page);
    await page.goto('/live');
    await expect(strip(page)).toHaveAttribute('data-preview', 'stream');
    await expect(strip(page)).toHaveAttribute('data-device', 'desktop');
    await expect.poll(() => vids(page).count(), { timeout: 15_000 }).toBeGreaterThan(0);
    expect(await vids(page).count()).toBeLessThanOrEqual(4);
    await expect(page.locator('[data-testid=live-preview-strip] video.lps-video.on').first()).toBeVisible({ timeout: 15_000 });
    // the tile is muted + inline, with the attributes Safari reads
    const a = await vids(page).first().evaluate((v: HTMLVideoElement) => ({ muted: v.muted, attr: v.hasAttribute('muted'), inline: v.hasAttribute('playsinline'), pip: v.disablePictureInPicture }));
    expect(a).toEqual({ muted: true, attr: true, inline: true, pip: true });
    await page.context().close();
  });

  test('hovering a tile moves the decoder to it (viewport devices)', async ({ browser }) => {
    const page = await ready(browser, { viewport: { width: 1920, height: 1080 } });
    await starChannels(page, 6);
    await page.goto('/live');
    await expect.poll(() => vids(page).count(), { timeout: 15_000 }).toBeGreaterThan(0);
    const tiles = page.locator('.lps-tile');
    const last = tiles.nth((await tiles.count()) - 1);
    await last.scrollIntoViewIfNeeded();
    // a hover is a pointer that rests on the tile: keep it there (small moves inside the tile) until the decoder arrives.
    // The tile is measured on every move: on a 1080p window the page opens scrolled to the guide (its initial focus), and when that
    // lands after the strip has drawn, a box read once beforehand points at the guide instead of the tile.
    let n = 0;
    await expect.poll(async () => {
      await last.scrollIntoViewIfNeeded();
      const box = (await last.boundingBox())!;
      await page.mouse.move(box.x + 20 + (n % 2) * 20, box.y + 20 + (n++ % 2) * 10);
      return last.locator('video.lps-video').count();
    }, { timeout: 15_000, intervals: [500] }).toBe(1);
    expect(await vids(page).count()).toBeLessThanOrEqual(4);
    await page.context().close();
  });

  test('Fire TV (layout-tv, WebView UA): exactly ONE decoder, the focused tile', async ({ browser }) => {
    const page = await ready(browser, { viewport: { width: 1920, height: 1080 }, userAgent: UA.fireTv });
    await starChannels(page);
    await page.goto('/live?layout=tv');
    await expect(strip(page)).toHaveAttribute('data-device', 'fire-tv');
    await expect.poll(() => vids(page).count(), { timeout: 15_000 }).toBe(1);
    await page.waitForTimeout(1500);
    expect(await vids(page).count()).toBe(1);
    await page.context().close();
  });

  // webOS names Chrome: hls.js on MSE. Tizen's UA names Safari but not Chrome, so it takes the browser's own HLS player where the
  // browser has one, like the player does (shared/live/previewDevice.ts previewEngine, tests/unit/preview-device.test.ts). Whether this
  // Chromium answers canPlayType for HLS depends on its version (142+ does), so the expected Tizen engine follows the browser under test.
  test('Tizen and webOS: one decoder each, on the player\'s engine', async ({ browser }) => {
    for (const [ua, device, tizen] of [[UA.tizen, 'tizen', true], [UA.webos, 'webos', false]] as const) {
      const page = await ready(browser, { viewport: { width: 1920, height: 1080 }, userAgent: ua });
      const nativeHls = await page.evaluate(() => !!document.createElement('video').canPlayType('application/vnd.apple.mpegurl'));
      const engine = tizen && nativeHls ? 'native' : 'hlsjs';
      await starChannels(page);
      await page.goto('/live?layout=tv');
      await expect(strip(page)).toHaveAttribute('data-device', device);
      await expect(strip(page)).toHaveAttribute('data-engine', engine);
      await expect.poll(() => vids(page).count(), { timeout: 15_000 }).toBe(1);
      await page.context().close();
    }
  });

  test('phone (touch, narrow): at most 2 decoders', async ({ browser }) => {
    const page = await ready(browser, { viewport: { width: 390, height: 844 }, userAgent: UA.pixel, hasTouch: true, isMobile: true });
    await starChannels(page);
    await page.goto('/live');
    await expect(strip(page)).toHaveAttribute('data-device', 'android-phone');
    await expect.poll(() => vids(page).count(), { timeout: 15_000 }).toBeGreaterThan(0);
    await page.waitForTimeout(1500);
    expect(await vids(page).count()).toBeLessThanOrEqual(2);
    await page.context().close();
  });

  test('iPhone on Safari without MSE: native HLS engine, tiles still stream', async ({ browser }) => {
    const page = await ready(browser, { viewport: { width: 390, height: 844 }, userAgent: UA.iphone, hasTouch: true, isMobile: true }, NO_MSE_NATIVE_HLS);
    await starChannels(page);
    await page.goto('/live');
    await expect(strip(page)).toHaveAttribute('data-device', 'iphone');
    await expect(strip(page)).toHaveAttribute('data-engine', 'native');
    await expect(strip(page)).toHaveAttribute('data-preview', 'stream');
    await expect.poll(() => vids(page).count(), { timeout: 15_000 }).toBeGreaterThan(0);
    await page.context().close();
  });

  test('a browser with no HLS engine keeps stills: no <video> at all, the channel logos stay', async ({ browser }) => {
    const page = await ready(browser, { viewport: { width: 1280, height: 800 } }, NO_ENGINE);
    await starChannels(page);
    await page.goto('/live');
    await expect(strip(page)).toHaveAttribute('data-preview', 'still:no-playback-engine');
    await page.waitForTimeout(1500);
    expect(await vids(page).count()).toBe(0);
    await expect(page.locator('.lps-tile .chlogo').first()).toBeVisible();
    await page.context().close();
  });

  test('reduced motion keeps stills', async ({ browser }) => {
    const page = await ready(browser, { viewport: { width: 1280, height: 800 }, reducedMotion: 'reduce' });
    await starChannels(page);
    await page.goto('/live');
    await expect(strip(page)).toHaveAttribute('data-preview', 'still:reduced-motion');
    expect(await vids(page).count()).toBe(0);
    await page.context().close();
  });

  test('a refused muted play (iOS Low Power Mode) drops every tile to its still and stops retrying', async ({ browser }) => {
    const page = await ready(browser, { viewport: { width: 390, height: 844 }, userAgent: UA.iphone, hasTouch: true, isMobile: true }, NATIVE_HLS_PLAY_REFUSED);
    await starChannels(page);
    await page.goto('/live');
    await expect(strip(page)).toHaveAttribute('data-preview', 'still:autoplay-blocked', { timeout: 15_000 });
    await expect.poll(() => vids(page).count()).toBe(0);
    await page.context().close();
  });
});

test.describe('Sports hub surfaces share one budget', () => {
  test('TV: the Watch stage and the time rail never decode two at once', async ({ browser }) => {
    const page = await ready(browser, { viewport: { width: 1920, height: 1080 }, userAgent: UA.fireTv });
    await page.addInitScript(() => { try { sessionStorage.setItem('evsiu.sports.view', 'watch'); } catch { /* none */ } }); // the hub opens on Home
    await page.goto('/sports?layout=tv');
    await expect(page.getByTestId('sports-stage')).toBeVisible();
    await expect.poll(() => page.locator('video.lps-video').count(), { timeout: 15_000 }).toBeGreaterThan(0);
    // focus the rail's first live tile with the D-pad's own call: it takes the single slot, the stage gives it up
    await page.locator('.tl-tile.k-live').first().scrollIntoViewIfNeeded();
    await page.locator('.tl-tile.k-live').first().click({ force: true, trial: true });
    for (let i = 0; i < 6; i++) {
      await page.waitForTimeout(500);
      expect(await page.locator('video.lps-video').count()).toBeLessThanOrEqual(1);
    }
    await page.context().close();
  });

  test('desktop hub: stage + rail together stay inside 4', async ({ browser }) => {
    const page = await ready(browser, { viewport: { width: 1920, height: 1080 } });
    await page.addInitScript(() => { try { sessionStorage.setItem('evsiu.sports.view', 'watch'); } catch { /* none */ } }); // the hub opens on Home
    await page.goto('/sports');
    await expect.poll(() => page.locator('video.lps-video').count(), { timeout: 15_000 }).toBeGreaterThan(0);
    await page.locator('.tl-rail').first().scrollIntoViewIfNeeded();
    await page.waitForTimeout(4000);
    expect(await page.locator('video.lps-video').count()).toBeLessThanOrEqual(4);
    await page.context().close();
  });
});

test('a docked mini player keeps its decoder: a narrow window keeps stills, a wide one gets at most 2', async ({ browser }) => {
  const page = await ready(browser, { viewport: { width: 700, height: 1000 } });
  await page.goto('/search');
  await expect(page.getByTestId('search-page')).toBeVisible(); // a Search page still mounting writes its own URL over the push below
  await page.evaluate(() => { history.pushState({}, '', '/play/s-orbit?episode=s-orbit-s2e6&restart=1'); window.dispatchEvent(new PopStateEvent('popstate')); });
  await expect.poll(() => page.evaluate(() => document.querySelector('video')?.currentTime ?? 0), { timeout: 20_000 }).toBeGreaterThan(0.5);
  await page.goBack();
  await expect(page.getByTestId('mini-player')).toBeVisible();
  await expect(page.locator('html')).toHaveAttribute('data-mini-player', '');
  await page.evaluate(() => { sessionStorage.setItem('evsiu.sports.view', 'watch'); history.pushState({}, '', '/sports'); window.dispatchEvent(new PopStateEvent('popstate')); });
  await expect(page.getByTestId('sports-stage')).toHaveAttribute('data-preview', 'still:main-player', { timeout: 10_000 });
  expect(await page.locator('video.lps-video').count()).toBe(0);
  await page.context().close();
});

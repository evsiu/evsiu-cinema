// Sports ads: a sports channel's own marked break is covered with the broadcast-style parts (stinger, corner icon, banner row, L-bar squeeze-back),
// a non-sports channel keeps the plain cover, and the channel's picture is restored the moment the break ends.
import { expect, test, type Page } from '@playwright/test';

async function signIn(page: Page) {
  await page.goto('/profiles?mockSpeed=6');
  await page.evaluate(() => localStorage.clear());
  await page.goto('/profiles?mockSpeed=6');
  await page.getByTestId('profile-edison').click();
  await expect(page.getByTestId('home')).toBeVisible();
}

/** the mock channel stream carries a break: CUE-OUT (24 s) before segment 1, CUE-IN before segment 7 */
async function markBreak(page: Page) {
  await page.route(/reel\.m3u8/, async (route) => {
    const res = await route.fetch();
    const body = (await res.text())
      .replace(/(#EXTINF:[\d.]+,\n)(reel_001\.(?:ts|m4s))/, '#EXT-X-CUE-OUT:DURATION=24\n$1$2')
      .replace(/(#EXTINF:[\d.]+,\n)(reel_007\.(?:ts|m4s))/, '#EXT-X-CUE-IN\n$1$2');
    // (a Chromium without H.264, like the CI runner's, plays the VP9 fMP4 reel: .m4s segments)
    await route.fulfill({ response: res, body });
  });
}

/** the break cover appears; on a timeout the failure says where the player was (CI runs can't hand back traces) */
async function breakShows(page: Page) {
  try {
    await expect(page.getByTestId('ad-break')).toBeVisible({ timeout: 30_000 });
  } catch (e) {
    const st = await page.evaluate(() => {
      const v = document.querySelector('video');
      return { url: location.pathname + location.search, ads: localStorage.getItem('evsiu.mockLiveHls'), t: v?.currentTime, paused: v?.paused, src: v?.currentSrc?.slice(0, 80), ids: [...document.querySelectorAll('[data-testid]')].map((x) => x.getAttribute('data-testid')).filter((x) => /ad|break|sa-|vp-/.test(x ?? '')).slice(0, 20) };
    }).catch(() => null);
    throw new Error(`no ad-break cover: ${JSON.stringify(st)}\n${String(e)}`);
  }
}

async function tune(page: Page, name: string) {
  await page.evaluate(() => localStorage.setItem('evsiu.mockLiveHls', '1')); // mock live channels play the HLS reel (so the cues below reach the player)
  await page.goto('/settings/ads');
  await page.getByTestId('setting-ads').click();
  await expect(page.getByTestId('setting-ads')).toContainText('On'); // a click before the page settled can be lost on a slow runner
  await page.waitForTimeout(800); // the debounced save (600 ms)
  await page.goto('/live/channels');
  await page.locator('.channel-tile', { hasText: name }).first().click();
  await expect.poll(() => page.getByTestId('video').evaluate((v: HTMLVideoElement) => !v.paused && v.currentTime > 0), { timeout: 20_000 }).toBe(true);
}

test('sports channel: the marked break gets the L-bar, banner row, icon and stinger; the picture is back at once when it ends', async ({ page }) => {
  await signIn(page);
  await markBreak(page);
  await tune(page, 'Racing Live');
  await breakShows(page);
  const layer = page.getByTestId('sa-layer');
  await expect(layer).toBeVisible();
  // a 24 s break is timeout class: the channel is squeezed back and the ad fills the two edges left over
  await expect(layer).toHaveAttribute('data-layout', 'lbar');
  await expect(page.getByTestId('sa-banner')).toBeVisible();
  await expect(page.getByTestId('sa-bug')).toBeVisible();
  const t = await page.getByTestId('video').evaluate((v: HTMLVideoElement) => v.style.transform);
  expect(t).toMatch(/scale\(0\.[67]/);
  // the corner icon and the banner never overlap the squeezed picture
  // (the squeeze eases in over 300 ms: poll until the picture has settled in its corner, then nothing of ours may overlap it)
  await expect.poll(async () => {
    const m = (await page.getByTestId('video').boundingBox())!;
    for (const id of ['sa-banner', 'sa-bug']) {
      const b = (await page.getByTestId(id).boundingBox())!;
      if (!(b.y + b.height <= m.y + 1 || b.y >= m.y + m.height - 1 || b.x >= m.x + m.width - 1 || b.x + b.width <= m.x + 1)) return false;
    }
    return m.width < 1500;
  }, { timeout: 5000 }).toBe(true);
  await page.screenshot({ path: 'test-results/shots/sports-ads-lbar.png' });
  // the break ends with the channel's CUE-IN: gone at once, the picture un-squeezed
  await expect(page.getByTestId('ad-break')).toHaveCount(0, { timeout: 40_000 });
  expect(await page.getByTestId('video').evaluate((v: HTMLVideoElement) => v.style.transform)).not.toMatch(/scale/);
});

test('non-sports channel: the same break keeps the plain cover, no sports parts', async ({ page }) => {
  await signIn(page);
  await markBreak(page);
  await tune(page, 'Kids Hour');
  await breakShows(page);
  await expect(page.getByTestId('sa-layer')).toHaveCount(0);
});

// Your ads under stress: a folder with broken files, a channel that opens and closes breaks in quick succession, and the Settings
// library (add a video, preview it as it plays, rename, remove). Mock source: the demo ad is a 12 s VP9 WebM.
import { expect, test, type Page } from '@playwright/test';
import { focusedId, press } from './support/dpad';

async function signIn(page: Page) {
  await page.goto('/profiles?mockSpeed=6');
  await page.evaluate(() => localStorage.clear());
  await page.goto('/profiles?mockSpeed=6');
  await page.getByTestId('profile-edison').click();
  await expect(page.getByTestId('home')).toBeVisible();
}
async function adsOn(page: Page) {
  await page.goto('/settings/ads');
  await page.getByTestId('setting-ads').click();
  await expect(page.getByTestId('setting-ads')).toContainText('On');
  await page.waitForTimeout(800); // the debounced save
}

test('a folder with broken files: the good ad plays; an all-broken folder never holds the title back', async ({ page }) => {
  await signIn(page);
  await adsOn(page);
  await page.evaluate(() => localStorage.setItem('evsiu.mockAds', JSON.stringify([
    { id: 'gone', name: 'Gone', url: '/media/missing-ad.webm' },
    { id: 'demo', name: 'Demo ad', url: '/media/demo-ad.webm', type: 'video/webm', durSec: 12 },
    // a type this browser rules out: never even tried
    { id: 'mov', name: 'Mov', url: '/media/none.mov', type: 'video/mp4', codecs: 'hvc1.2.4.L153.B0, ec-3' },
  ])));
  await page.goto('/play/m-glasshouse?restart=1');
  await expect(page.getByTestId('ad-break')).toBeVisible({ timeout: 20_000 });
  // whichever came first, the break ends up on the playable ad and counts down (never a 0:00 flash)
  await expect(page.getByTestId('ad-counter')).toHaveText(/^Ad( · 0:(0\d|1[0-2]))?$/);
  await expect.poll(() => page.getByTestId('ad-video').evaluate((v: HTMLVideoElement) => v.currentSrc), { timeout: 15_000 }).toContain('demo-ad.webm');
  await expect(page.getByTestId('ad-skip')).toBeVisible({ timeout: 15_000 });
  await page.getByTestId('ad-skip').click();
  await expect.poll(() => page.getByTestId('video').evaluate((v: HTMLVideoElement) => !v.paused), { timeout: 20_000 }).toBe(true);

  // every file broken: the break gives up within seconds and the title starts by itself
  await page.evaluate(() => localStorage.setItem('evsiu.mockAds', JSON.stringify([
    { id: 'a', name: 'A', url: '/media/missing-a.webm' }, { id: 'b', name: 'B', url: '/media/missing-b.webm' },
  ])));
  await page.goto('/play/m-lemon?restart=1');
  await expect.poll(() => page.getByTestId('video').evaluate((v: HTMLVideoElement) => !v.paused && v.currentTime > 0), { timeout: 25_000 }).toBe(true);
  await expect(page.getByTestId('ad-break')).toHaveCount(0);
});

test('a channel that opens and closes three breaks in quick succession: one cover at a time, the picture and sound always come back', async ({ page }) => {
  test.setTimeout(120_000);
  await signIn(page);
  await page.route(/reel\.m3u8/, async (route) => {
    const res = await route.fetch();
    let body = await res.text();
    const at = (seg: number, tag: string) => { body = body.replace(new RegExp(`(#EXTINF:[\\d.]+,\\n)(reel_0*${seg}\\.(?:ts|m4s))`), `${tag}\n$1$2`); };
    at(1, '#EXT-X-CUE-OUT:DURATION=8'); at(3, '#EXT-X-CUE-IN');
    at(4, '#EXT-X-CUE-OUT:DURATION=4'); at(5, '#EXT-X-CUE-IN');
    at(6, '#EXT-X-CUE-OUT:DURATION=8'); at(8, '#EXT-X-CUE-IN');
    await route.fulfill({ response: res, body });
  });
  await page.evaluate(() => localStorage.setItem('evsiu.mockLiveHls', '1'));
  // ad lengths not listed (an older server): every break is covered whatever its length, cut when it ends (the fit rule has its own test)
  await page.evaluate(() => localStorage.setItem('evsiu.mockAds', JSON.stringify([{ id: 'demo', name: 'Demo ad', url: '/media/demo-ad.webm', type: 'video/webm' }])));
  await adsOn(page);
  await page.goto('/live/channels');
  // count every cover that appears, and the most at once
  await page.evaluate(() => {
    const w = window as unknown as { __ads: { seen: number; most: number } };
    w.__ads = { seen: 0, most: 0 };
    new MutationObserver(() => {
      const n = document.querySelectorAll('[data-testid="ad-break"]').length;
      w.__ads.most = Math.max(w.__ads.most, n);
    }).observe(document.body, { childList: true, subtree: true });
    new MutationObserver((ms) => { for (const m of ms) for (const x of Array.from(m.addedNodes)) if (x instanceof HTMLElement && x.matches('[data-testid="ad-break"]')) w.__ads.seen++; }).observe(document.body, { childList: true, subtree: true });
  });
  await page.locator('.channel-tile', { hasText: 'Kids Hour' }).first().click();
  await expect.poll(() => page.getByTestId('video').evaluate((v: HTMLVideoElement) => !v.paused && v.currentTime > 0), { timeout: 20_000 }).toBe(true);
  const mutedBefore = await page.getByTestId('video').evaluate((v: HTMLVideoElement) => v.muted);
  await expect(page.getByTestId('ad-break')).toBeVisible({ timeout: 30_000 });
  // past the last CUE-IN (32 s): every cover is gone, the channel plays with its own sound setting
  await expect.poll(() => page.getByTestId('video').evaluate((v: HTMLVideoElement) => v.currentTime), { timeout: 60_000 }).toBeGreaterThan(34);
  await expect(page.getByTestId('ad-break')).toHaveCount(0, { timeout: 5_000 });
  const v = await page.getByTestId('video').evaluate((el: HTMLVideoElement) => ({ paused: el.paused, muted: el.muted, vis: getComputedStyle(el).visibility, tr: el.style.transform }));
  expect(v).toEqual({ paused: false, muted: mutedBefore, vis: 'visible', tr: expect.not.stringMatching(/scale/) });
  const n = await page.evaluate(() => (window as unknown as { __ads: { seen: number; most: number } }).__ads);
  expect(n.most).toBe(1);
  expect(n.seen).toBeGreaterThanOrEqual(2); // the 4 s break may fall inside a poll's grace; the 8 s ones never do
  expect(n.seen).toBeLessThanOrEqual(3);
});

test('Settings > Your ads: add a video, see it get ready, preview it as it plays, rename it, remove it', async ({ page }) => {
  await signIn(page);
  await adsOn(page);
  const lib = page.getByTestId('ad-library');
  await expect(lib).toBeVisible();
  await expect(lib.getByTestId('ad-item-Demo ad')).toBeVisible();
  const demo = await page.evaluate(async () => Array.from(new Uint8Array(await (await fetch('/media/demo-ad.webm')).arrayBuffer())));
  await page.getByTestId('ad-file').setInputFiles({ name: 'my_spring_promo.webm', mimeType: 'video/webm', buffer: Buffer.from(demo) });
  await expect(lib.getByTestId('ad-item-my spring promo')).toBeVisible({ timeout: 15_000 });
  await lib.scrollIntoViewIfNeeded();
  await page.screenshot({ path: 'test-results/shots/ads-library.png' });
  // a file that is not a video says so, and can be dismissed
  await page.getByTestId('ad-file').setInputFiles({ name: 'notes.txt', mimeType: 'text/plain', buffer: Buffer.from('hello') });
  await expect(lib.getByTestId('ad-job-failed')).toBeVisible({ timeout: 15_000 });
  await lib.getByTestId('ad-job-failed').getByTestId('ad-job-dismiss').click();
  await expect(lib.getByTestId('ad-job-failed')).toHaveCount(0);
  // preview: the real ad player, full screen; Escape closes it
  const row = lib.getByTestId('ad-item-my spring promo');
  await row.getByTestId('ad-play').click();
  await expect(page.getByTestId('ad-preview')).toBeVisible();
  await expect(page.getByTestId('ad-counter')).toContainText(/Ad/);
  await expect.poll(() => page.getByTestId('ad-video').evaluate((v: HTMLVideoElement) => v.currentTime), { timeout: 10_000 }).toBeGreaterThan(0.3);
  await page.screenshot({ path: 'test-results/shots/ads-preview.png' });
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('ad-preview')).toHaveCount(0);
  await expect(page.getByTestId('settings-page')).toBeVisible(); // Escape closed the preview, not the page
  // rename: the name is the sponsor on sports ads
  await row.getByTestId('ad-rename').click();
  await page.getByTestId('ad-name-input').fill('Pixel Pizza');
  await page.getByTestId('ad-name-input').press('Enter');
  await expect(lib.getByTestId('ad-item-Pixel Pizza')).toBeVisible();
  // remove asks once
  const pp = lib.getByTestId('ad-item-Pixel Pizza');
  await pp.getByTestId('ad-remove').click();
  await expect(pp.getByTestId('ad-remove')).toHaveText('Remove?');
  await pp.getByTestId('ad-remove').click();
  await expect(lib.getByTestId('ad-item-Pixel Pizza')).toHaveCount(0);
  await expect(lib.getByTestId('ad-item-Demo ad')).toBeVisible();
});

test('live: set-length ads fit the break — a 16 s break gets the 12 s ad (never the 30 s one), holds the last 4 s, a 4 s break gets no cover', async ({ page }) => {
  test.setTimeout(120_000);
  await signIn(page);
  await page.route(/reel\.m3u8/, async (route) => {
    const res = await route.fetch();
    let body = await res.text();
    const at = (seg: number, tag: string) => { body = body.replace(new RegExp(`(#EXTINF:[\\d.]+,\\n)(reel_0*${seg}\\.(?:ts|m4s))`), `${tag}\n$1$2`); };
    at(1, '#EXT-X-CUE-OUT:DURATION=16'); at(5, '#EXT-X-CUE-IN'); // 4 s .. 20 s
    at(7, '#EXT-X-CUE-OUT:DURATION=4'); at(8, '#EXT-X-CUE-IN'); // 28 s .. 32 s: shorter than every ad
    await route.fulfill({ response: res, body });
  });
  await page.evaluate(() => {
    localStorage.setItem('evsiu.mockLiveHls', '1');
    localStorage.setItem('evsiu.mockAds', JSON.stringify([
      { id: 'short', name: 'Short', url: '/media/demo-ad.webm', type: 'video/webm', durSec: 12 },
      { id: 'long', name: 'Long', url: '/media/demo-ad.webm?long', type: 'video/webm', durSec: 30 },
    ]));
  });
  await adsOn(page);
  await page.goto('/live/channels');
  // record every cover, every ad that starts, and when the cover holds
  await page.evaluate(() => {
    const w = window as unknown as { __fit: { covers: number; srcs: string[]; held: number[] } };
    w.__fit = { covers: 0, srcs: [], held: [] };
    new MutationObserver((ms) => {
      for (const m of ms) for (const x of Array.from(m.addedNodes)) if (x instanceof HTMLElement && x.matches('[data-testid="ad-break"]')) w.__fit.covers++;
      if (document.querySelector('[data-holding="1"]')) w.__fit.held.push((document.querySelector('[data-testid="video"]') as HTMLVideoElement).currentTime);
    }).observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['src', 'data-holding', 'class'] });
    document.addEventListener('play', (e) => { const t = e.target as HTMLVideoElement; if (t.matches?.('[data-testid="ad-video"]')) w.__fit.srcs.push(t.getAttribute('src') ?? ''); }, true);
  });
  await page.locator('.channel-tile', { hasText: 'Kids Hour' }).first().click();
  await expect.poll(() => page.getByTestId('video').evaluate((v: HTMLVideoElement) => !v.paused && v.currentTime > 0), { timeout: 20_000 }).toBe(true);
  const mutedBefore = await page.getByTestId('video').evaluate((v: HTMLVideoElement) => v.muted);
  await expect(page.getByTestId('ad-break')).toBeVisible({ timeout: 30_000 });
  // the 12 s ad ends with about 4 s of the break left: no ad fits, so the last frame holds with the countdown (the channel's own ad never shows)
  await expect(page.locator('[data-holding="1"]')).toBeVisible({ timeout: 20_000 });
  await expect(page.getByTestId('ad-foot')).toHaveText(/^Back to live in 0:0[0-5]$/);
  await expect(page.getByTestId('ad-counter')).toHaveCount(0);
  await page.screenshot({ path: 'test-results/shots/ads-live-hold.png' });
  // the channel's break ends (20 s): the channel is back at once, picture and sound
  await expect(page.getByTestId('ad-break')).toHaveCount(0, { timeout: 8_000 });
  const back = await page.getByTestId('video').evaluate((el: HTMLVideoElement) => el.currentTime);
  expect(back).toBeLessThan(21.5);
  // past the 4 s break (28-32 s): it got no cover at all
  await expect.poll(() => page.getByTestId('video').evaluate((v: HTMLVideoElement) => v.currentTime), { timeout: 40_000 }).toBeGreaterThan(33);
  const v = await page.getByTestId('video').evaluate((el: HTMLVideoElement) => ({ paused: el.paused, muted: el.muted, vis: getComputedStyle(el).visibility }));
  expect(v).toEqual({ paused: false, muted: mutedBefore, vis: 'visible' });
  const fit = await page.evaluate(() => (window as unknown as { __fit: { covers: number; srcs: string[]; held: number[] } }).__fit);
  expect(fit.covers).toBe(1);
  expect(fit.srcs.length).toBeGreaterThan(0);
  expect(fit.srcs.every((s) => !s.includes('long'))).toBe(true); // the 30 s ad never fits 16 s
  expect(Math.min(...fit.held)).toBeGreaterThan(15); // it held only after the 12 s ad had played out
});

test('films: Ads per break = 2 plays two ads back to back, each skippable, then the film goes on from where it was', async ({ page }) => {
  test.setTimeout(90_000);
  await signIn(page);
  await adsOn(page);
  await page.getByTestId('setting-adsPerBreak').click();
  await expect(page.getByTestId('setting-adsPerBreak')).toContainText('2');
  await page.waitForTimeout(800);
  await page.goto('/play/m-lemon?restart=1');
  await expect(page.getByTestId('ad-break')).toBeVisible({ timeout: 20_000 });
  await expect(page.getByTestId('ad-counter')).toHaveText(/^Ad 1 of 2( · 0:\d\d)?$/);
  await expect(page.getByTestId('ad-skip')).toBeVisible({ timeout: 15_000 });
  await page.getByTestId('ad-skip').click();
  await expect(page.getByTestId('ad-counter')).toHaveText(/^Ad 2 of 2( · 0:\d\d)?$/);
  // the film has not started underneath
  expect(await page.getByTestId('video').evaluate((v: HTMLVideoElement) => v.currentTime)).toBeLessThan(0.5);
  await expect(page.getByTestId('ad-skip')).toBeVisible({ timeout: 15_000 });
  await page.getByTestId('ad-skip').click();
  await expect(page.getByTestId('ad-break')).toHaveCount(0, { timeout: 5_000 });
  await expect.poll(() => page.getByTestId('video').evaluate((v: HTMLVideoElement) => !v.paused && v.currentTime > 0), { timeout: 20_000 }).toBe(true);
});

test('TV: turn ads off, step down and back up, turn them on again: Down goes into the options that opened, not past them', async ({ page }) => {
  test.setTimeout(120_000);
  // (the Fire TV report: "back the way you came" still pointed at the row below from before the options opened)
  await page.goto('/profiles?mockSpeed=6&layout=tv');
  await page.evaluate(() => localStorage.clear());
  await page.goto('/profiles?mockSpeed=6&layout=tv');
  await page.getByTestId('profile-edison').click();
  await expect(page.getByTestId('home')).toBeVisible();
  await page.evaluate(() => { history.pushState(null, '', '/settings/ads'); dispatchEvent(new PopStateEvent('popstate')); });
  await expect(page.getByTestId('setting-ads')).toBeVisible();
  await expect.poll(() => focusedId(page)).toBe('settings-nav-ads');
  await press(page, 'ArrowRight'); // from the side list into the Ads pane
  for (let k = 0; k < 60 && (await focusedId(page)) !== 'setting-ads'; k++) await press(page, 'ArrowDown');
  expect(await focusedId(page)).toBe('setting-ads');
  await press(page, 'Enter'); // on
  await expect(page.getByTestId('setting-ads')).toContainText('On');
  await press(page, 'Enter'); // off: the options close
  await expect(page.getByTestId('setting-adsPre')).toHaveCount(0);
  // with the options closed it is the Ads pane's last row: Down stays in the pane (never drops into the side list)
  expect(await press(page, 'ArrowDown')).toBe('setting-ads');
  await press(page, 'Enter'); // on again: the options open under it
  await expect(page.getByTestId('setting-adsOverLive')).toBeVisible();
  expect(await press(page, 'ArrowDown')).toBe('setting-adsOverLive');
  expect(await press(page, 'ArrowDown')).toBe('setting-adsPre');
  await press(page, 'Enter');
  await expect(page.getByTestId('setting-adsPre')).toContainText('Off');
});

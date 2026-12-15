// Round 6: visual regression. 25 key states (TV layout 1920×1080, phone 390×844, day theme) compared with the
// committed baselines in e2e/visual.spec.ts-snapshots/ (pixel diff, ≤ 2 % of pixels may differ — antialiasing and
// font hinting noise). The clock is frozen (Date) so the sidebar clock, the guide's now line and "Leaving soon" dates
// are stable; CSS animations are disabled for the shot; video frames are masked (the player hides its frame instead, so its chrome stays in the shot).
//   Update after an intended change:  npx playwright test e2e/visual.spec.ts --update-snapshots
import { expect, test, type Page } from '@playwright/test';

const FROZEN = new Date('2026-10-13T20:10:00-07:00');
const NEUTRAL_DATE = '2026-07-15';
const SHOT = { maxDiffPixelRatio: 0.02, animations: 'disabled' as const, timeout: 15_000 };

test.describe.configure({ mode: 'serial' });

async function start(page: Page, layout: 'tv' | 'web' = 'tv') {
  await page.clock.setFixedTime(FROZEN);
  // round 10: seasonal sections follow the calendar (Halloween Oct 1 – 31): the shots pin a neutral "today" for
  // the collections code (?date= is remembered for the tab), independent of the frozen clock above
  await page.goto(`/profiles?mockSpeed=6&layout=${layout}&date=${NEUTRAL_DATE}`);
  // (the date is remembered for the tab once a page with collections reads it — the profile picker doesn't, so set it)
  await page.evaluate((d) => (localStorage.clear(), sessionStorage.setItem('evsiu.collections.date', d)), NEUTRAL_DATE);
  await page.goto(`/profiles?mockSpeed=6&layout=${layout}&date=${NEUTRAL_DATE}`);
  await page.waitForTimeout(400);
}
async function signIn(page: Page, layout: 'tv' | 'web' = 'tv') {
  await start(page, layout);
  await page.getByTestId('profile-edison').click();
  await expect(page.getByTestId('home')).toBeVisible();
  await page.waitForTimeout(700);
}
const settle = (page: Page, ms = 700) => page.waitForTimeout(ms);
const mask = (page: Page) => [page.locator('video'), page.locator('.toasts')];

test.describe('TV layout 1920×1080', () => {
  test('profiles', async ({ page }) => {
    await start(page);
    await expect(page.getByTestId('profile-edison')).toBeVisible();
    await expect(page).toHaveScreenshot('tv-01-profiles.png', SHOT);
  });
  test('home hero, rows, top bar', async ({ page }) => {
    await signIn(page);
    await expect(page).toHaveScreenshot('tv-02-home-hero.png', { ...SHOT, mask: mask(page) });
    await page.keyboard.press('ArrowDown'); // brand shelf (Home's first stop under the hero)
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('ArrowRight');
    await settle(page, 900);
    await expect(page).toHaveScreenshot('tv-03-home-rows-focus.png', { ...SHOT, mask: mask(page) });
    await page.keyboard.press('Escape');
    await settle(page);
    await expect(page).toHaveScreenshot('tv-04-sidebar.png', { ...SHOT, mask: mask(page) });
  });
  test('title pages', async ({ page }) => {
    await signIn(page);
    await page.goto('/title/movie/m-meridian');
    await expect(page.getByTestId('title-page')).toBeVisible();
    await settle(page);
    await expect(page).toHaveScreenshot('tv-05-title-movie.png', { ...SHOT, mask: mask(page) });
    await page.goto('/title/show/s-lowtide');
    await expect(page.getByTestId('title-page')).toBeVisible();
    await settle(page);
    await expect(page).toHaveScreenshot('tv-06-title-show.png', { ...SHOT, mask: mask(page) });
  });
  test('search', async ({ page }) => {
    await signIn(page);
    await page.goto('/search');
    await expect(page.getByTestId('search-input')).toBeVisible();
    await settle(page);
    await expect(page).toHaveScreenshot('tv-07-search-empty.png', { ...SHOT, mask: mask(page) });
    await page.getByTestId('search-input').fill('glass');
    await expect(page.getByTestId('top-hit')).toBeVisible();
    await settle(page, 1200);
    await expect(page).toHaveScreenshot('tv-08-search-results.png', { ...SHOT, mask: mask(page) });
  });
  test('browse pages', async ({ page }) => {
    await signIn(page);
    for (const [path, name] of [['/movies', 'tv-09-movies.png'], ['/shows', 'tv-10-shows.png'], ['/sports', 'tv-11-sports.png'], ['/mylist', 'tv-12-mylist.png']] as const) {
      await page.goto(path);
      await settle(page, 1200);
      await expect(page).toHaveScreenshot(name, { ...SHOT, mask: mask(page) });
    }
  });
  test('live TV', async ({ page }) => {
    await signIn(page);
    await page.goto('/live');
    await expect(page.getByTestId('guide-grid')).toBeVisible();
    await settle(page, 1000);
    await expect(page).toHaveScreenshot('tv-13-live-guide.png', { ...SHOT, mask: mask(page) });
    await page.goto('/live/channels');
    await settle(page, 1000);
    await expect(page).toHaveScreenshot('tv-14-live-channels.png', { ...SHOT, mask: mask(page) });
  });
  test('settings, profile editor, invite', async ({ page }) => {
    await signIn(page);
    await page.goto('/settings');
    await settle(page, 1000);
    await expect(page).toHaveScreenshot('tv-15-settings.png', { ...SHOT, mask: mask(page) });
    await page.goto('/profiles/edit/u-guest');
    await expect(page.getByTestId('profile-editor')).toBeVisible();
    await settle(page);
    await expect(page).toHaveScreenshot('tv-16-profile-editor.png', { ...SHOT, mask: mask(page) });
    await page.goto('/invite');
    await expect(page.getByTestId('invite-page')).toBeVisible();
    await settle(page);
    await expect(page).toHaveScreenshot('tv-17-invite.png', { ...SHOT, mask: mask(page) });
  });
  test('player transport and info panel', async ({ page }) => {
    await signIn(page);
    await page.goto('/play/m-glasshouse?restart=1');
    await expect.poll(() => page.evaluate(() => (window as unknown as { __evsiuPlayer?: { video: HTMLVideoElement } }).__evsiuPlayer?.video.currentTime ?? 0), { timeout: 20_000 }).toBeGreaterThan(0.2);
    await page.evaluate(() => (window as unknown as { __evsiuPlayer: { video: HTMLVideoElement } }).__evsiuPlayer.video.pause());
    // the video covers the whole screen, so a mask would hide the player chrome too: hide the frame instead
    await page.addStyleTag({ content: 'video { visibility: hidden !important }' });
    await page.mouse.move(400, 400);
    await settle(page);
    await expect(page).toHaveScreenshot('tv-18-player.png', { ...SHOT, mask: [page.locator('.toasts, .vp-time, .vp-scrub, .vp-qpath')] });
    await page.keyboard.press('ContextMenu'); // the remote's Menu: the tab strip on Info, its panel open (Down no longer opens it)
    await expect(page.getByTestId('info-panel')).toBeVisible();
    await settle(page);
    await expect(page).toHaveScreenshot('tv-19-player-info.png', { ...SHOT, mask: [page.locator('.toasts, .vp-time, .vp-scrub, .vp-meta, .vp-qpath')] });
  });
});

test.describe('phone 390×844', () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
  test('home, title, search, live', async ({ page }) => {
    await signIn(page, 'web');
    await expect(page).toHaveScreenshot('phone-20-home.png', { ...SHOT, mask: mask(page) });
    await page.goto('/title/movie/m-meridian');
    await expect(page.getByTestId('title-page')).toBeVisible();
    await settle(page);
    await expect(page).toHaveScreenshot('phone-21-title.png', { ...SHOT, mask: mask(page) });
    await page.goto('/search');
    await settle(page);
    await expect(page).toHaveScreenshot('phone-22-search.png', { ...SHOT, mask: mask(page) });
    await page.goto('/live');
    await expect(page.getByTestId('guide-grid')).toBeVisible();
    await settle(page, 1000);
    await expect(page).toHaveScreenshot('phone-23-live.png', { ...SHOT, mask: mask(page) });
  });
});

test.describe('day theme (web layout)', () => {
  test('home and title', async ({ page }) => {
    await signIn(page, 'web');
    await page.goto('/settings/appearance');
    for (let i = 0; i < 4 && !(await page.getByTestId('setting-theme').textContent())?.includes('Day'); i++) await page.getByTestId('setting-theme').click();
    await page.goto('/');
    await expect(page.getByTestId('home')).toBeVisible();
    await settle(page, 1000);
    await expect(page).toHaveScreenshot('day-24-home.png', { ...SHOT, mask: mask(page) });
    await page.goto('/title/movie/m-meridian');
    await expect(page.getByTestId('title-page')).toBeVisible();
    await settle(page);
    await expect(page).toHaveScreenshot('day-25-title.png', { ...SHOT, mask: mask(page) });
  });
});

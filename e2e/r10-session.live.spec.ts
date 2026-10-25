// Round 10 (P0): "Your session ended" after every update or restart. Against the real BFF (MODE=live, fake upstreams):
//  • a BFF restart mid-browse (same state dir) → the next pages load, no error page, no sign-in sheet;
//  • a restart while a film plays → it keeps playing (the play token survived too);
//  • a session that really ended, profile without a PIN → signed in again silently, the request retried;
//  • … profile with a password → an inline sheet over the current page (the route stays), then the page loads;
//  • "Switch profile" in the sheet → Who's watching (never the dead-end error page);
//  • a session ended while a film plays → no sheet over the film (background reports never open it).
import { expect, test, type Page } from '@playwright/test';

test.describe.configure({ mode: 'serial' });

async function signIn(page: Page, who: 'edison' | 'kids' = 'edison') {
  await page.goto('/profiles');
  await page.getByTestId(`profile-${who}`).click();
  if (who === 'edison') {
    await page.getByTestId('pin-dots').waitFor();
    if (await page.getByTestId('pin-password').count()) {
      await page.getByTestId('pin-password').fill('1234');
      await page.getByTestId('pin-password-go').click();
    } else for (const k of '1234') await page.getByTestId(`pin-${k}`).click();
  }
  await expect(page.getByTestId('home')).toBeVisible();
}
const profileId = async (page: Page, name: string): Promise<string> => ((await (await page.request.get('/api/profiles')).json()) as { id: string; name: string }[]).find((p) => p.name === name)!.id;
async function restartBff(page: Page) {
  await page.request.post('/__fake/restart');
  // down, then up again (the restart starts 50 ms after the reply: don't mistake the old process for the new one)
  await expect.poll(async () => (await page.request.get('/healthz').then((r) => r.status(), () => 0)), { timeout: 3_000, intervals: [25] }).toBe(0).catch(() => undefined);
  await expect.poll(async () => (await page.request.get('/healthz').then((r) => r.status(), () => 0)), { timeout: 20_000, intervals: [100] }).toBe(200);
}
const noDeadEnd = async (page: Page) => {
  await expect(page.getByTestId('error-note')).toHaveCount(0);
  await expect(page.getByText('Your session ended')).toHaveCount(0);
};

test('a BFF restart mid-browse: the next pages load — no error page, no sign-in', async ({ page }) => {
  await signIn(page);
  await page.goto('/title/movie/tmdb-movie-900001');
  await expect(page.getByTestId('title-page')).toBeVisible();
  await restartBff(page);
  // in-app navigation (the SPA keeps running across the restart)
  await page.getByTestId('tab-movies').click();
  await expect(page.getByTestId('page-movie')).toBeVisible();
  await page.getByTestId('tab-shows').click();
  await expect(page.getByTestId('page-show')).toBeVisible();
  await noDeadEnd(page);
  await expect(page.getByTestId('reauth-sheet')).toHaveCount(0);
  // and a full reload (the TV app relaunching after an update)
  await page.reload();
  await expect(page.getByTestId('page-show')).toBeVisible();
  await noDeadEnd(page);
  expect(page.url()).toMatch(/\/shows$/);
});

test('a restart while a film plays: playback carries on (the stream link survived)', async ({ page }) => {
  await signIn(page);
  await page.goto('/play/tmdb-movie-900001?restart=1');
  const t = () => page.evaluate(() => (window as unknown as { __evsiuPlayer?: { video: HTMLVideoElement } }).__evsiuPlayer?.video.currentTime ?? 0);
  await expect.poll(t, { timeout: 20_000 }).toBeGreaterThan(1);
  await restartBff(page);
  const before = await t();
  // a seek forces new range requests through the stream proxy with the old play token
  await page.evaluate(() => {
    const v = (window as unknown as { __evsiuPlayer: { video: HTMLVideoElement } }).__evsiuPlayer.video;
    v.currentTime = Math.min(v.duration - 5, v.currentTime + 20);
  });
  await expect.poll(t, { timeout: 15_000 }).toBeGreaterThan(before + 3);
  await noDeadEnd(page);
  await expect(page.getByTestId('reauth-sheet')).toHaveCount(0);
});

test('a session that ended, profile without a PIN: signed in again silently', async ({ page }) => {
  await signIn(page, 'kids');
  const id = await profileId(page, 'Kids');
  const r = await page.request.post(`/__fake/revoke?profile=${id}`);
  expect((await r.json()).revoked).toBeGreaterThan(0);
  const old = await page.evaluate(() => localStorage.getItem('evsiu.cinema.live.session'));
  await page.getByTestId('tab-movies').click();
  await expect(page.getByTestId('page-movie')).toBeVisible();
  await noDeadEnd(page);
  await expect(page.getByTestId('reauth-sheet')).toHaveCount(0);
  expect(await page.evaluate(() => localStorage.getItem('evsiu.cinema.live.session'))).not.toBe(old);
});

test('a session that ended, password profile: an inline sheet over the page, then it carries on', async ({ page }) => {
  await signIn(page);
  await page.goto('/title/movie/tmdb-movie-900001');
  await expect(page.getByTestId('title-page')).toBeVisible();
  await page.request.post(`/__fake/revoke?profile=${await profileId(page, 'Edison')}`);
  await page.getByTestId('tab-movies').click({ timeout: 5000 }).catch(() => {});
  const sheet = page.getByTestId('reauth-sheet');
  await expect(sheet).toBeVisible();
  // a wrong password says so and keeps the sheet
  if (await page.getByTestId('reauth-password').count()) {
    await page.getByTestId('reauth-password').fill('nope');
    await page.getByTestId('reauth-go').click();
    await expect(page.getByTestId('reauth-error')).toBeVisible();
    await page.getByTestId('reauth-password').fill('1234');
    await page.getByTestId('reauth-go').click();
  } else {
    for (const k of '1234') await page.getByTestId(`reauth-pin-${k}`).click();
    await page.getByTestId('reauth-pin-ok').click();
  }
  await expect(sheet).toHaveCount(0);
  // the page under the sheet stayed where it was (title page, or Movies if the click got there first)
  if (!/\/movies$/.test(page.url())) {
    expect(page.url()).toMatch(/\/title\/movie\/tmdb-movie-900001$/);
    await expect(page.getByTestId('title-page')).toBeVisible();
    await page.getByTestId('tab-movies').click();
  }
  await expect(page.getByTestId('page-movie')).toBeVisible();
  expect(page.url()).toMatch(/\/movies$/);
  await noDeadEnd(page);
});

test('the sheet: "Switch profile" goes to Who’s watching (no dead end)', async ({ page }) => {
  await signIn(page);
  await page.request.post(`/__fake/revoke?profile=${await profileId(page, 'Edison')}`);
  // (a background refresh of Home may find it first and open the sheet on its own)
  if (!(await page.getByTestId('reauth-sheet').count())) await page.getByTestId('tab-shows').click({ timeout: 5000 }).catch(() => {});
  await expect(page.getByTestId('reauth-sheet')).toBeVisible();
  await page.getByTestId('reauth-switch').click();
  await expect(page).toHaveURL(/\/profiles$/);
  await expect(page.getByTestId('profile-edison')).toBeVisible();
  await noDeadEnd(page);
});

test('a session that ended while a film plays: no sheet over the film', async ({ page }) => {
  await signIn(page);
  await page.goto('/play/tmdb-movie-900001?restart=1');
  const t = () => page.evaluate(() => (window as unknown as { __evsiuPlayer?: { video: HTMLVideoElement } }).__evsiuPlayer?.video.currentTime ?? 0);
  await expect.poll(t, { timeout: 20_000 }).toBeGreaterThan(1);
  await page.request.post(`/__fake/revoke?profile=${await profileId(page, 'Edison')}`);
  // progress reports (every 10 s) hit the ended session in the background
  await page.waitForTimeout(12_000);
  await expect(page.getByTestId('reauth-sheet')).toHaveCount(0);
  await noDeadEnd(page);
  await expect(page.getByTestId('video-player')).toBeVisible();
  // leaving the film for a page: now it asks (inline, over that page)
  await page.goto('/movies');
  await expect(page.getByTestId('reauth-sheet')).toBeVisible();
  await noDeadEnd(page);
});

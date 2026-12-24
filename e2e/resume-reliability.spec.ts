// Resume reliability (docs/notes/resume-reliability-2026-11-05.md), against the mock build: play, seek to a spot, leave in every way the app can be
// left, come back, and the player is within 1 s of where it was. The BFF side (ledger, Jellyfin, clocks) is tests/contract/resume-reliability.test.ts.
import { expect, test, type Page } from '@playwright/test';
import { leavePlayer } from './support/player';
import { loadFresh } from './support/reload';

type W = { __evsiuReports: { event: string; positionSec: number; itemId: string }[]; __evsiuPlayer?: { video: HTMLVideoElement; session: { startSec: number } } };
const T = (page: Page) => page.evaluate(() => (window as unknown as W).__evsiuPlayer?.video.currentTime ?? 0);
const reports = (page: Page) => page.evaluate(() => (window as unknown as W).__evsiuReports.slice());

/** `layout`: 'tv' = the Fire TV / Tizen layout, where Back leaves the player (unmounts it); 'web' docks it as a mini player */
async function signIn(page: Page, profile = 'edison', layout: 'tv' | 'web' = 'tv') {
  await page.addInitScript(() => { (window as unknown as W).__evsiuReports = []; });
  await loadFresh(page, `/profiles?mockSpeed=6&layout=${layout}`);
  await page.getByTestId(`profile-${profile}`).click();
  await expect(page.getByTestId('home')).toBeVisible();
}
/** play the 60 s test reel from the start, seek to `at`, let it run a little and return where the playhead is */
async function playTo(page: Page, at: number): Promise<number> {
  // opened from the title page inside the SPA, so Back is an in-app history step (a cold-loaded /play/ would Back out to a full page load)
  await page.goto('/title/movie/m-ashfall');
  await page.getByTestId('title-play').click();
  await expect.poll(() => T(page), { timeout: 30_000 }).toBeGreaterThan(1);
  await page.evaluate((a) => { (window as unknown as W).__evsiuPlayer!.video.currentTime = a; }, at);
  await expect.poll(() => T(page), { timeout: 20_000 }).toBeGreaterThan(at + 1.5);
  return T(page);
}
const lastOf = (rs: { event: string; positionSec: number }[], ev: string) => [...rs].reverse().find((r) => r.event === ev);

test.describe.configure({ mode: 'serial' });

test('Back (Escape) from the player saves the exact spot, and the next Play starts there', async ({ page }) => {
  await signIn(page);
  await playTo(page, 30);
  await page.evaluate(() => { (window as unknown as W).__evsiuReports.length = 0; });
  const t = await T(page);
  await leavePlayer(page);
  await expect(page).not.toHaveURL(/\/play\//);
  // before the fix: nothing was sent at all on the way out (React had already detached the <video> when the cleanup ran)
  await expect.poll(async () => lastOf(await reports(page), 'stop')?.positionSec ?? 0, { timeout: 5000 }).toBeGreaterThan(t - 1);
  const stop = lastOf(await reports(page), 'stop')!;
  expect(Math.abs(stop.positionSec - t)).toBeLessThan(1);
  // come back: the player starts where it stopped
  await page.goto('/play/m-ashfall');
  await expect.poll(() => page.evaluate(() => (window as unknown as W).__evsiuPlayer?.session.startSec ?? -1), { timeout: 30_000 }).toBeGreaterThan(0);
  const start = await page.evaluate(() => (window as unknown as W).__evsiuPlayer!.session.startSec);
  expect(Math.abs(start - stop.positionSec)).toBeLessThan(1);
  await expect.poll(() => T(page), { timeout: 30_000 }).toBeGreaterThan(start - 1);
  expect(await T(page)).toBeLessThan(start + 6);
  // and while the seek to the resume point was in flight nothing said "back at the start": no report below the resume point
  await page.waitForTimeout(1500);
  for (const r of await reports(page)) expect(r.positionSec).toBeGreaterThan(start - 5);
});

test('web layout: Back docks the mini player (it keeps reporting); closing the mini player saves the spot', async ({ page }) => {
  await signIn(page, 'edison', 'web');
  const t0 = await playTo(page, 22);
  await leavePlayer(page); // Back (the first one only hides a visible bar while playing)
  await expect(page.getByTestId('mini-player')).toBeVisible();
  await page.evaluate(() => { (window as unknown as W).__evsiuReports.length = 0; });
  const t = await T(page);
  expect(t).toBeGreaterThanOrEqual(t0 - 0.5);
  await page.getByTestId('mini-close').click();
  await expect(page.getByTestId('mini-player')).toHaveCount(0);
  await expect.poll(async () => lastOf(await reports(page), 'stop')?.positionSec ?? 0, { timeout: 5000 }).toBeGreaterThan(t - 0.5);
  await page.goto('/play/m-ashfall');
  await expect.poll(() => page.evaluate(() => (window as unknown as W).__evsiuPlayer?.session.startSec ?? -1), { timeout: 30_000 }).toBeGreaterThan(t - 3);
});

test('a route change (the browser Back button, a link) saves the spot too', async ({ page }) => {
  await signIn(page);
  const t = await playTo(page, 24);
  await page.evaluate(() => { (window as unknown as W).__evsiuReports.length = 0; });
  await page.evaluate(() => history.back());
  await expect(page).not.toHaveURL(/\/play\//);
  await expect.poll(async () => lastOf(await reports(page), 'stop')?.positionSec ?? 0, { timeout: 5000 }).toBeGreaterThan(t - 1.5);
});

test('the page going away (pagehide) and the app being hidden (visibilitychange) both save the spot', async ({ page }) => {
  await signIn(page);
  await playTo(page, 20);
  await page.evaluate(() => { (window as unknown as W).__evsiuReports.length = 0; });
  // the app is put away: hidden -> a progress report right now (not at the next 10 s tick)
  const t1 = await T(page);
  await page.evaluate(() => {
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' });
    document.dispatchEvent(new Event('visibilitychange'));
  });
  await expect.poll(async () => lastOf(await reports(page), 'progress')?.positionSec ?? 0, { timeout: 3000 }).toBeGreaterThan(t1 - 1);
  // and the page unloads: the stop
  await page.evaluate(() => window.dispatchEvent(new Event('pagehide')));
  await expect.poll(async () => lastOf(await reports(page), 'stop')?.positionSec ?? 0, { timeout: 3000 }).toBeGreaterThan(t1 - 1);
});

test('the Android shell pausing the WebView (evsiu:app-pause) reports a pause at the current spot', async ({ page }) => {
  await signIn(page);
  await playTo(page, 18);
  await page.evaluate(() => { (window as unknown as W).__evsiuReports.length = 0; });
  const t = await T(page);
  await page.evaluate(() => window.dispatchEvent(new Event('evsiu:app-pause')));
  await expect.poll(async () => lastOf(await reports(page), 'pause')?.positionSec ?? 0, { timeout: 3000 }).toBeGreaterThan(t - 1);
});

test('a force-kill (the page dropped without any event) loses at most the last progress tick, and the next Play resumes from it', async ({ page, context }) => {
  await signIn(page);
  await playTo(page, 28);
  // the 10 s tick has certainly run once while it played past 28 s: wait for a progress report, then drop the page like a killed app
  await expect.poll(async () => lastOf(await reports(page), 'progress')?.positionSec ?? 0, { timeout: 15_000 }).toBeGreaterThan(27);
  const saved = lastOf(await reports(page), 'progress')!.positionSec;
  await page.close({ runBeforeUnload: false });
  const page2 = await context.newPage();
  await page2.addInitScript(() => { (window as unknown as W).__evsiuReports = []; });
  await page2.goto('/play/m-ashfall');
  await expect.poll(() => page2.evaluate(() => (window as unknown as W).__evsiuPlayer?.session.startSec ?? -1), { timeout: 30_000 }).toBeGreaterThan(20);
  const start = await page2.evaluate(() => (window as unknown as W).__evsiuPlayer!.session.startSec);
  expect(start).toBeGreaterThan(saved - 2);
  expect(start).toBeLessThan(saved + 14); // at most one more tick than the one seen above
});

test('resume points are per profile: another profile starts fresh, the first one still resumes', async ({ page }) => {
  await signIn(page);
  await playTo(page, 30);
  await leavePlayer(page);
  await expect(page).not.toHaveURL(/\/play\//);
  await loadFresh(page, '/profiles?mockSpeed=6');
  await page.getByTestId('profile-kids').click();
  await expect(page.getByTestId('home')).toBeVisible();
  // the kids profile holds no resume point for it: the saved spot lives in the first profile's own state
  const holders = await page.evaluate(() => Object.keys(localStorage).filter((k) => k.startsWith('evsiu.cinema.state.') && (JSON.parse(localStorage.getItem(k) ?? '{}') as { resume?: Record<string, unknown> }).resume?.['m-ashfall']));
  expect(holders.length).toBe(1);
  expect(holders[0]).toContain('edison');
  await loadFresh(page, '/profiles?mockSpeed=6');
  await page.getByTestId('profile-edison').click();
  await expect(page.getByTestId('home')).toBeVisible();
  await page.goto('/play/m-ashfall');
  await expect.poll(() => page.evaluate(() => (window as unknown as W).__evsiuPlayer?.session.startSec ?? -1), { timeout: 30_000 }).toBeGreaterThan(25);
});

test('Settings > About says what the app thinks: last sent position, what the server holds, age', async ({ page }) => {
  await signIn(page);
  await playTo(page, 30);
  await leavePlayer(page);
  await expect(page).not.toHaveURL(/\/play\//);
  await page.goto('/settings/about');
  await page.getByTestId('settings-details').click(); // diagnostics sit behind About > Device details
  const line = page.getByTestId('resume-diag');
  await expect(line).toContainText('this app sent');
  await expect(line).toContainText('(stop)');
  await expect(line).toContainText('server holds');
  await expect(line).toContainText('ago');
});

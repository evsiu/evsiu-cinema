// The sports time rail (mock): live is the default view, right = coming up, left = recorded; on the hub and the league page.
import { expect, test, type Page } from '@playwright/test';

async function signIn(page: Page) {
  await page.goto('/profiles?mockSpeed=6');
  await page.evaluate(() => localStorage.clear());
  await page.goto('/profiles?mockSpeed=6');
  await page.getByTestId('profile-edison').click();
  await expect(page.getByTestId('home')).toBeVisible();
  await page.evaluate(() => sessionStorage.setItem('evsiu.sports.view', 'watch')); // the hub opens on Home; these tests drive the Watch view
}

const railState = (page: Page) =>
  page.evaluate(() => {
    const r = document.querySelector('.tl-rail') as HTMLElement;
    const live = document.querySelector('.tl-mark.now') as HTMLElement;
    const soon = document.querySelector('.tl-mark.soon') as HTMLElement;
    return { pad: parseFloat(getComputedStyle(r).paddingLeft) || 8, left: r.scrollLeft, live: live.offsetLeft, soon: soon.offsetLeft, width: r.clientWidth, max: r.scrollWidth - r.clientWidth };
  });

test('hub: the rail opens on LIVE, scroll right = coming up, scroll left = recorded, Live snaps back', async ({ page }) => {
  await signIn(page);
  await page.goto('/sports');
  const tl = page.getByTestId('sports-timeline');
  await expect(tl).toBeVisible();
  await expect(page.getByTestId('tl-rail')).toBeVisible();
  await expect(tl).toHaveAttribute('data-seg', 'live');
  // parked on the NOW marker (within a tile of it), not at the far left, when something is recorded
  const s0 = await railState(page);
  expect(Math.abs(s0.left - Math.min(s0.max, Math.max(0, s0.live - s0.pad)))).toBeLessThan(6);
  await expect(page.locator('.tl-tile.k-live').first()).toBeVisible();
  // coming up (right)
  await page.getByTestId('tl-jump-future').click();
  await expect(tl).toHaveAttribute('data-seg', 'future');
  await expect(page.getByTestId('tl-snap')).toBeVisible();
  const s1 = await railState(page);
  expect(s1.left).toBeGreaterThanOrEqual(s0.left);
  // recorded (left)
  await page.getByTestId('tl-jump-past').click();
  await expect(tl).toHaveAttribute('data-seg', /past|live/);
  await expect.poll(async () => (await railState(page)).left).toBeLessThan(5);
  const cw = await page.locator('.tl-rail').first().evaluate((e) => e.clientWidth);
  // 'past' is the third under the rail's centre, so it only reads past when the recorded tiles fill more than half the rail
  if (s0.live > cw / 2 + 20) await expect(tl).toHaveAttribute('data-seg', 'past', { timeout: 8000 });
  await page.getByTestId('tl-jump-live').click();
  await expect(tl).toHaveAttribute('data-seg', 'live');
  await expect(page.getByTestId('tl-summary')).toContainText(/live|nothing live/);
});

test('hub: sport chips narrow the rail and All sports restores it', async ({ page }) => {
  await signIn(page);
  await page.goto('/sports');
  const chips = page.getByTestId('tl-chips');
  if (!(await chips.count())) test.skip(true, 'mock data has a single sport on the rail');
  const all = await page.locator('.tl-tile').count();
  const second = chips.locator('.chip').nth(1);
  await second.click();
  const some = await page.locator('.tl-tile').count();
  expect(some).toBeLessThanOrEqual(all);
  await page.getByTestId('tl-chip-all').click();
  await expect(page.locator('.tl-tile')).toHaveCount(all);
});

test('a live tile plays the channel; league pages scope the rail to the league', async ({ page }) => {
  await signIn(page);
  await page.goto('/sports');
  await page.locator('.tl-tile.k-live').first().click();
  await expect(page).toHaveURL(/\/play\/.*channel=1/);
  await page.goto('/sports/league/nba');
  await expect(page.getByTestId('league-page')).toBeVisible();
  const tl = page.getByTestId('sports-timeline');
  await expect(tl).toBeVisible();
  await expect(tl.locator('.tl-h')).toContainText('NBA');
});

test('Leagues: sport chips narrow the directory and All sports restores it', async ({ page }) => {
  await signIn(page);
  await page.goto('/sports');
  await page.getByTestId('sports-view-scores').click();
  await expect(page.getByTestId('sports-leagues')).toBeVisible();
  const all = await page.locator('.ld-row').count();
  await page.getByTestId('ld-chip-Basketball').click();
  await expect(page.locator('.ld-group')).toHaveCount(1);
  const some = await page.locator('.ld-row').count();
  expect(some).toBeGreaterThan(0);
  expect(some).toBeLessThan(all);
  await page.getByTestId('ld-chip-all').click();
  await expect.poll(() => page.locator('.ld-row').count()).toBe(all);
});

test('slide buttons page the Timeline rail and disable at the ends; the Leagues ledger never slides sideways', async ({ page }) => {
  await signIn(page);
  await page.goto('/sports');
  await expect(page.getByTestId('tl-rail')).toBeVisible();
  // the Timeline is one row wider than the screen: a right button moves it
  const rail = page.getByTestId('tl-rail');
  await expect.poll(() => rail.evaluate((e) => e.scrollWidth > e.clientWidth)).toBeTruthy();
  await rail.hover();
  const frame = page.locator('.tl-frame');
  const right = frame.getByTestId('slide-right');
  const left = frame.getByTestId('slide-left');
  await rail.evaluate((e) => { e.scrollLeft = 0; });
  await expect(left).toBeDisabled();
  await right.click();
  await expect.poll(() => rail.evaluate((e) => e.scrollLeft)).toBeGreaterThan(100);
  await expect(left).toBeEnabled();
  // a sideways wheel (thumb wheel on a mouse) scrolls it too
  await rail.evaluate((e) => { e.scrollLeft = 100; });
  const before = await rail.evaluate((e) => e.scrollLeft);
  await rail.hover();
  await page.mouse.wheel(300, 0);
  await expect.poll(() => rail.evaluate((e) => e.scrollLeft)).toBeGreaterThan(before);
  // Leagues is a ledger: a column, no sliding rows
  await page.getByTestId('sports-view-scores').click();
  await expect(page.getByTestId('sports-leagues')).toBeVisible();
  expect(await page.locator('[data-testid="sports-leagues"] .slide-row').count()).toBe(0);
});

test('Record starts a recording and the same button stops it', async ({ page }) => {
  await signIn(page);
  await page.goto('/live');
  await expect(page.getByTestId('guide-grid')).toBeVisible();
  await page.locator('.guide2-row').first().locator('.gp.airing').click();
  const rec = page.getByTestId('live-record');
  await expect(rec).toContainText('Record');
  await rec.click();
  await expect(rec).toContainText('Stop recording');
  await rec.click();
  await expect(rec).not.toContainText('Stop');
  await expect(rec).toContainText('Record');
});

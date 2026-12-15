// Sports audit (Dec 2026, plan 01b): R6 top-right Watch shortcut on the sports detail pages, R2 a golf leaderboard row opens the player page.
import { expect, test } from '@playwright/test';
import { signIn, VPS } from './support/sportsLayout';

const tv = VPS.find((v) => v.tv) ?? VPS[0];
// the mock's "today" is ET-ish (now − 5 h); two days back is a finished event (date edge, e2e-testing notes)
const day = (back: number) => new Date(Date.now() - 5 * 3600_000 - back * 86400_000).toISOString().slice(0, 10);

test('R6: the Watch shortcut sits top-right on game and player pages, counts like the hub, and opens Sports > Watch', async ({ page }) => {
  await signIn(page, tv);
  await page.goto('/sports?mockSpeed=6&mockQuiet=0&layout=tv');
  // the hub's count fills in once its first board has loaded (reading it at once could catch the 0 it starts at)
  const count = page.getByTestId('band-count-live').locator('b');
  await expect.poll(async () => Number((await count.innerText()).trim()), { timeout: 15_000 }).toBeGreaterThan(0);
  const hubLive = Number((await count.innerText()).trim());
  await page.goto('/sports/player/nba/100001?mockSpeed=6&mockQuiet=0&layout=tv');
  const sc = page.getByTestId('sports-shortcut');
  await expect(sc).toBeVisible();
  const box = (await sc.boundingBox())!;
  const vw = page.viewportSize()!.width;
  expect(box.x + box.width).toBeGreaterThan(vw * 0.85); // right-aligned
  expect(box.y).toBeLessThan(260); // under the top bar, above the page
  expect(await sc.getAttribute('aria-label')).toContain(`${hubLive} live`);
  await sc.click();
  await expect(page).toHaveURL(/\/sports(\?|$)/);
  await expect.poll(() => page.evaluate(() => sessionStorage.getItem('evsiu.sports.view'))).toBe('watch');
});

test('R6: the hub, league and team pages carry their own counts, so no shortcut there', async ({ page }) => {
  await signIn(page, tv);
  for (const u of ['/sports', '/sports/league/nba', '/sports/team/nba/BOS']) {
    await page.goto(`${u}?mockSpeed=6&mockQuiet=0&layout=tv`);
    await expect(page.locator('main, #root').first()).toBeVisible();
    await page.waitForTimeout(400);
    expect(await page.getByTestId('sports-shortcut').count(), u).toBe(0);
  }
});

test('R2: a golf leaderboard row opens that player page', async ({ page }) => {
  await signIn(page, tv);
  const d = day(2);
  await page.goto(`/sports/event/pga/pga-${d}?d=${d}&layout=tv`);
  const row = page.getByTestId('event-row-0');
  await expect(row).toBeVisible();
  await expect(row).toHaveAttribute('aria-label', /open player page/);
  await row.click();
  await expect(page).toHaveURL(/\/sports\/player\/pga\/3\d{5}/);
});

test('R19: hide-scores hides game results on the player page too (form chart, game log)', async ({ page }) => {
  await signIn(page, tv); // signs in with scores shown
  await page.goto('/sports/player/nba/100001?layout=tv');
  await expect(page.locator('.pp-res').first()).toBeVisible();
  // hide scores (the league page switch flips the profile setting): no result, no score, no win/loss colour
  await page.goto('/sports/league/nba?layout=tv');
  await page.getByTestId('spoiler-toggle').click();
  await expect(page.getByTestId('spoiler-toggle')).toContainText('Scores hidden');
  await page.goto('/sports/player/nba/100001?layout=tv');
  await expect(page.getByTestId('pp-form')).toBeVisible();
  await expect(page.locator('.pp-res')).toHaveCount(0);
  await expect(page.locator('.pp-bar.r-W, .pp-bar.r-L')).toHaveCount(0);
  await expect(page.getByTestId('pp-form').locator('h3')).not.toContainText(/\d+-\d+$/);
});

test('R20: the football drive chart steps drive by drive with the remote', async ({ page }) => {
  await signIn(page, tv);
  const d = day(1);
  await page.goto(`/sports/game/nfl/nfl-${d}-0?layout=tv`);
  const rows = page.getByTestId('mod-football').getByTestId('drive-row');
  await expect(rows.first()).toBeVisible();
  await expect(rows.first()).toHaveAttribute('aria-label', /drive/);
  await page.evaluate(() => (window as unknown as { __evsiuNav: { setFocus: (k: string) => void } }).__evsiuNav.setFocus('GM-drive-0'));
  await expect.poll(() => rows.nth(0).getAttribute('data-focused')).toBe('true');
  await page.keyboard.press('ArrowDown');
  await expect.poll(() => rows.nth(1).getAttribute('data-focused')).toBe('true');
});

test('R2 predictions: the BFF estimates panel is off by default, shows with Win probability on (labelled an estimate with its method), hides with scores hidden', async ({ page }) => {
  await signIn(page, tv); // scores shown
  const open = async () => {
    await page.goto(`/sports/league/nba?layout=tv`);
    await page.getByTestId('league-tab-scores').click();
    await page.getByTestId('day-1').click();
    await page.locator('.sg-card').first().click();
    await expect(page.getByTestId('game-page')).toBeVisible();
  };
  await open();
  await expect(page.locator('.gm-board')).toBeVisible();
  await expect(page.getByTestId('models')).toHaveCount(0);
  const flip = async (key: string, want: string) => {
    await page.goto('/settings/sports');
    const b = page.getByTestId(`setting-${key}`);
    for (let i = 0; i < 3 && !(await b.innerText()).includes(want); i++) await b.click();
    await expect(b).toContainText(want);
  };
  await flip('sportsWinProb', 'On');
  await open();
  const m = page.getByTestId('model-winprob');
  await expect(m).toBeVisible();
  await expect(m).toContainText('Estimate');
  await expect(m.locator('.mk-foot')).not.toBeEmpty();
  await flip('spoilerFree', 'Hidden');
  await open();
  await expect(page.getByTestId('models')).toHaveCount(0);
});

test('R2 photos: a soccer player with a Wikimedia photo shows its credit at the end of the page; other sports show none', async ({ page }) => {
  await signIn(page, tv);
  await page.goto('/sports/player/eng.1/100001?layout=tv');
  await expect(page.getByTestId('pp-credit')).toContainText(/CC BY-SA 4\.0, Wikimedia Commons/);
  await page.goto('/sports/player/nba/100001?layout=tv');
  await expect(page.getByTestId('pp-stage')).toBeVisible();
  await expect(page.getByTestId('pp-credit')).toHaveCount(0);
});

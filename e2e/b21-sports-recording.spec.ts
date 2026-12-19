// Sports v2 › Recording (14 Dec 2026): the Sports page's second view holds the household's recording rules: the teams whose every game is
// recorded, the leagues whose every playoff game is, how long those recordings stay (7 days unless changed), and what the rules have
// scheduled. In the demo the rules run in the browser on the sample boards and guide (the server runs them every 30 min: server/src/sports/
// autorec.ts); the demo's NBA games air on ESPN / ABC / TNT / NBC, the college tournament on none of our channels.
import { expect, test, type Page } from '@playwright/test';
import { go, pinSportsClock, signIn, VPS } from './support/sportsLayout';

test.beforeEach(async ({ context }) => { await pinSportsClock(context); });

const vp = VPS[2]!; // desk1080
const openRecording = async (page: Page, v = vp) => {
  await signIn(page, v);
  await page.getByTestId('setting-sportsV2').click();
  await go(page, '/sports?mockSportsRec=1', v);
  await page.getByTestId('sports-view-recording').click();
  await expect(page.getByTestId('sports-recording')).toBeVisible();
};
const fk = (page: Page) => page.evaluate(() => (window as unknown as { __evsiuNav: { getCurrentFocusKey: () => string } }).__evsiuNav.getCurrentFocusKey());

test('Recording: pick teams league by league; their games on our channels are scheduled, and the picks stay', async ({ page }) => {
  await openRecording(page);
  await expect(page.getByTestId('sports-view-leagues')).toHaveText('Leagues');
  await expect(page.getByTestId('rx-teams')).toContainText('No teams yet');
  await expect(page.getByTestId('rx-upcoming')).toContainText('Pick a team');
  // 7 days kept unless changed
  await expect(page.getByTestId('rx-keep-7')).toHaveAttribute('aria-pressed', 'true');
  await page.getByTestId('rx-league-nba').click();
  const teams = page.locator('[data-testid^="rx-team-nba-"]');
  await expect(teams).not.toHaveCount(0);
  const picked: string[] = [];
  for (let i = 0; i < 8; i++) {
    const t = teams.nth(i);
    picked.push((await t.locator(".rx-name").innerText()).trim());
    await t.click();
    await expect(t).toHaveClass(/\bon\b/);
  }
  await expect(page.locator('[data-testid^="rx-mine-nba-"]')).toHaveCount(8);
  // what they scheduled: each game has one of them in it, on one of our channels
  const up = page.getByTestId('rx-up');
  await expect(up.first()).toBeVisible();
  for (const text of await up.allInnerTexts()) {
    expect(picked.some((n) => text.includes(n)), text).toBe(true);
    expect(text).toMatch(/ESPN|ABC|TNT|NBC/);
  }
  // All recordings: the Live page's Recordings; Back returns to this view
  await page.getByTestId('rx-all-recordings').click();
  await expect(page).toHaveURL(/\/live/);
  await page.goBack();
  await expect(page.getByTestId('sports-recording')).toBeVisible();
  // after a reload: the same picks, the same schedule
  await expect(page.locator('.rx.saving')).toHaveCount(0);
  await page.reload();
  await page.getByTestId('sports-view-recording').click();
  await expect(page.locator('[data-testid^="rx-mine-nba-"]')).toHaveCount(8);
  await expect(page.getByTestId('rx-up').first()).toBeVisible();
  // a chip's × stops a team
  await page.locator('[data-testid^="rx-mine-nba-"]').first().click();
  await expect(page.locator('[data-testid^="rx-mine-nba-"]')).toHaveCount(7);
});

test('Recording: every playoff game of a league, and the days kept', async ({ page }) => {
  await openRecording(page);
  // the demo's college tournament is a playoff; our guide doesn't list it, so the page says where it airs
  await page.getByTestId('rx-playoffs-mens-college-basketball').click();
  await expect(page.getByTestId('rx-playoffs-mens-college-basketball')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByTestId('rx-missing').first()).toBeVisible();
  await expect(page.getByTestId('rx-missing').first()).toContainText(/Airs on |No broadcast/);
  // the days kept: one choice at a time, remembered
  await page.getByTestId('rx-keep-14').click();
  await expect(page.getByTestId('rx-keep-14')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByTestId('rx-keep-7')).toHaveAttribute('aria-pressed', 'false');
  await expect(page.locator('.rx.saving')).toHaveCount(0);
  await page.reload();
  await page.getByTestId('sports-view-recording').click();
  await expect(page.getByTestId('rx-keep-14')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByTestId('rx-playoffs-mens-college-basketball')).toHaveAttribute('aria-pressed', 'true');
  // the chosen chip reads: dark ink on a light pill, in Chrome's full glass too
  await page.evaluate(() => { const h = document.documentElement; h.classList.remove('glass-lite'); h.dataset.glass = 'full'; h.dataset.fx = 'full'; });
  const ink = await page.getByTestId('rx-keep-14').evaluate((e) => {
    const c = getComputedStyle(e);
    const lum = (rgb: string) => { const [r, g, b] = rgb.match(/[\d.]+/g)!.map(Number); return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!; };
    return lum(c.backgroundImage.match(/rgba?\([^)]+\)/)?.[0] ?? c.backgroundColor) - lum(c.color);
  });
  expect(ink).toBeGreaterThan(120);
});

test('Recording with the remote: Down from the switch goes into the page', async ({ page }) => {
  await openRecording(page, VPS[0]!);
  await page.evaluate(() => (window as unknown as { __evsiuNav: { setFocus: (k: string) => void } }).__evsiuNav.setFocus('SPORTS-view-recording'));
  await page.keyboard.press('ArrowDown');
  await expect.poll(() => fk(page)).toMatch(/^RX-/);
  // OK on a chosen team's chip stops it; the focus goes to its league (it was the only one), not into nothing
  await page.getByTestId('rx-league-nba').click();
  await page.locator('[data-testid^="rx-team-nba-"]').first().click();
  const chip = page.locator('[data-testid^="rx-mine-nba-"]');
  await expect(chip).toHaveCount(1);
  await expect(page.locator('.rx.saving')).toHaveCount(0);
  const key = (await chip.getAttribute('data-fk'))!;
  await page.evaluate((k) => (window as unknown as { __evsiuNav: { setFocus: (k: string) => void } }).__evsiuNav.setFocus(k), key);
  await page.keyboard.press('Enter');
  await expect(chip).toHaveCount(0);
  await expect.poll(() => fk(page)).toBe('RX-lg-nba');
});

test('a kids profile has no Recording view', async ({ page }) => {
  await page.goto('/profiles');
  await page.evaluate(() => localStorage.clear());
  await page.goto('/profiles');
  await page.getByTestId('profile-kids').click();
  await expect(page.getByTestId('home')).toBeVisible();
  await page.goto('/settings');
  const v2 = page.getByTestId('setting-sportsV2');
  if (await v2.count()) await v2.click();
  await go(page, '/sports', vp);
  await expect(page.getByTestId('sports-page')).toBeVisible();
  await expect(page.getByTestId('sports-view-recording')).toHaveCount(0);
});

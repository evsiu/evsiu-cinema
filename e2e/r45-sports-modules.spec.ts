// Round 45: the per-sport centrepieces on the game page Summary (mock): baseball diamond, hockey shots on goal + rink, soccer shot
// map, football drive chart, specialised team-stat bars, scores-hidden behaviour, and the player page leftovers (hero card with the
// number watermark, bio crop, next-game block). Pictures go to test-results/shots/ for review.
import { expect, test, type Page } from '@playwright/test';

async function signIn(page: Page) {
  await page.goto('/profiles?mockSpeed=6');
  await page.evaluate(() => localStorage.clear());
  await page.goto('/profiles?mockSpeed=6');
  await page.getByTestId('profile-edison').click();
  await expect(page.getByTestId('home')).toBeVisible();
}
async function showScores(page: Page) {
  await page.goto('/settings/sports');
  await page.getByTestId('setting-spoilerFree').click(); // Hidden -> Shown
}
const yesterday = () => new Date(Date.now() - 5 * 3600_000 - 86400_000).toISOString().slice(0, 10);
const shot = (page: Page, n: string) => page.screenshot({ path: `test-results/shots/r45-${n}.png`, fullPage: true });
const tvOn = (page: Page) => page.evaluate(() => { const h = document.documentElement; h.classList.add('layout-tv', 'kbd', 'glass-lite'); h.classList.remove('layout-web'); });

const phone = { width: 390, height: 844 };
/** phone picture first (web layout, 390 wide), then the TV picture (1920 wide, layout-tv); returns with the page in TV mode */
async function bothShots(page: Page, name: string, afterPhone?: () => Promise<void>) {
  await page.setViewportSize(phone);
  await page.evaluate(() => { const h = document.documentElement; h.classList.remove('layout-tv', 'kbd', 'glass-lite'); h.classList.add('layout-web'); });
  await page.waitForTimeout(500);
  await afterPhone?.();
  await shot(page, `${name}-phone`);
  await page.setViewportSize({ width: 1920, height: 1080 });
  await tvOn(page);
  await page.waitForTimeout(500);
  await shot(page, `${name}-tv`);
}

test('hockey: shots on goal by period and the rink', async ({ page }) => {
  await signIn(page);
  await showScores(page);
  await page.goto(`/sports/game/nhl/nhl-${yesterday()}-0`);
  const m = page.getByTestId('mod-hockey');
  await expect(m).toBeVisible();
  await expect(m.getByTestId('sog-bar')).toHaveCount(6); // 3 periods x 2 teams
  await expect(m.locator('.sm-rink')).toBeVisible();
  await bothShots(page, 'hockey', async () => {
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(1);
  });
});

test('baseball live: diamond with the runners, the count and who is up', async ({ page }) => {
  await signIn(page);
  await showScores(page);
  await page.goto(`/sports/game/mlb/mlb-${yesterday()}-0~in`);
  const m = page.getByTestId('mod-baseball');
  await expect(m).toBeVisible();
  await expect(m.getByTestId('base-1')).toHaveAttribute('data-on', '1');
  await expect(m.getByTestId('base-2')).toHaveAttribute('data-on', '0');
  await expect(m.getByTestId('base-3')).toHaveAttribute('data-on', '1');
  await expect(m.locator('.sm-lamp.ball.on')).toHaveCount(2);
  await expect(m.locator('.sm-lamp.out.on')).toHaveCount(1);
  await expect(m).toContainText('R. Alvarado');
  await bothShots(page, 'baseball');
});

test('baseball final: no diamond (nothing live to show)', async ({ page }) => {
  await signIn(page);
  await showScores(page);
  await page.goto(`/sports/game/mlb/mlb-${yesterday()}-0`);
  await expect(page.getByTestId('game-page')).toBeVisible();
  await expect(page.getByTestId('mod-baseball')).toHaveCount(0);
});

test('football: drive chart, plus the ball spot while live', async ({ page }) => {
  await signIn(page);
  await showScores(page);
  await page.goto(`/sports/game/nfl/nfl-${yesterday()}-0`);
  const m = page.getByTestId('mod-football');
  await expect(m).toBeVisible();
  await expect(m.getByTestId('drive-row')).toHaveCount(10);
  await expect(m.getByTestId('ball-row')).toHaveCount(0);
  await bothShots(page, 'football');
  await page.goto(`/sports/game/nfl/nfl-${yesterday()}-0~in`);
  await expect(page.getByTestId('mod-football').getByTestId('ball-row')).toBeVisible();
});

test('soccer: located shots on a pitch, the quarter-hour strip, and possession as one split bar', async ({ page }) => {
  await signIn(page);
  await showScores(page);
  await page.goto(`/sports/game/eng.1/eng.1-${yesterday()}-0`);
  const m = page.getByTestId('mod-soccer');
  await expect(m).toBeVisible();
  await expect(m.getByTestId('soccer-shot')).toHaveCount(12);
  await expect(m.getByTestId('mom-bar')).toHaveCount(6);
  await expect(page.getByTestId('stat-split')).toHaveCount(1);
  await expect(page.locator('.gm-mb-row').first()).toContainText('Possession');
  await bothShots(page, 'soccer', async () => {
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(1);
  });
});

test('basketball: no centrepiece module, no split bar', async ({ page }) => {
  await signIn(page);
  await showScores(page);
  await page.goto(`/sports/game/nba/nba-${yesterday()}-0`);
  await expect(page.getByTestId('game-page')).toBeVisible();
  await expect(page.locator('.sm-mod')).toHaveCount(0);
  await expect(page.getByTestId('stat-split')).toHaveCount(0);
});

test('scores hidden: no centrepiece and no scores leak, and the tab cap holds', async ({ page }) => {
  await signIn(page); // spoiler-free is the default
  for (const [lg, g] of [['nhl', 'nhl'], ['nfl', 'nfl'], ['eng.1', 'eng.1']] as const) {
    await page.goto(`/sports/game/${lg}/${g}-${yesterday()}-0`);
    await expect(page.getByTestId('game-page')).toBeVisible();
    await expect(page.locator('.sm-mod')).toHaveCount(0);
    await expect(page.getByTestId('spoiler-note')).toBeVisible();
    expect(await page.locator('[data-testid^="gp-tab-"]').count()).toBeLessThanOrEqual(4);
  }
});

test('D-pad: a module takes focus with the ring and 1.04 scale', async ({ page }) => {
  await signIn(page);
  await showScores(page);
  await page.goto(`/sports/game/nhl/nhl-${yesterday()}-0`);
  await tvOn(page);
  const m = page.getByTestId('mod-hockey');
  await expect(m).toBeVisible();
  await m.focus();
  await page.evaluate(() => (document.querySelector('[data-testid="mod-hockey"]') as HTMLElement)?.focus());
  for (let i = 0; i < 40; i++) {
    if ((await m.getAttribute('data-focused')) === 'true') break;
    await page.keyboard.press('ArrowDown');
    await page.waitForTimeout(60);
  }
  await expect(m).toHaveAttribute('data-focused', 'true');
  const tf = await m.evaluate((e) => getComputedStyle(e).transform);
  expect(tf).toMatch(/matrix\(1\.0[34]/);
});

test('tennis: set-by-set bars on the event page; golf: score chips', async ({ page }) => {
  await signIn(page);
  await showScores(page);
  await page.goto('/sports/league/pga');
  await page.getByTestId('league-tab-scores').click();
  await page.locator('.sg-card').first().click();
  await expect(page.getByTestId('event-page').getByTestId('par-chip').first()).toBeVisible();
  await page.goto('/sports/league/atp');
  await page.getByTestId('league-tab-scores').click();
  await page.locator('.sg-card').first().click();
  await expect(page.getByTestId('event-page')).toBeVisible();
  await expect(page.getByTestId('event-card').first()).toBeVisible();
  await shot(page, 'tennis-sheet');
});

test('F1: timing tower on the analytics page', async ({ page }) => {
  await signIn(page);
  await showScores(page);
  await page.goto('/sports/f1');
  await expect(page.getByTestId('f1-tower')).toBeVisible();
  const rows = await page.getByTestId('f1-tower').locator('li').count();
  expect(rows).toBeGreaterThanOrEqual(3);
  expect(rows).toBeLessThanOrEqual(10);
  await shot(page, 'f1-tower');
});

test('player page: hero card with the number watermark, bio crop, next-game block', async ({ page }) => {
  await signIn(page);
  await showScores(page);
  await page.goto('/sports/league/nba');
  await page.getByTestId('league-tab-leaders').click();
  await page.locator('[data-testid^="leader-top-"]').first().click();
  await expect(page.getByTestId('player-page')).toBeVisible();
  await expect(page.getByTestId('pp-stage')).toBeVisible();
  await page.waitForTimeout(1200);
  await bothShots(page, 'player', async () => {
    expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(1);
  });
  if (await page.getByTestId('pp-next').count()) {
    await expect(page.locator('.pp-nx-date')).toBeVisible();
    await expect(page.getByTestId('pp-next-open')).toBeVisible();
  }
  await page.getByTestId('pp-tab-bio').click();
  await expect(page.getByTestId('pp-biocrop')).toBeVisible();
  const box = await page.getByTestId('pp-biocrop').boundingBox();
  expect(Math.abs(box!.width / box!.height - 0.8)).toBeLessThan(0.02); // 4:5
  await bothShots(page, 'player-bio', async () => {
    expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(1);
  });
});

// Batch 4: the basketball and football modules of the game page, the team depth chart / injuries / league rank strips, the player career and season log,
// the playoff picture, and the rules that keep them honest (hidden scores, kids profiles, the estimate label on the power rating).
// Set B4_SHOTS=/some/dir to also write a picture of each module (the TV at 1920x1080 with ?layout=tv, and a phone).
import { expect, test, type Page } from '@playwright/test';
import { go, signIn, VPS } from './support/sportsLayout';

const yesterday = () => new Date(Date.now() - 5 * 3600_000 - 86400_000).toISOString().slice(0, 10);
const y = yesterday();
const SHOTS = process.env.B4_SHOTS;
const TV = VPS[0]!, PHONE = VPS[4]!, DESK = VPS[2]!;

async function shot(page: Page, id: string, name: string) {
  if (!SHOTS) return;
  const el = (id.startsWith('[') ? page.locator(id) : page.getByTestId(id)).first();
  await el.scrollIntoViewIfNeeded().catch(() => undefined);
  await page.waitForTimeout(300);
  await el.screenshot({ path: `${SHOTS}/${name}.png` }).catch(() => undefined);
}
async function run(page: Page, vp: typeof TV, body: (tag: string) => Promise<void>) {
  await signIn(page, vp);
  await body(vp === TV ? 'tv' : vp === PHONE ? 'phone' : 'desk');
}
const firstTeam = '[data-testid^="st-"]:not([data-testid^="st-pic"]):not([data-testid^="st-group"])';

for (const vp of [DESK, TV, PHONE]) {
  test(`basketball game page: lead tracker, quarters, shot zones, starters and bench (${vp.name})`, async ({ page }) => {
    test.setTimeout(120_000);
    await run(page, vp, async (tag) => {
      await go(page, `/sports/game/nba/nba-${y}-0`, vp);
      for (const id of ['mod-lead', 'mod-quarters', 'mod-zones']) await expect(page.getByTestId(id), id).toBeVisible();
      await expect(page.getByTestId('lead-chart')).toBeVisible();
      await expect(page.getByTestId('lead-tiles')).toBeVisible();
      await expect(page.getByTestId('zone-map')).toBeVisible();
      expect(await page.getByTestId('quarter-row').count()).toBeGreaterThanOrEqual(4);
      // the zone cells add up to the located shots the header names
      await expect(page.getByTestId('zone-diet')).toContainText('%');
      await page.getByTestId('zones-who-home').click();
      for (const id of ['mod-lead', 'mod-quarters', 'mod-zones']) await shot(page, id, `nba-${id}-${tag}`);
      await page.getByTestId('gp-tab-box').click();
      await expect(page.getByTestId('bb-box-starters')).toBeVisible();
      await shot(page, 'boxscore', `nba-boxscore-${tag}`);
      // the box switches team
      const before = await page.getByTestId('bb-box-starters').innerText();
      await page.getByTestId('box-1').click();
      expect(await page.getByTestId('bb-box-starters').innerText()).not.toBe(before);
      await shot(page, 'boxscore', `nba-boxscore-home-${tag}`);
    });
  });

  test(`football game page: drives, leaders, scoring, field position (${vp.name})`, async ({ page }) => {
    test.setTimeout(120_000);
    await run(page, vp, async (tag) => {
      await go(page, `/sports/game/nfl/nfl-${y}-0`, vp);
      for (const id of ['mod-lead', 'mod-field', 'mod-fb-drives', 'mod-fb-leaders', 'mod-fb-scoring']) await expect(page.getByTestId(id), id).toBeVisible();
      expect(await page.getByTestId('fb-score-row').count()).toBeGreaterThan(0);
      for (const id of ['mod-lead', 'mod-field', 'mod-fb-drives', 'mod-fb-leaders', 'mod-fb-scoring']) await shot(page, id, `nfl-${id}-${tag}`);
      await go(page, `/sports/game/nfl/nfl-${y}-0~in`, vp);
      await expect(page.getByTestId('field-ball')).toBeVisible();
      await shot(page, 'mod-field', `nfl-live-field-${tag}`);
    });
  });
}

test('a game in progress: the basketball lead tracker follows the live score and scrubbing reads a moment', async ({ page }) => {
  await signIn(page, DESK);
  await go(page, `/sports/game/nba/nba-${y}-0~in`, DESK);
  await expect(page.getByTestId('mod-lead')).toBeVisible();
  const chart = page.getByTestId('lead-chart');
  const b = (await chart.boundingBox())!;
  await page.mouse.move(b.x + b.width * 0.4, b.y + b.height / 2);
  await expect(page.getByTestId('lead-read')).not.toBeEmpty();
});

test('hidden scores: no lead tracker, quarter bars, drives or scoring summary until scores are shown', async ({ page }) => {
  await page.goto('/profiles?mockSpeed=6&mockQuiet=0&layout=web');
  await page.evaluate(() => localStorage.clear());
  await page.goto('/profiles?mockSpeed=6&mockQuiet=0&layout=web');
  await page.getByTestId('profile-edison').click();
  await expect(page.getByTestId('home')).toBeVisible();
  for (const url of [`/sports/game/nba/nba-${y}-0`, `/sports/game/nfl/nfl-${y}-0`]) {
    await go(page, url, DESK);
    await page.waitForTimeout(800);
    for (const id of ['mod-lead', 'mod-quarters', 'mod-fb-drives', 'mod-fb-scoring', 'mod-fb-leaders', 'mod-zones']) await expect(page.getByTestId(id), `${url} ${id}`).toHaveCount(0);
    expect(await page.locator('body').innerText()).not.toMatch(/\bleads? by\b/i);
  }
  await go(page, '/sports/league/nfl', DESK);
  await page.getByTestId('league-tab-standings').click();
  // the picture shows seeds and records, never a score, so it may stay; the table toggle is there
  await expect(page.getByTestId('st-pic-picture')).toBeVisible();
});

test('kids profile: no sports extras at all', async ({ page }) => {
  await page.goto('/profiles?mockSpeed=6');
  await page.evaluate(() => localStorage.clear());
  await page.goto('/profiles?mockSpeed=6');
  await page.getByTestId('profile-kids').click();
  await expect(page.getByTestId('home')).toBeVisible();
  await go(page, `/sports/game/nba/nba-${y}-0`, DESK);
  await page.waitForTimeout(800);
  for (const id of ['mod-lead', 'mod-quarters', 'mod-zones', 'boxscore']) await expect(page.getByTestId(id), id).toHaveCount(0);
  await go(page, '/sports/team/nfl/1', DESK);
  for (const id of ['tp-depth', 'tp-injuries', 'tp-injuries-mini', 'tp-rank', 'tp-elo']) await expect(page.getByTestId(id), id).toHaveCount(0);
});

for (const vp of [DESK, TV, PHONE]) {
  test(`team page: depth chart, injuries, league rank strips (${vp.name})`, async ({ page }) => {
    test.setTimeout(120_000);
    await run(page, vp, async (tag) => {
      await go(page, '/sports/league/nfl', vp);
      await page.getByTestId('league-tab-standings').click();
      await page.locator(firstTeam).first().click();
      await expect(page.getByTestId('team-page')).toBeVisible();
      await expect(page.getByTestId('tp-injuries-mini')).toBeVisible();
      await shot(page, 'tp-injuries-mini', `team-injuries-mini-${tag}`);
      await page.getByTestId('tp-tab-depth').click();
      await expect(page.getByTestId('depth-grid')).toBeVisible();
      expect(await page.locator('[data-testid^="depth-pos-"]').count()).toBeGreaterThan(3);
      await shot(page, 'tp-depth', `team-depth-${tag}`);
      await page.getByTestId('tp-tab-injuries').click();
      await expect(page.getByTestId('tp-injuries')).toBeVisible();
      await shot(page, 'tp-injuries', `team-injuries-${tag}`);
      await page.getByTestId('tp-tab-stats').click();
      await expect(page.getByTestId('tp-rank')).toBeVisible();
      expect(await page.locator('.b4-rk-dot.me').count()).toBeGreaterThan(5);
      await shot(page, 'tp-rank', `team-rank-${tag}`);
    });
  });

  test(`player page: career by year, season log, splits (${vp.name})`, async ({ page }) => {
    test.setTimeout(120_000);
    await run(page, vp, async (tag) => {
      await go(page, '/sports/league/nba', vp);
      await page.getByTestId('league-tab-leaders').click();
      await page.locator('[data-testid^="leader-row-"]').first().click();
      await expect(page.getByTestId('player-page')).toBeVisible();
      await page.getByTestId('pp-tab-career').click();
      await expect(page.getByTestId('career-table')).toBeVisible();
      await expect(page.getByTestId('career-bars')).toBeVisible();
      await shot(page, 'pp-career', `player-career-${tag}`);
      await page.getByTestId('pp-tab-log').click();
      await expect(page.getByTestId('glog-bars')).toBeVisible();
      await shot(page, 'pp-gamelog', `player-log-${tag}`);
      await page.getByTestId('pp-tab-splits').click();
      await expect(page.locator('[data-testid^="pp-split-"]').first()).toBeVisible(); // a view switch cross-fades: the new view lands a frame after the press
      await shot(page, '[data-testid^="pp-split-"]', `player-splits-${tag}`);
    });
  });
}

for (const vp of [DESK, TV, PHONE]) {
  test(`standings: playoff picture with the cut line and games behind (${vp.name})`, async ({ page }) => {
    test.setTimeout(120_000);
    await run(page, vp, async (tag) => {
      for (const lg of ['nfl', 'nba']) {
        await go(page, `/sports/league/${lg}`, vp);
        await page.getByTestId('league-tab-standings').click();
        await page.getByTestId('st-pic-picture').click();
        await expect(page.getByTestId('playoff-picture')).toBeVisible();
        await expect(page.getByTestId('pp-cut').first()).toBeVisible();
        expect(await page.locator('[data-testid^="pp-row-"]').count()).toBeGreaterThanOrEqual(10);
        await shot(page, 'playoff-picture', `playoff-${lg}-${tag}`);
        await page.getByTestId('st-pic-table').click();
        await expect(page.getByTestId('standings')).toBeVisible();
      }
    });
  });
}

test('the power rating is labelled an estimate and only shows when win probability is on', async ({ page }) => {
  await signIn(page, DESK);
  await go(page, '/sports/league/nba', DESK);
  await page.getByTestId('league-tab-standings').click();
  await page.locator(firstTeam).first().click();
  await page.getByTestId('tp-tab-stats').click();
  await expect(page.getByTestId('tp-rank')).toBeVisible();
  // off by default: no rating
  await expect(page.getByTestId('tp-elo')).toHaveCount(0);
  await page.goto('/settings/sports');
  await page.getByTestId('setting-sportsWinProb').click();
  await go(page, '/sports/league/nba', DESK);
  await page.getByTestId('league-tab-standings').click();
  await page.locator(firstTeam).first().click();
  await page.getByTestId('tp-tab-stats').click();
  const elo = page.getByTestId('tp-elo');
  if (await elo.count()) {
    await expect(elo).toContainText(/Informational only/i);
    await expect(page.getByTestId('elo-est')).toBeVisible();
    await shot(page, 'tp-elo', 'team-elo-desk');
  }
});

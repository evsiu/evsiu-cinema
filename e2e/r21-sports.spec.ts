// Round 21: the Sports hub (mock): league picker, day strip, game cards with badges, the detail sheet and following a team,
// standings, headlines, spoiler-free scores, and the library below.
import { expect, test, type Page } from '@playwright/test';

async function signIn(page: Page) {
  await page.goto('/profiles?mockSpeed=6');
  await page.evaluate(() => localStorage.clear());
  await page.goto('/profiles?mockSpeed=6');
  await page.getByTestId('profile-edison').click();
  await expect(page.getByTestId('home')).toBeVisible();
}

async function openLeague(page: Page, id: string, tab: 'overview' | 'scores' | 'standings' | 'leaders' | 'news' = 'scores') {
  await page.goto('/sports');
  await page.getByTestId('sports-view-scores').click();
  await page.getByTestId(`league-${id}`).click();
  await expect(page.getByTestId('league-page')).toBeVisible();
  if (tab !== 'overview') await page.getByTestId(`league-tab-${tab}`).click();
}

test('hub: leagues, scores with team badges, day strip, empty-day message', async ({ page }) => {
  await signIn(page);
  await page.goto('/sports');
  await page.getByTestId('sports-view-scores').click();
  await expect(page.getByTestId('sports-leagues')).toBeVisible();
  await expect(page.getByTestId('league-nfl')).toBeVisible();
  await openLeague(page, 'nfl', 'overview');
  await expect(page.locator('.sg-card').first()).toBeVisible();
  await expect(page.locator('.sg-card .tb').first()).toBeVisible();
  await openLeague(page, 'nba');
  await page.getByTestId('day-2').click();
  await expect(page.locator('.sg-card.k-pre').first()).toBeVisible();
  await page.getByTestId('day--2').click();
  await expect(page.locator('.sg-card.k-post').first()).toBeVisible();
});

test('every sport shape renders: a field (F1), a fight card (UFC), a tennis draw, soccer', async ({ page }) => {
  await signIn(page);
  await openLeague(page, 'f1');
  await expect(page.locator('.sg-field li').first()).toBeVisible();
  await openLeague(page, 'ufc');
  await expect(page.locator('.sg-bouts li').first()).toBeVisible();
  await openLeague(page, 'atp');
  await expect(page.locator('.sg-bouts li').first()).toBeVisible();
  await openLeague(page, 'eng.1');
  await expect(page.locator('.sg-card .sg-side').first()).toBeVisible();
});

test('spoiler-free hides scores in the hub; turning it off shows them', async ({ page }) => {
  await signIn(page);
  await openLeague(page, 'nba');
  // two days back: between midnight UTC and midnight US Eastern "yesterday" is still the games' own day (live, not final)
  await page.getByTestId('day--2').click();
  await expect(page.locator('.sg-card.k-post .sg-score').first()).toHaveText('·');
  await page.getByTestId('spoiler-toggle').click();
  await expect(page.locator('.sg-card.k-post .sg-score').first()).not.toHaveText('·');
});

test('game page: opens from a score, shows the panels, follow a team, it is first in Scores and highlighted in Standings', async ({ page }) => {
  await signIn(page);
  await openLeague(page, 'nba');
  await page.getByTestId('spoiler-toggle').click(); // scores shown
  await page.getByTestId('day--1').click();
  await page.locator('.sg-card').first().click();
  await expect(page.getByTestId('game-page')).toBeVisible();
  await expect(page.getByTestId('linescore')).toBeVisible();
  await expect(page.getByTestId('leaders')).toBeVisible();
  await expect(page.getByTestId('winprob')).toHaveCount(0); // win probability is opt-in (Settings → Sports data), off by default
  // one tab at a time instead of one long page
  await expect(page.getByTestId('game-strip')).toBeVisible();
  await expect(page.getByTestId('teamstats')).toBeVisible();
  expect(await page.locator('[data-testid^="gp-tab-"]').count()).toBeLessThanOrEqual(4);
  await page.getByTestId('gp-tab-plays').click();
  await expect(page.getByTestId('timeline')).toBeVisible();
  await expect(page.getByTestId('linescore')).toHaveCount(0);
  await page.getByTestId('gp-tab-box').click();
  await expect(page.getByTestId('boxscore')).toBeVisible();
  await expect(page.getByTestId('game-strip')).toBeVisible();
  await page.getByTestId('gp-tab-overview').click();
  await page.locator('[data-testid^="follow-"]').first().click();
  await expect(page.locator('[data-testid^="follow-"]').first()).toContainText('Following');
  await page.getByTestId('game-back').click();
  await page.getByTestId('league-tab-scores').click();
  await page.getByTestId('day--1').click();
  await expect(page.getByText('Your teams')).toBeVisible();
  await page.getByTestId('league-tab-standings').click();
  await expect(page.locator('.st-row.fav')).toHaveCount(1);
});

test('game page honours spoiler-free: scores, plays and box score stay hidden until revealed', async ({ page }) => {
  await signIn(page);
  await openLeague(page, 'nba');
  await page.getByTestId('day--1').click();
  await page.locator('.sg-card').first().click();
  await expect(page.getByTestId('spoiler-note')).toBeVisible();
  await expect(page.getByTestId('timeline')).toHaveCount(0);
  await page.getByTestId('game-reveal').click();
  await page.getByTestId('gp-tab-plays').click();
  await expect(page.getByTestId('timeline')).toBeVisible();
});

test('standings and headlines tabs', async ({ page }) => {
  await signIn(page);
  await openLeague(page, 'eng.1', 'standings');
  await expect(page.locator('.st-row').first()).toBeVisible();
  await page.getByTestId('league-tab-news').click();
  await expect(page.getByTestId('news-0')).toBeVisible();
  // ESPN publishes rankings, not standings, for UFC and tennis: the same tab is there, called Rankings
  await page.goBack();
  await openLeague(page, 'ufc', 'overview');
  await expect(page.getByTestId('league-tab-standings')).toHaveText('Rankings');
  await openLeague(page, 'atp', 'overview');
  await expect(page.getByTestId('league-tab-standings')).toHaveText('Rankings');
});

test('kids profile sees no scores', async ({ page }) => {
  await page.goto('/profiles?mockSpeed=6');
  await page.evaluate(() => localStorage.clear());
  await page.goto('/profiles?mockSpeed=6');
  const kid = page.getByTestId('profile-kids');
  await expect(kid).toBeVisible();
  {
    await kid.click();
    await expect(page.getByTestId('home')).toBeVisible();
    await openLeague(page, 'nba', 'scores');
    await expect(page.getByTestId('sports-empty')).toBeVisible();
  }
});

test('Live: category rail filters the guide and channels; segmented tabs still switch views', async ({ page }) => {
  await signIn(page);
  await page.goto('/live/channels');
  await expect(page.getByTestId('channel-tiles')).toBeVisible();
  const all = await page.locator('.channel-tile').count();
  await page.getByTestId('live-groups').click(); // the filters live in one "All channels ▾" menu
  await page.getByTestId('live-group-Kids').click();
  // the filter applies inside the tab cross-fade (nav/pageFade.ts fadeSwap): a frame after the click, not in it
  await expect.poll(() => page.locator('.channel-tile').count()).toBeLessThan(all);
  expect(await page.locator('.channel-tile').count()).toBeGreaterThan(0);
  await page.getByTestId('live-groups').click();
  await page.getByTestId('live-group-all').click();
  await expect(page.locator('.channel-tile')).toHaveCount(all);
  await page.getByTestId('live-tab-recordings').click();
  await expect(page.getByTestId('live-groups')).toHaveCount(0);
});

test('team page: from the game page and from Standings; schedule, results, follow', async ({ page }) => {
  await signIn(page);
  await openLeague(page, 'nba');
  await page.getByTestId('day--1').click();
  await page.locator('.sg-card').first().click();
  await page.locator('[data-testid^="team-link-"]').first().click();
  await expect(page.getByTestId('team-page')).toBeVisible();
  await page.getByTestId('tp-tab-schedule').click();
  await expect(page.getByTestId('tp-results').locator('[data-testid^="tp-game-"]').first()).toBeVisible();
  await expect(page.getByTestId('tp-next').locator('[data-testid^="tp-game-"]').first()).toBeVisible();
  await page.getByTestId('team-follow').click();
  await expect(page.getByTestId('team-follow')).toContainText('Following');
  await page.locator('[data-testid^="tp-game-"]').first().click();
  await expect(page.getByTestId('game-page')).toBeVisible();
  // from a Standings row
  await openLeague(page, 'nba');
  await page.getByTestId('league-tab-standings').click();
  // only the team name opens the team page (the row itself is data, friend's notes 11 Dec)
  await page.locator('.st-row .row-link').first().click();
  await expect(page.getByTestId('team-page')).toBeVisible();
});

test('Live: star favorites a channel from its tile; Search finds live channels by name', async ({ page }) => {
  await signIn(page);
  await page.goto('/live/channels');
  const first = page.locator('[data-testid^="fav-"]').first();
  await expect(first).toBeVisible();
  const before = await first.getAttribute('aria-pressed');
  await first.click();
  await expect(page.locator('[data-testid^="fav-"]').first()).not.toHaveAttribute('aria-pressed', before ?? 'false');
  const name = (await page.locator('.channel-tile .ct-name').first().textContent())!.trim().split(/\s+/).slice(-1)[0]!;
  await page.goto('/search');
  await page.getByTestId('search-input').fill(name);
  await expect(page.getByTestId('search-channels')).toBeVisible();
});

test('Live guide: a channel with no programme data still gets a "Live" block', async ({ page }) => {
  await signIn(page);
  await page.goto('/live');
  await expect(page.getByTestId('live-page')).toBeVisible();
  await expect(page.locator('.guide2-row').first()).toBeVisible();
});

test('Sports → Watch: live sports channels, coming up with Record, recordings; switching to Scores and back', async ({ page }) => {
  await signIn(page);
  await page.goto('/sports');
  await page.getByTestId('sports-view-watch').click(); // the hub opens on Home (the live band); Watch is one tap away
  await expect(page.getByTestId('sports-timeline')).toBeVisible();
  await expect(page.locator('.tl-tile.k-live').first()).toBeVisible();
  // an upcoming airing carries Record; selecting it schedules it
  await page.getByTestId('tl-jump-future').click();
  const soon = page.locator('.tl-tile.k-soon:not(.s-scheduled)').first();
  if (await soon.count()) {
    await soon.click();
    await expect(page.getByText(/Recording “/).first()).toBeVisible();
  }
  await page.getByTestId('sports-view-scores').click();
  await expect(page.getByTestId('sports-leagues')).toBeVisible();
  // the Leagues directory is its own view: the rail belongs to Watch
  await expect(page.getByTestId('sports-timeline')).toHaveCount(0);
  await page.getByTestId('sports-view-watch').click();
  await expect(page.getByTestId('sports-timeline')).toBeVisible();
  // a live tile plays the channel
  await page.getByTestId('tl-jump-live').click();
  await page.locator('.tl-tile.k-live').first().click();
  await expect(page).toHaveURL(/\/play\//);
});

test('league pages: hero, leaders and the Olympics page', async ({ page }) => {
  await signIn(page);
  await openLeague(page, 'nba', 'overview');
  await expect(page.getByTestId('mini-table')).toBeVisible();
  await page.getByTestId('league-tab-leaders').click();
  await expect(page.getByTestId('leaders').locator('.lg-leader').first()).toBeVisible();
  await page.goto('/sports');
  await page.getByTestId('sports-view-scores').click();
  await page.getByTestId('league-olympics').click();
  await expect(page.getByTestId('olympics-page')).toBeVisible();
  await expect(page.getByTestId('oly-countdown')).toBeVisible();
  // out of season (no Games are on in the mock clock): a countdown to the next Games, the calendar and the sports list, no empty page
  await expect(page.getByTestId('oly-clock')).toBeVisible();
  await expect(page.getByTestId('oly-countdown')).toContainText('Los Angeles 2028');
  await expect(page.getByTestId('oly-day')).toHaveCount(0);
  expect(await page.locator('[data-testid^="oly-game-"]').count()).toBeGreaterThan(1);
  await page.getByTestId('oly-game-para-la28').click();
  await expect(page.getByTestId('oly-countdown')).toContainText('Paralympics');
  expect(await page.getByTestId('oly-tags').locator('span').count()).toBeGreaterThan(10);
  await page.getByTestId('oly-kind-winter').click();
  await expect(page.getByTestId('oly-tags')).toContainText('Curling');
  const over = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  expect(over).toBeLessThanOrEqual(1);
});

test('Olympics page: phone width stays inside the screen', async ({ browser }) => {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const page = await ctx.newPage();
  await signIn(page);
  await page.goto('/sports/olympics');
  await expect(page.getByTestId('oly-clock')).toBeVisible();
  const over = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  expect(over).toBeLessThanOrEqual(1);
  await ctx.close();
});

test('redesign: Scores ends with a standings footer; phone header clears the top bar', async ({ browser }) => {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const page = await ctx.newPage();
  await signIn(page);
  await openLeague(page, 'nba', 'scores');
  await expect(page.getByTestId('scores-standings')).toBeVisible();
  expect(await page.getByTestId('scores-standings').getByTestId('mini-table').locator('.lg-mini-row').count()).toBeLessThanOrEqual(8); // the footer is capped at MiniTable's limit (8); it was 5 only while the mock NBA table had 5 rows a side (batch 4 pads it to 12 for the playoff picture)
  // at the top of the page the back button sits below the app's top bar (no overlap with the logo). Playwright scrolls the page itself when the
  // tab can't be tapped yet (the page-change animation covers it), and the page then stays there: a tap passes through the faded logo
  await page.evaluate(() => window.scrollTo(0, 0));
  const back = await page.getByTestId('league-back').boundingBox();
  expect(back!.y).toBeGreaterThan(56);
  await ctx.close();
});

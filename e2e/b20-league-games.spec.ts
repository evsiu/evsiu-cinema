// Sports v2 league page, Games tab (14 Dec 2026): the first tab is "Games", one list of the league's games read top to bottom in the order
// they start (past, recorded ones marked, above; live and next below), opening on "now" with the games before it in sight above. With the
// remote, Down from the tabs lands on "now" and every press rests a row on the list's line; OK on a recorded game plays it. The day strip,
// Watch rail, cards, standings, channels and Customize are hidden. v1 keeps its Scores tab. (pages/leagueGames.tsx, shared/sports-games.ts)
import { expect, test, type Page } from '@playwright/test';
import { go, signIn, VPS } from './support/sportsLayout';

const vp = VPS[2]!; // desk1080
const openGames = async (page: Page) => {
  await signIn(page, vp);
  await page.getByTestId('setting-sportsV2').click();
  await expect(page.getByTestId('setting-sportsV2')).toContainText('On');
  // the demo's sample recordings of games (off by default in the built demo)
  await go(page, '/sports/league/nba?mockSportsRec=1', vp);
  await expect(page.getByTestId('league-games')).toBeVisible();
  await page.waitForTimeout(400);
};
const fk = (page: Page) => page.evaluate(() => (window as unknown as { __evsiuNav: { getCurrentFocusKey: () => string } }).__evsiuNav.getCurrentFocusKey());
/** where a row sits in the list, as a fraction of the list's height from its top */
const at = (page: Page, sel: string) => page.evaluate((s) => {
  const box = document.querySelector('[data-testid="league-games"]') as HTMLElement;
  const el = box.querySelector(s) as HTMLElement;
  return (el.getBoundingClientRect().top - box.getBoundingClientRect().top) / box.clientHeight;
}, sel);

test('v2: the first tab is Games, one list oldest to newest that opens on now; the rest of the tab is hidden', async ({ page }) => {
  await openGames(page);
  await expect(page.getByTestId('league-tab-scores')).toHaveText('Games');
  await expect(page.getByTestId('customize-toggle')).toHaveCount(0);
  await expect(page.getByTestId('day-0')).toHaveCount(0);
  await expect(page.locator('[data-testid^="tl-jump-"]')).toHaveCount(0);
  await expect(page.locator('.lg-games, .s4-ov, [data-testid="scores-standings"]')).toHaveCount(0);
  // in start order (the demo's ids carry the board's day and the game's place in it)
  await expect.poll(() => page.locator('.gl-row').count()).toBeGreaterThan(20);
  const ids = await page.$$eval('.gl-row', (els) => els.map((e) => (e as HTMLElement).dataset.testid!.replace('lgg-', '')));
  const day = (id: string) => id.match(/\d{4}-\d{2}-\d{2}/)![0];
  expect(ids.map(day)).toEqual([...ids.map(day)].sort());
  // the days run down the left; recorded games are marked; a hint counts what is above
  const labels = await page.$$eval('.gl-dlabel', (els) => els.map((e) => e.textContent));
  expect(labels).toEqual(expect.arrayContaining(['Yesterday', 'Today', 'Tomorrow']));
  // (the DVR answers after the boards: its marks can come a moment later)
  await expect.poll(() => page.locator('.gl-tag.rec').count()).toBeGreaterThan(0);
  await expect(page.getByTestId('games-earlier')).toHaveText(/\d+ earlier · \d+ recorded/);
  // opens on now: the line between played and next rests near 40% of the list, the games before it above
  const nowAt = await at(page, '.gl-now');
  expect(nowAt).toBeGreaterThan(0.25);
  expect(nowAt).toBeLessThan(0.5);
  const past = () => page.$$eval('.gl-row.post', (els) => els.filter((e) => e.getBoundingClientRect().bottom > (document.querySelector('[data-testid="league-games"]') as HTMLElement).getBoundingClientRect().top + 10).length);
  await expect.poll(past).toBeGreaterThan(1);
});

test('remote: Down from the tabs lands on now, each press rests a row on the line, OK on a recorded game plays it', async ({ page }) => {
  await openGames(page);
  expect(await fk(page)).toBe('LG-tab-scores');
  await page.keyboard.press('ArrowDown');
  await page.waitForTimeout(500);
  const first = await fk(page);
  expect(first).toMatch(/^LGG-/);
  const row = (k: string) => `[data-testid="lgg-${k.slice(4)}"]`;
  expect(await page.locator(row(first)).getAttribute('class')).toMatch(/\b(pre|in)\b/);
  // up into what was played, one press at a time, until a recorded game
  let k = first;
  for (let i = 0; i < 14 && !/\brec\b/.test((await page.locator(row(k)).getAttribute('class')) ?? ''); i++) {
    await page.keyboard.press('ArrowUp');
    await page.waitForTimeout(420);
    k = await fk(page);
  }
  expect(k).not.toBe(first);
  expect(await page.locator(row(k)).getAttribute('class')).toMatch(/\brec\b/);
  const line = await at(page, row(k));
  expect(Math.abs(line - 0.4)).toBeLessThan(0.03);
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(/\/play\/rec-sx-nba-/);
});

test('Scores hidden: no past score or winner in the list', async ({ page }) => {
  await openGames(page);
  expect(await page.$$eval('.gl-score', (els) => els.filter((e) => e.textContent).length)).toBeGreaterThan(0);
  await page.getByTestId('spoiler-toggle').click();
  await expect.poll(() => page.$$eval('.gl-score', (els) => els.filter((e) => e.textContent).length)).toBe(0);
  await expect(page.locator('.gl-side.win')).toHaveCount(0);
});

test('v1 is unchanged: the Scores tab with its day strip, no Games list', async ({ page }) => {
  await signIn(page, vp);
  await go(page, '/sports/league/nba', vp);
  await expect(page.getByTestId('league-tab-scores')).toHaveText('Scores');
  await expect(page.getByTestId('day-0')).toBeVisible();
  await expect(page.getByTestId('league-games')).toHaveCount(0);
});

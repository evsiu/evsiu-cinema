// Batch 17: live cricket on the cricket page, the Olympics medal table and LA 2028 schedule, UFC round state on the event page; each with its
// "unavailable" state (the mock's mockOpenDown switch answers available:false, exactly what the BFF does when a source is down) and with hide-scores.
import { expect, test, type Page } from '@playwright/test';
import { go, openPage, pageDefs, signIn, VPS } from './support/sportsLayout';

const vp = VPS.find((v) => v.name === 'desk1080') ?? VPS[2]!;
const phone = VPS.find((v) => v.name === 'phone')!;

/** the mock's switch (web/src/data/mock/quiet.ts mockOpenDown): the batch 17 kinds answer available:false. Each test starts from cleared storage, so no reset is needed. */
const down = (page: Page) => page.evaluate(() => localStorage.setItem('evsiu.cinema.mockOpenDown', 'true'));

test('cricket page: live and upcoming matches with the score line, and no sideways scroll', async ({ page }) => {
  await signIn(page, vp);
  await go(page, '/sports/cricket', vp);
  await expect(page.getByTestId('cricket-live')).toBeVisible();
  expect(await page.getByTestId('cricket-live-match').count()).toBeGreaterThanOrEqual(3);
  await expect(page.getByTestId('cricket-live-now')).toContainText('Harbour Kings');
  await expect(page.getByTestId('cricket-live-now')).toContainText('143/4');
  await expect(page.getByTestId('cricket-live-soon')).toBeVisible();
  await expect(page.getByTestId('cricket-live-credit')).toContainText('ESPN');
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(vp.w);
});

test('cricket page: with hide-scores the score lines are not shown, the state is', async ({ page }) => {
  await signIn(page, vp);
  await page.goto('/settings/sports');
  await page.getByTestId('setting-spoilerFree').click();
  await go(page, '/sports/cricket', vp);
  await expect(page.getByTestId('cricket-live-now')).toBeVisible();
  await expect(page.getByTestId('cricket-live-now')).not.toContainText('143/4');
  await expect(page.getByTestId('cricket-live-now')).toContainText('Live');
});

test('cricket page: live source down -> its own note, the recent results still show', async ({ page }) => {
  await signIn(page, vp);
  await down(page);
  await go(page, '/sports/cricket', vp);
  await expect(page.getByTestId('cricket-live-unavailable')).toBeVisible();
  await expect(page.getByTestId('cricket-live-match')).toHaveCount(0);
  expect(await page.getByTestId('cricket-match').count()).toBeGreaterThan(0);
});

test('olympics page: medal table, switching Games, and the LA 2028 schedule by day', async ({ page }) => {
  await signIn(page, vp);
  await go(page, '/sports/olympics', vp);
  await expect(page.getByTestId('oly-medals')).toBeVisible();
  await expect(page.getByTestId('oly-medal-USA')).toContainText('40');
  await expect(page.getByTestId('oly-medal-table')).toContainText('China');
  await page.getByTestId('oly-medals-tokyo-2020').click();
  await expect(page.getByTestId('oly-medals')).toContainText('Tokyo 2020');
  await expect(page.getByTestId('oly-medals-credit')).toContainText('Wikipedia');
  await expect(page.getByTestId('oly-schedule')).toBeVisible();
  await page.getByTestId('oly-sday-2028-07-29').click();
  await expect(page.getByTestId('oly-sday')).toContainText('Boxing');
  await expect(page.getByTestId('oly-sday')).toContainText('gold-medal events');
  await expect(page.getByTestId('oly-schedule-credit')).toContainText('Pacific');
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(vp.w);
});

test('olympics page: medal tables are hidden with hide-scores; sources down -> notes, the countdown stays', async ({ page }) => {
  await signIn(page, vp);
  await page.goto('/settings/sports');
  await page.getByTestId('setting-spoilerFree').click();
  await go(page, '/sports/olympics', vp);
  await expect(page.getByTestId('oly-medals-hidden')).toBeVisible();
  await expect(page.getByTestId('oly-medal-table')).toHaveCount(0);
  await page.goto('/settings/sports');
  await page.getByTestId('setting-spoilerFree').click();
  await down(page);
  await go(page, '/sports/olympics', vp);
  await expect(page.getByTestId('oly-medals-unavailable')).toBeVisible();
  await expect(page.getByTestId('oly-schedule-unavailable')).toBeVisible();
  await expect(page.getByTestId('oly-clock')).toBeVisible();
});

test('olympics page on a phone: the medal table and the day strip fit', async ({ page }) => {
  await signIn(page, phone);
  await go(page, '/sports/olympics', phone);
  await expect(page.getByTestId('oly-medal-table')).toBeVisible();
  await expect(page.getByTestId('oly-schedule')).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(phone.w);
});

test('UFC event page: scheduled rounds on every bout and the live bout shows its round and clock', async ({ page }) => {
  await signIn(page, vp);
  const def = pageDefs().find((d) => d.name === 'event-ufc')!;
  await openPage(page, def, vp);
  await expect(page.getByTestId('event-page')).toBeVisible();
  await expect(page.locator('.ev-bw').first()).toContainText('rounds');
  const live = page.locator('[data-testid^="event-bout-state-"].live');
  if (await live.count()) await expect(live.first()).toContainText(/Round \d of \d/);
});

test('UFC event page: round-state source down -> the card still shows and says so only when a bout is live', async ({ page }) => {
  await signIn(page, vp);
  const def = pageDefs().find((d) => d.name === 'event-ufc')!;
  await down(page);
  await openPage(page, def, vp);
  await expect(page.getByTestId('event-page')).toBeVisible();
  expect(await page.locator('[data-testid^="event-bout-"]').count()).toBeGreaterThan(0);
  await expect(page.locator('.ev-bw').first()).not.toContainText('rounds');
  if (await page.locator('[data-testid^="event-bout-state-"].live').count()) await expect(page.getByTestId('event-mma-note')).toBeVisible();
});

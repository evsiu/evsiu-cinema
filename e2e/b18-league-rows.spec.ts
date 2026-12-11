// Sports › Leagues rework (11 Dec 2026, from a friend's test notes): thick left-aligned rows that grow when lit, a profile's own order
// (drag, or OK + Up / Down on a remote, kept on the server), and one silent clip on the right that follows the lit row after a dwell.
import { expect, test, type Page } from '@playwright/test';
import { go, signIn, VPS } from './support/sportsLayout';

const openLeagues = async (page: Page, vp = VPS[2]!) => {
  await signIn(page, vp);
  await go(page, '/sports', vp);
  await page.getByTestId('sports-view-scores').click();
  await expect(page.getByTestId('sports-leagues')).toBeVisible();
};
const order = (page: Page) => page.$$eval('.lr-row', (els) => els.map((e) => (e as HTMLElement).dataset.row));

test('a lit row grows from its left edge, with no outline or white border', async ({ page }) => {
  await openLeagues(page);
  const row = page.getByTestId('league-nhl');
  const w0 = (await row.boundingBox())!.width;
  await row.hover();
  await page.waitForTimeout(450);
  const s = await row.evaluate((e) => { const c = getComputedStyle(e); return { t: c.transform, o: c.outlineStyle, b: c.borderTopWidth, origin: c.transformOrigin }; });
  expect(s.t).toMatch(/matrix\(1\.0[2-9]/);
  expect(s.origin.startsWith('0px')).toBe(true);
  expect(s.o === 'none' || s.o === '').toBeTruthy();
  expect(s.b).toBe('0px');
  expect((await row.boundingBox())!.width).toBeGreaterThan(w0);
});

test('Reorder with the mouse: drag NBA to the top; it stays after a reload', async ({ page }) => {
  await openLeagues(page);
  await page.getByTestId('lr-reorder').click();
  const nba = page.getByTestId('league-nba');
  const top = (await page.locator('.lr-row').first().boundingBox())!;
  const b = (await nba.boundingBox())!;
  await page.mouse.move(b.x + 200, b.y + b.height / 2);
  await page.mouse.down();
  await page.mouse.move(b.x + 200, top.y + 4, { steps: 10 });
  await page.mouse.up();
  await expect.poll(() => order(page).then((o) => o[0])).toBe('nba');
  await page.getByTestId('lr-reorder').click(); // Done
  await page.reload();
  await page.getByTestId('sports-view-scores').click();
  await expect.poll(() => order(page).then((o) => o[0])).toBe('nba');
});

test('Reorder on a remote: OK picks a league up, Up / Down moves it, OK drops it', async ({ page }) => {
  await openLeagues(page, VPS[0]!); // TV 1080
  await page.getByTestId('lr-reorder').click();
  const before = await order(page);
  const third = before[2]!;
  await page.evaluate((k) => (window as any).__evsiuNav.setFocus(k), `LR-${third}`);
  await page.waitForTimeout(300);
  await page.keyboard.press('Enter');
  await expect(page.getByTestId(`league-${third}`)).toHaveClass(/held/);
  await page.keyboard.press('ArrowUp');
  await page.waitForTimeout(250);
  await page.keyboard.press('ArrowUp');
  await page.waitForTimeout(250);
  await expect.poll(() => order(page).then((o) => o[0])).toBe(third);
  // the ring stayed on the moved row
  expect(await page.evaluate(() => (window as any).__evsiuNav.getCurrentFocusKey())).toBe(`LR-${third}`);
  await page.keyboard.press('Enter');
  await expect(page.getByTestId(`league-${third}`)).not.toHaveClass(/held/);
  // out of reorder, Down moves the ring to the next row again (not the league)
  await page.getByTestId('lr-reorder').click();
  await page.evaluate((k) => (window as any).__evsiuNav.setFocus(k), `LR-${third}`);
  await page.waitForTimeout(300);
  await page.keyboard.press('ArrowDown');
  await page.waitForTimeout(400);
  expect((await order(page))[0]).toBe(third);
  expect(await page.evaluate(() => (window as any).__evsiuNav.getCurrentFocusKey())).toBe(`LR-${before[0]}`);
});

test('the silent clip follows the lit row after a dwell, cross-fades, and never plays on a phone', async ({ page }) => {
  await openLeagues(page);
  const reel = page.getByTestId('lr-reel');
  await expect(reel).toBeAttached();
  await page.getByTestId('league-nhl').hover();
  const clip = () => page.$$eval('[data-testid="lr-video"].on', (v) => v.map((e) => (e as HTMLElement).dataset.clip));
  await expect.poll(clip, { timeout: 15_000 }).toEqual(['mock-nhl']);
  const v = await page.$eval('[data-testid="lr-video"].on', (e) => { const x = e as HTMLVideoElement; return { muted: x.muted, paused: x.paused, tracks: Array.from(x.textTracks).filter((t) => t.mode === 'showing').length }; });
  expect(v).toEqual({ muted: true, paused: false, tracks: 0 });
  // passing over a row quickly does not switch the clip (the dwell)
  await page.getByTestId('league-nba').hover();
  await page.waitForTimeout(200);
  await page.getByTestId('league-nhl').hover();
  await page.waitForTimeout(1200);
  expect(await page.$$eval('[data-testid="lr-video"]', (v) => v.map((e) => (e as HTMLElement).dataset.clip))).toEqual(['mock-nhl']);
  // staying on a row switches it
  await page.getByTestId('league-eng.1').hover();
  await expect.poll(clip, { timeout: 15_000 }).toEqual(['mock-eng.1']);
  // a league with no footage (racing in the mock, like the real feed): the clip fades away
  await page.getByTestId('league-f1').scrollIntoViewIfNeeded();
  await page.getByTestId('league-f1').hover();
  await expect.poll(clip, { timeout: 15_000 }).toEqual([]);
  // phone: no clip at all
  await page.setViewportSize({ width: 390, height: 844 });
  await page.reload();
  await page.getByTestId('sports-view-scores').click();
  await expect(page.getByTestId('sports-leagues')).toBeVisible();
  await page.waitForTimeout(1500);
  await expect(page.getByTestId('lr-reel')).toHaveCount(0);
});

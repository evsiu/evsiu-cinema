// Sports v2 (Settings › Sports › Use Sports v2, 14 Dec 2026): the Sports tab is only the league list with its live games (no Home / Watch /
// Leagues switch), Edit reorders, removes and adds leagues, and the right of the page shows a photo of the lit row's sport, slowly moving
// around its subject, instead of a clip: each league its own set, in a random order that rotates while the row stays lit. The demo build
// draws a stand-in for each photo (no network in tests); the real ones come from the hive.
import { expect, test, type Page } from '@playwright/test';
import { reload } from './support/reload';
import { go, signIn, VPS } from './support/sportsLayout';
import { legendById, legendCredit, legendsForRow } from '../shared/sports-legends';

/** (web/src/pages/sportsStill.tsx) */
const ROTATE_MS = 15_000;

const openV2 = async (page: Page, vp = VPS[2]!) => {
  await signIn(page, vp); // (ends on Settings)
  // one press: a new profile has it Off, and the first press turns it On
  await page.getByTestId('setting-sportsV2').click();
  await expect(page.getByTestId('setting-sportsV2')).toContainText('On');
  await go(page, '/sports', vp);
  await expect(page.locator('.sports-v2')).toBeVisible();
};
const shownPhoto = (page: Page) => page.$$eval('[data-testid="ls-layer"].on', (els) => els.map((e) => (e as HTMLElement).dataset.legend));

test('v2 is the league list alone: no Home / Watch / Leagues switch, every league a row', async ({ page }) => {
  await openV2(page);
  await expect(page.getByTestId('sports-view-scores')).toHaveCount(0);
  await expect(page.getByTestId('league-nfl')).toBeVisible();
  expect(await page.locator('.lr-row').count()).toBeGreaterThan(10);
  await expect(page.getByTestId('lr-edit')).toContainText('Edit');
});

test('one lit row at a time: with a mouse only the hovered row, with the remote only the focused one', async ({ page }) => {
  await openV2(page);
  const top = (await page.$$eval('.lr-row', (els) => els.map((e) => (e as HTMLElement).dataset.row)))[0]!;
  const lit = (id: string) => page.getByTestId(`league-${id}`).evaluate((e) => ({ t: getComputedStyle(e).transform, wash: getComputedStyle(e, '::before').opacity }));
  // the page puts the remote's focus on the top row when it opens; a mouse over another row lights that one only
  const other = top === 'nhl' ? 'nba' : 'nhl';
  await page.getByTestId(`league-${other}`).hover();
  await page.waitForTimeout(450);
  expect((await lit(other)).t).toMatch(/matrix\(1\.0[2-9]/);
  expect(await lit(top)).toEqual({ t: 'none', wash: '0' });
  // the remote: the focused row lights, the one under the resting mouse does not
  await page.keyboard.press('ArrowDown');
  await page.waitForTimeout(450);
  const focused = await page.evaluate(() => (window as any).__evsiuNav.getCurrentFocusKey() as string);
  const fid = focused.replace(/^LR-/, '');
  expect((await lit(fid)).t).toMatch(/matrix\(1\.0[2-9]/);
  if (fid !== other) expect((await lit(other)).t).toBe('none');
});

test('Edit removes a league (kept after a reload) and adds it back', async ({ page }) => {
  await openV2(page);
  await page.getByTestId('lr-edit').click();
  await page.getByTestId('lr-toggle-mlb').click();
  await page.getByTestId('lr-edit').click(); // Done
  await expect(page.getByTestId('league-mlb')).toHaveCount(0);
  await reload(page);
  await expect(page.getByTestId('league-nfl')).toBeVisible();
  await expect(page.getByTestId('league-mlb')).toHaveCount(0);
  // while editing a removed league is still listed, dimmed, with Add
  await page.getByTestId('lr-edit').click();
  await expect(page.getByTestId('league-mlb')).toHaveClass(/\boff\b/);
  await page.getByTestId('lr-toggle-mlb').click();
  await page.getByTestId('lr-edit').click();
  await expect(page.getByTestId('league-mlb')).toBeVisible();
  await expect(page.getByTestId('league-mlb')).not.toHaveClass(/\boff\b/);
});

test('each row shows its own photos: one after a dwell, the next while it stays lit, with caption and credit; none on a phone', async ({ page }) => {
  test.setTimeout(120_000);
  await openV2(page);
  await expect(page.getByTestId('ls-panel')).toBeAttached();
  await expect(page.getByTestId('lr-reel')).toHaveCount(0); // (no clip in v2)
  const nhl = legendsForRow('nhl').map((l) => l.id);
  await page.getByTestId('league-nhl').hover();
  await expect.poll(async () => nhl.includes((await shownPhoto(page))[0] ?? ''), { timeout: 15_000 }).toBe(true);
  const first = (await shownPhoto(page))[0]!;
  await expect(page.getByTestId('ls-cap')).toContainText(legendCredit(legendById(first)!));
  // the demo draws its stand-in: no request leaves the page
  expect(await page.$eval('[data-testid="ls-layer"].on img', (e) => (e as HTMLImageElement).src.slice(0, 19))).toBe('data:image/svg+xml,');
  // the movement runs on transform only
  const anim = await page.$eval('[data-testid="ls-layer"].on img', (e) => getComputedStyle(e).animationName);
  expect(anim).toMatch(/ls-(push|pull)/);
  // passing over a row quickly does not switch the photo (the dwell), and coming back keeps the one on screen
  // (first the photo before it finishes its 2.2 s fade out and leaves)
  await expect.poll(() => page.$$eval('[data-testid="ls-layer"]', (els) => els.length), { timeout: 5_000 }).toBe(1);
  // (the mouse is moved directly: hover() first waits for the row it targets to stop animating, which outlasts the 300 ms dwell)
  const centre = async (id: string) => { const r = (await page.getByTestId(`league-${id}`).boundingBox())!; return [r.x + r.width / 3, r.y + r.height / 2] as const; };
  const [nbaX, nbaY] = await centre('nba');
  const [nhlX, nhlY] = await centre('nhl');
  await page.mouse.move(nbaX, nbaY);
  await page.waitForTimeout(60);
  await page.mouse.move(nhlX, nhlY);
  await page.waitForTimeout(1500);
  expect(await page.$$eval('[data-testid="ls-layer"]', (els) => els.map((e) => (e as HTMLElement).dataset.legend))).toEqual([first]);
  // staying on a row: after a while the next of its photos follows, and the old one leaves after the cross-fade
  await expect.poll(async () => { const s = (await shownPhoto(page))[0]; return !!s && s !== first && nhl.includes(s); }, { timeout: ROTATE_MS + 12_000 }).toBe(true);
  await expect.poll(() => page.$$eval('[data-testid="ls-layer"]', (els) => els.length), { timeout: 5_000 }).toBe(1);
  // another league: its own set
  const epl = legendsForRow('eng.1').map((l) => l.id);
  // ...and the change is a dissolve, never a cut: the incoming photo is seen part-way (a photo loaded ahead used to cut in at full strength,
  // as the browser skipped the fade of a layer it had never drawn)
  await page.evaluate(() => {
    const w = window as unknown as { __mid: boolean };
    w.__mid = false;
    const t0 = performance.now();
    const f = () => {
      for (const e of document.querySelectorAll('[data-testid="ls-layer"].on')) { const o = +getComputedStyle(e).opacity; if (o > 0.05 && o < 0.65) w.__mid = true; }
      if (performance.now() - t0 < 5000) requestAnimationFrame(f);
    };
    requestAnimationFrame(f);
  });
  await page.getByTestId('league-eng.1').hover();
  await expect.poll(async () => epl.includes((await shownPhoto(page))[0] ?? ''), { timeout: 15_000 }).toBe(true);
  if ((await page.evaluate(() => document.documentElement.dataset.fx)) !== 'off') {
    await expect.poll(() => page.evaluate(() => (window as unknown as { __mid: boolean }).__mid), { timeout: 3_000 }).toBe(true);
  }
  // the non-ESPN rows have theirs
  await page.getByTestId('league-olympics').scrollIntoViewIfNeeded();
  await page.getByTestId('league-olympics').hover();
  const oly = legendsForRow('olympics').map((l) => l.id);
  await expect.poll(async () => oly.includes((await shownPhoto(page))[0] ?? ''), { timeout: 15_000 }).toBe(true);
  // phone: no photo at all
  await page.setViewportSize({ width: 390, height: 844 });
  await reload(page);
  await expect(page.getByTestId('league-nfl')).toBeVisible();
  await page.waitForTimeout(1500);
  await expect(page.getByTestId('ls-panel')).toHaveCount(0);
});

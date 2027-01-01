// A show's Specials: last in the season list, arriving after the page without moving it, reachable with a remote, and never what the show's own Play or
// "mark the whole show" is about (server/src/pipeline/specials.ts).
import { expect, test, type Page } from '@playwright/test';
import { focusedId, press } from './support/dpad';

const SHOW = 'tmdb-tv-900101';
const special = (n: number, title: string, state: string) => ({ id: `tmdbep-900101-0-${n}`, showId: SHOW, season: 0, number: n, title, overview: 'Cut from the final edit.', runtimeMin: 0, still: { kind: 'proc', seed: title, label: title, variant: 'still' }, availability: { state }, airDate: '2024-02-01' });
const season = (episodes: object[]) => ({ number: 0, name: 'Specials', availability: { state: 'partial' }, episodes });

async function withSpecials(page: Page) {
  const asked: string[] = [];
  let found = false;
  await page.route(/\/api\/title\/show\/[^/?]+(\?|$)/, async (route) => {
    const res = await route.fetch();
    const t = await res.json().catch(() => null);
    return t?.title ? route.fulfill({ response: res, json: { ...t, specialsPending: true } }) : route.fulfill({ response: res });
  });
  await page.route(/\/api\/title\/show\/[^/?]+\/specials/, (route) => {
    const find = route.request().url().includes('find=1');
    asked.push(find ? 'find' : 'have');
    const here = [special(4, 'Gag Reel', 'ready')];
    // (what a search found is remembered)
    found ||= find;
    return route.fulfill({ json: found ? { season: season([special(1, 'Deleted Scenes', 'ondemand'), ...here]) } : { season: season(here), pending: true } });
  });
  return { asked, fresh: () => ((found = false), (asked.length = 0)) };
}
async function signIn(page: Page) {
  await page.goto('/profiles?layout=web');
  await page.evaluate(() => localStorage.clear());
  await page.goto('/profiles?layout=web');
  await page.getByTestId('profile-edison').click();
  await page.getByTestId('pin-password').fill('1234');
  await page.getByTestId('pin-password').press('Enter');
  await expect(page.getByTestId('home')).toBeVisible();
}

test('Specials on a computer, a phone and a TV', async ({ page }) => {
  test.setTimeout(120_000);
  // a visit's place is written as it ends: every load here starts without one
  await page.addInitScript(() => sessionStorage.removeItem('evsiu.pos.v1'));
  const { asked, fresh } = await withSpecials(page);
  await signIn(page);
  for (const s of [{ name: 'computer', w: 1440, h: 900, layout: 'web' }, { name: 'phone', w: 390, h: 844, layout: 'web' }, { name: 'tv', w: 1920, h: 1080, layout: 'tv' }]) await test.step(s.name, async () => {
    fresh();
    await page.setViewportSize({ width: s.w, height: s.h });
    await page.goto(`/title/show/${SHOW}?layout=${s.layout}`);
    await expect(page.getByTestId('title-page')).toBeVisible();
    await expect.poll(() => asked).toEqual(['have', 'find']);
    // the season that was open stays open
    await expect(page.getByTestId('season-select')).toContainText('Season 1');
    if (s.layout === 'tv') {
      for (let i = 0; i < 25 && (await focusedId(page)) !== 'season-select'; i++) await press(page, 'ArrowDown');
      expect(await focusedId(page)).toBe('season-select');
      await press(page, 'Enter');
      for (let i = 0; i < 10 && (await focusedId(page)) !== 'season-0'; i++) await press(page, 'ArrowDown');
      expect(await focusedId(page)).toBe('season-0');
    } else await page.getByTestId('season-select').click();
    const names = await page.locator('[data-testid="season-menu"] [data-testid^="season-"]').allInnerTexts();
    expect(names.at(-1)!.trim()).toMatch(/^Specials/);
    await (s.layout === 'tv' ? press(page, 'Enter') : page.getByTestId('season-0').click());
    await expect(page.getByTestId('season-select')).toContainText('Specials');
    await expect(page.locator('.episodes-track .card-title')).toHaveText(['Deleted Scenes', 'Gag Reel']);
    if (s.layout === 'tv') {
      await press(page, 'ArrowDown');
      expect(await focusedId(page)).toBe('episode-0-1');
    }
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/specials-${s.name}.png` });
    // the special asked for is the one that plays
    await (s.layout === 'tv' ? press(page, 'Enter') : page.getByTestId('episode-0-1').click());
    await expect(page).toHaveURL(/episode=tmdbep-900101-0-1/);
    // the way back shows the specials that were open, on the one that was played
    await page.goBack();
    await expect(page.getByTestId('season-select')).toContainText('Specials');
    if (s.layout === 'tv') await expect.poll(() => focusedId(page)).toBe('episode-0-1');
  });
});

// Settings > Appearance > Fast mode: nothing moves, nothing plays by itself, pages change without a transition, and every tile and place stays.
import { expect, test, type Page } from '@playwright/test';
import { pretendDesktop } from './support/desktop';
import { pickSetting } from './support/settings';

const html = (page: Page) => page.evaluate(() => ({ fast: document.documentElement.classList.contains('fast'), fx: document.documentElement.dataset.fx, glass: document.documentElement.dataset.glass }));

async function signIn(page: Page, qs = '') {
  await pretendDesktop(page);
  await page.addInitScript(() => {
    const w = window as unknown as { __fades: number };
    w.__fades = 0;
    const d = document as Document & { startViewTransition?: (f: () => void) => unknown };
    const real = d.startViewTransition?.bind(d);
    if (real) d.startViewTransition = (f) => (w.__fades++, real(f));
  });
  await page.goto(`/profiles?mockSpeed=6${qs}`);
  await page.getByTestId('profile-edison').click();
  await expect(page.getByTestId('home')).toBeVisible();
}
const fades = (page: Page) => page.evaluate(() => (window as unknown as { __fades: number }).__fades);
const fastOn = (page: Page) => page.addInitScript(() => localStorage.setItem('evsiu.cinema.fast', 'true'));
/** everything that is moving right now, by what it is called */
const moving = (page: Page) =>
  page.evaluate(() => document.getAnimations().filter((a) => a.playState === 'running').map((a) => (a as CSSAnimation).animationName || (a as CSSTransition).transitionProperty || 'script'));

test('one press turns it on and off; it says what it decides, is remembered, and gives the other settings back', async ({ page }) => {
  await signIn(page);
  await page.goto('/settings/appearance');
  await pickSetting(page, 'fx', 'Full');
  await pickSetting(page, 'glass', 'Full');
  expect(await html(page)).toEqual({ fast: false, fx: 'full', glass: 'full' });
  const row = page.getByTestId('setting-fast');
  await expect(row).toContainText('Off');
  await expect(row.locator('small')).toBeVisible(); // its name alone doesn't say what goes
  await row.click();
  await expect(row).toContainText('On');
  expect(await html(page)).toEqual({ fast: true, fx: 'off', glass: 'lite' });
  for (const k of ['glass', 'fx', 'seasonalDecor']) await expect(page.getByTestId(`setting-${k}`)).toContainText('Off while Fast mode is on');
  await expect(page.getByTestId('setting-fx')).toContainText('Full'); // what it is set to stays
  await page.reload();
  await expect(row).toContainText('On');
  expect(await html(page)).toEqual({ fast: true, fx: 'off', glass: 'lite' });
  await row.click();
  await expect(row).toContainText('Off');
  expect(await html(page)).toEqual({ fast: false, fx: 'full', glass: 'full' });
});

test('Home, a tab, a title and Back: no transition, nothing moving, no trailer, and the place is kept', async ({ page }) => {
  await fastOn(page);
  await signIn(page);
  await expect(page.locator('.hero-img.in').first()).toBeVisible();
  await page.waitForTimeout(3000); // a banner's trailer starts after 1.8 s
  expect(await page.locator('video, iframe').count()).toBe(0);
  expect(await moving(page)).toEqual([]);
  await expect(page.getByTestId('page-backdrop')).toHaveCount(0);

  await page.getByTestId('tab-movies').click();
  await expect(page).toHaveURL(/\/movies/);
  await expect(page.locator('#main .poster-card').first()).toBeVisible();
  await page.getByTestId('tab-home').click();
  await expect(page.getByTestId('home')).toBeVisible();

  await page.evaluate(() => window.scrollTo(0, 900));
  const card = page.locator('[data-testid=home] .poster-card').nth(8);
  await card.scrollIntoViewIfNeeded();
  const before = await page.evaluate(() => Math.round(scrollY));
  await card.click();
  await expect(page).toHaveURL(/\/title\//);
  await expect(page.locator('.title-page:not(.title-peek)')).toBeVisible();
  await expect(page.locator('.flip-ghost')).toHaveCount(0);
  await page.goBack();
  await expect(page.getByTestId('home')).toBeVisible();
  await expect.poll(async () => Math.abs((await page.evaluate(() => Math.round(scrollY))) - before)).toBeLessThanOrEqual(40);
  expect(await fades(page)).toBe(0);
  expect(await moving(page)).toEqual([]);
});

test('on a TV: the tile you are on still stands out, and every shelf is there', async ({ page }) => {
  const shelves = async () => {
    for (let i = 0; i < 12; i++) {
      await page.keyboard.press('ArrowDown');
      await page.waitForTimeout(120);
    }
    return page.evaluate(() => [...document.querySelectorAll('#main .row-title')].map((e) => (e.textContent ?? '').replace('›', '').trim()));
  };
  await signIn(page, '&layout=tv');
  const all = await shelves();
  expect(all.length).toBeGreaterThan(4);
  await page.evaluate(() => localStorage.setItem('evsiu.cinema.fast', 'true'));
  await page.goto('/');
  await expect(page.getByTestId('home')).toBeVisible();
  expect((await html(page)).fast).toBe(true);
  expect(await shelves()).toEqual(expect.arrayContaining(all)); // (more of them come in from below all the time)
  const lift = await page.evaluate(() => {
    const el = document.querySelector<HTMLElement>('#main .is-focused .fx-lift, #main .is-focused .card-art');
    return el ? el.getBoundingClientRect().width / el.offsetWidth : 0;
  });
  expect(lift).toBeGreaterThan(1.02);
});

test('the loader turns without being drawn again', async ({ page }) => {
  await fastOn(page);
  await signIn(page);
  const turns = () =>
    page.evaluate(() => {
      const s = document.createElement('span');
      s.className = 'meta-loader swarm-loader ml-run';
      s.append(document.createElement('canvas'));
      document.body.append(s);
      const c = getComputedStyle(s.firstElementChild!);
      const r = { name: c.animationName, dur: c.animationDuration, n: c.animationIterationCount };
      s.remove();
      return r;
    });
  await expect.poll(turns).toEqual({ name: 'fast-turn', dur: '2.4s', n: 'infinite' });
});

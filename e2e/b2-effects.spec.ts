// Batch 2: the Effects setting (Auto / Full / Lite / Off) -> html[data-fx], what each tier does to real animations, the venue weather
// card, and that the brand stamp is untouched by all of it.
import { expect, test, type Page } from '@playwright/test';

async function signIn(page: Page, qs = '') {
  // the sandbox has 2 cores, which Auto reads as a low-end device; these tests are about the rules, so pretend to be a desktop
  await page.addInitScript(() => Object.defineProperty(navigator, 'hardwareConcurrency', { get: () => 8 }));
  await page.goto(`/profiles?mockSpeed=6${qs}`);
  await page.evaluate(() => localStorage.clear());
  await page.goto(`/profiles?mockSpeed=6${qs}`);
  await page.getByTestId('profile-edison').click();
  await expect(page.getByTestId('home')).toBeVisible();
}
const fx = (page: Page) => page.evaluate(() => document.documentElement.dataset.fx);
const running = (page: Page) => page.evaluate(() => document.getAnimations().filter((a) => a.playState === 'running' && a.effect && (a.effect as KeyframeEffect).getTiming().iterations === Infinity).length);
const yesterday = () => new Date(Date.now() - 864e5).toISOString().slice(0, 10);

test('Settings → Effects cycles Automatic → Full → Lite → Off and sets html[data-fx]', async ({ page }) => {
  await signIn(page);
  await page.goto('/settings');
  const row = page.getByTestId('setting-fx');
  await expect(row).toBeVisible();
  await expect(row).toContainText('Automatic');
  expect(await fx(page)).toBe('full'); // desktop, no reduced motion
  for (const [want, label] of [['full', 'Full'], ['lite', 'Lite'], ['off', 'Off']] as const) {
    await row.click();
    await expect.poll(() => fx(page)).toBe(want);
    await expect(row).toContainText(label);
  }
  // remembered on this device
  await page.reload();
  await expect.poll(() => fx(page)).toBe('off');
  await row.click(); // back to Automatic
  await expect.poll(() => fx(page)).toBe('full');
});

test('Auto = Off with reduced motion; Auto = Lite on the TV layout; an explicit choice beats both', async ({ browser }) => {
  const ctx = await browser.newContext({ reducedMotion: 'reduce', viewport: { width: 1920, height: 1080 }, serviceWorkers: 'block' });
  const page = await ctx.newPage();
  await signIn(page);
  expect(await fx(page)).toBe('off');
  await page.goto('/?fx=full');
  await expect.poll(() => fx(page)).toBe('full');
  await ctx.close();
  const tv = await browser.newContext({ viewport: { width: 1920, height: 1080 }, serviceWorkers: 'block' });
  const p2 = await tv.newPage();
  await signIn(p2, '&layout=tv');
  expect(await fx(p2)).toBe('lite');
  await tv.close();
});

for (const mode of ['full', 'lite', 'off'] as const) {
  test(`Effects ${mode}: the LIVE ping and the skeleton shimmer follow the tier`, async ({ page }) => {
    await signIn(page, `&fx=${mode}&glass=full`);
    expect(await fx(page)).toBe(mode);
    await page.goto(`/sports/game/mlb/mlb-${yesterday()}-0~in?fx=${mode}&glass=full`);
    await expect(page.getByTestId('game-page')).toBeVisible();
    const ping = await page.evaluate(() => {
      const d = document.createElement('i');
      d.className = 'fx-live';
      d.style.cssText = 'position:fixed;left:10px;top:10px;font-size:20px';
      document.body.appendChild(d);
      const cs = getComputedStyle(d, '::after');
      const r = { dur: cs.animationDuration, name: cs.animationName };
      d.remove();
      return r;
    });
    expect(ping.name).toBe('fx-ping');
    if (mode === 'off') expect(parseFloat(ping.dur)).toBeLessThan(0.01);
    else expect(parseFloat(ping.dur)).toBeGreaterThan(1);
    const sk = await page.evaluate(() => {
      const d = document.createElement('div');
      d.className = 'sk';
      d.style.cssText = 'position:fixed;left:0;top:0;width:100px;height:20px';
      document.body.appendChild(d);
      const cs = getComputedStyle(d, '::after');
      const r = { disp: cs.display, dur: cs.animationDuration };
      d.remove();
      return r;
    });
    if (mode === 'full') expect(parseFloat(sk.dur)).toBeGreaterThan(1);
    if (mode === 'lite') expect(sk.disp).toBe('none');
    if (mode === 'off') expect(parseFloat(sk.dur)).toBeLessThan(0.01);
  });
}

test('venue weather: an outdoor game shows the sky, numbers and the Open-Meteo credit; an indoor game shows nothing', async ({ page }) => {
  await signIn(page);
  await page.goto(`/sports/game/mlb/mlb-${yesterday()}-0`);
  const card = page.getByTestId('venue-weather');
  await expect(card).toBeVisible();
  await expect(card.getByRole('link', { name: 'Weather data by Open-Meteo.com' })).toHaveAttribute('href', 'https://open-meteo.com/');
  await expect(page.getByTestId('weather-backdrop')).toHaveCount(1);
  await expect.poll(() => page.locator('.wx').count()).toBeGreaterThan(0);
  await page.goto(`/sports/game/nhl/nhl-${yesterday()}-0`);
  await expect(page.getByTestId('game-page')).toBeVisible();
  await expect(page.getByTestId('venue-weather')).toHaveCount(0);
  await expect(page.getByTestId('weather-backdrop')).toHaveCount(0);
});

test('venue weather tiers: Full animates, Off holds a still frame (0 running loops), TV runs only the Lite scene', async ({ page }) => {
  await signIn(page, '&fx=full');
  const url = `/sports/game/mlb/mlb-${yesterday()}-0`;
  await page.goto(`${url}?fx=full`);
  await expect(page.locator('.wx')).toHaveCount(1);
  await page.waitForTimeout(600);
  expect(await running(page)).toBeGreaterThan(0);
  await page.goto(`${url}?fx=off`);
  await expect(page.locator('.wx.wx-still')).toHaveCount(1);
  await page.waitForTimeout(600);
  expect(await page.evaluate(() => document.querySelectorAll('.wx *').length)).toBeGreaterThan(5);
  expect(await page.evaluate(() => document.getAnimations().filter((a) => a.playState === 'running' && (a.effect as KeyframeEffect)?.target && (a.effect as KeyframeEffect).target!.closest?.('.wx')).length)).toBe(0);
  await page.goto(`${url}?fx=full&layout=tv`);
  await expect(page.locator('.wx.wx-lite')).toHaveCount(1);
});

test('the brand stamp is exactly as it was under every tier', async ({ page }) => {
  await signIn(page);
  const sizes: string[] = [];
  for (const m of ['full', 'lite', 'off']) {
    await page.goto(`/?fx=${m}`);
    const r = await page.evaluate(() => {
      const seal = document.querySelector('.brand-seal') as HTMLElement | null;
      const word = document.querySelector('.brand-word') as HTMLElement | null;
      const a = seal?.getBoundingClientRect();
      const b = word?.getBoundingClientRect();
      return a && b ? [a.x, a.y, a.width, a.height, b.x, b.y, b.width, b.height].map(Math.round).join(',') : 'missing';
    });
    sizes.push(r);
  }
  expect(sizes[0]).not.toBe('missing');
  expect(new Set(sizes).size).toBe(1);
});

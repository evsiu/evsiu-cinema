// Batch 2: the Effects setting (Auto / Full / Lite / Off) -> html[data-fx], what each tier does to real animations, the venue weather
// card, and that the brand stamp is untouched by all of it.
import { expect, test, type Page } from '@playwright/test';
import { pretendDesktop } from './support/desktop';
import { pickSetting } from './support/settings';

async function signIn(page: Page, qs = '') {
  // the sandbox has 2 cores and software WebGL, which Auto reads as a low-end device; these tests are about the rules, so pretend to be a desktop
  await pretendDesktop(page);
  await page.goto(`/profiles?mockSpeed=6${qs}`);
  await page.evaluate(() => localStorage.clear());
  await page.goto(`/profiles?mockSpeed=6${qs}`);
  await page.getByTestId('profile-edison').click();
  await expect(page.getByTestId('home')).toBeVisible();
}
const fx = (page: Page) => page.evaluate(() => document.documentElement.dataset.fx);
const running = (page: Page) => page.evaluate(() => document.getAnimations().filter((a) => a.playState === 'running' && a.effect && (a.effect as KeyframeEffect).getTiming().iterations === Infinity).length);
const yesterday = () => new Date(Date.now() - 864e5).toISOString().slice(0, 10);

test('Settings → Effects lists Automatic, Full, Lite and Off and sets html[data-fx]', async ({ page }) => {
  await signIn(page);
  await page.goto('/settings/appearance');
  const row = page.getByTestId('setting-fx');
  await expect(row).toBeVisible();
  await expect(row).toContainText('Automatic');
  expect(await fx(page)).toBe('full'); // desktop, no reduced motion
  for (const [want, label] of [['full', 'Full'], ['lite', 'Lite'], ['off', 'Off']] as const) {
    await pickSetting(page, 'fx', label);
    await expect.poll(() => fx(page)).toBe(want);
  }
  // remembered on this device
  await page.reload();
  await expect.poll(() => fx(page)).toBe('off');
  await pickSetting(page, 'fx', 'Automatic');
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
      d.className = 'tl-dot'; // the live dot of the game page's timeline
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

const wxDiag = (page: Page) => page.evaluate(() => (window as unknown as { __evsiuWeather?: () => { renderer: string; tier: string; fallback: boolean }[] }).__evsiuWeather?.() ?? []);

test('venue weather: an outdoor game shows one canvas, numbers and the Open-Meteo credit; an indoor game shows nothing', async ({ page }) => {
  await signIn(page);
  await page.goto(`/sports/game/mlb/mlb-${yesterday()}-0`);
  const card = page.getByTestId('venue-weather');
  await expect(card).toBeVisible();
  await expect(card.getByRole('link', { name: 'Weather data by Open-Meteo.com' })).toHaveAttribute('href', 'https://open-meteo.com/');
  await expect(card.locator('canvas')).toHaveCount(1);
  expect((await card.boundingBox())!.height).toBeGreaterThan(100); // explicit host height (no aspect-ratio on Chromium 85)
  await page.goto(`/sports/game/nhl/nhl-${yesterday()}-0`);
  await expect(page.getByTestId('game-page')).toBeVisible();
  await expect(page.getByTestId('venue-weather')).toHaveCount(0);
  await expect(page.locator('[data-testid=game-page] canvas')).toHaveCount(0);
});

test('venue weather tiers follow Effects: Full / Lite / Off, and a TV runs Lite', async ({ page }) => {
  await signIn(page, '&fx=full');
  const url = `/sports/game/mlb/mlb-${yesterday()}-0`;
  for (const [fx, want] of [['full', 'full'], ['lite', 'lite'], ['off', 'off']] as const) {
    await page.goto(`${url}?fx=${fx}`);
    await expect(page.getByTestId('venue-weather').locator('canvas')).toHaveCount(1);
    await expect.poll(async () => (await wxDiag(page))[0]?.tier ?? '').toBe(want);
  }
  await page.goto(`${url}?fx=full&layout=tv`);
  await expect(page.getByTestId('venue-weather').locator('canvas')).toHaveCount(1);
  await expect.poll(async () => (await wxDiag(page))[0]?.tier ?? '').toBe('lite');
  // About credits and the diagnostics line
  await page.goto('/settings/about');
  await expect(page.getByTestId('weather-credits')).toContainText('Open-Meteo.com');
  await expect(page.getByTestId('weather-credits')).toContainText('Inigo Quilez');
  await expect(page.getByTestId('weather-credits')).not.toContainText('Meteocons');
  await page.getByTestId('settings-details').click(); // diagnostics sit behind About > Device details
  await expect(page.getByTestId('weather-diag')).toBeVisible();
});

test('the brand stamp is exactly as it was under every tier', async ({ page }) => {
  await signIn(page);
  const sizes: string[] = [];
  for (const m of ['full', 'lite', 'off']) {
    await page.goto(`/?fx=${m}`);
    await page.waitForTimeout(1500);
    const r = await page.evaluate(() => {
      document.getAnimations().forEach((a) => { try { a.finish(); } catch { /* infinite */ } });
      const seal = document.querySelector('.brand-seal') as HTMLElement | null;
      const word = document.querySelector('.brand-word') as HTMLElement | null;
      const a = seal?.getBoundingClientRect();
      const b = word?.getBoundingClientRect();
      return a && b ? [a.x, a.y, a.width, a.height, b.x, b.y, b.width, b.height].map(Math.round).join(',') : 'missing';
    });
    sizes.push(r);
  }
  expect(sizes[0]).not.toBe('missing');
  expect(new Set(sizes).size, sizes.join(' / ')).toBe(1);
});

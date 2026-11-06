// The player's D-pad focus (a lit glass capsule; only the scrubber head keeps ring + dot) must really reach the screen in the TV layout: computed styles of the focused
// play button, a pill and the scrubber head (headless Chromium, 1920x1080, DPR 1, html.layout-tv + html.kbd, full and lite glass),
// and the Live player must start with the cursor on a visible control (its seek row is display:none).
import { expect, test, type Page } from '@playwright/test';

async function signIn(page: Page) {
  await page.goto('/profiles?mockSpeed=6');
  await page.evaluate(() => localStorage.clear());
  await page.goto('/profiles?mockSpeed=6');
  await page.getByTestId('profile-edison').click();
  await expect(page.getByTestId('home')).toBeVisible();
}
async function tv(page: Page, lite: boolean, url: string) {
  await signIn(page);
  await page.evaluate((l) => {
    const h = document.documentElement;
    h.classList.add('layout-tv', 'kbd');
    h.classList.remove('layout-web');
    h.classList.toggle('glass-lite', l);
  }, lite);
  await page.evaluate((u) => { history.pushState({}, '', u); window.dispatchEvent(new PopStateEvent('popstate')); }, url);
  await expect.poll(() => page.evaluate(() => document.querySelector('video')?.currentTime ?? 0), { timeout: 30_000 }).toBeGreaterThan(0.5);
  // (an episode: park between the intro and the credits, where no Skip button takes the cursor while the walk below runs)
  if (url.includes('episode=')) await page.evaluate(() => { (document.querySelector('video') as HTMLVideoElement).currentTime = 30; });
  await page.waitForTimeout(600);
}
const focused = (page: Page) => page.evaluate(() => document.querySelector('[data-focused="true"]')?.getAttribute('data-testid') ?? null);
/** the D-pad only: a deterministic walk until the wanted control has focus */
async function reach(page: Page, tid: string) {
  const keys = ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'];
  let seed = 7;
  for (let i = 0; i < 400 && (await focused(page)) !== tid; i++) {
    seed = (seed * 1103515245 + 12345) & 0x7fffffff;
    await page.keyboard.press(keys[(seed >> 8) % 4]!);
    await page.waitForTimeout(50);
    // Up from the scrub bar (the bar's top edge) opens the tab strip, as designed; the walk wants the bar's own controls
    if (await page.getByTestId('player-strip').count()) { await page.keyboard.press('Escape'); await page.waitForTimeout(250); }
  }
  expect(await focused(page)).toBe(tid);
  await page.waitForTimeout(300);
}
const layerCount = (v: string) => (v === 'none' ? 0 : v.split(/,(?![^(]*\))/).length);
const style = (page: Page, sel: string, props: string[]) => page.evaluate(([s, p]) => {
  const el = document.querySelector(s as string)!;
  const c = getComputedStyle(el) as unknown as Record<string, string>;
  return Object.fromEntries((p as string[]).map((k) => [k, c[k]]));
}, [sel, props] as const);

for (const lite of [false, true]) {
  test(`cursor on the TV layout (${lite ? 'glass-lite' : 'full glass'}): focused play button, pill and scrubber head`, async ({ page }) => {
    await tv(page, lite, '/play/s-orbit?episode=s-orbit-s2e6&restart=1');
    const tag = lite ? 'lite' : 'full';
    await reach(page, 'scrubber');
    const head = await style(page, '[data-testid="scrubber"] .vp-head', ['opacity', 'transform', 'boxShadow', 'borderTopWidth', 'borderRadius', 'backdropFilter']);
    expect(head.opacity).toBe('1');
    expect(layerCount(head.boxShadow!)).toBeGreaterThanOrEqual(2);
    expect(head.backdropFilter).toBe('none');
    // TV: ONE slim glass pill (no ring around a dot): taller than wide, no inner dot
    const box = await page.evaluate(() => { const e = document.querySelector('[data-testid="scrubber"] .vp-head') as HTMLElement; const c = getComputedStyle(e); return { w: parseFloat(c.width), h: parseFloat(c.height), dot: getComputedStyle(e, '::before').display }; });
    expect(box.h).toBeGreaterThan(box.w * 2);
    expect(box.dot).toBe('none');
    await page.screenshot({ path: `test-results/shots/cursor-${tag}-scrubber.png` });
    await reach(page, 'vp-playpause');
    const play = await style(page, '[data-testid="vp-playpause"]', ['boxShadow', 'backgroundImage', 'transform', 'backdropFilter', 'borderRadius']);
    expect(layerCount(play.boxShadow!)).toBeGreaterThanOrEqual(3); // lit edge (3 inset layers) + lift
    expect(play.boxShadow).not.toContain('rgba(255, 255, 255, 0.98) 0px 0px 0px'); // no outer ring, no gap, no halo
    expect(play.boxShadow).not.toContain('rgba(10, 11, 16, 0.94)');
    expect(play.backgroundImage).toContain('linear-gradient');
    expect(play.transform).not.toBe('none');
    expect(play.backdropFilter).toBe('none');
    await page.screenshot({ path: `test-results/shots/cursor-${tag}-play.png` });
    for (let i = 0; i < 6 && (await focused(page)) !== 'vp-tracks'; i++) { await page.keyboard.press('ArrowRight'); await page.waitForTimeout(200); }
    expect(await focused(page)).toBe('vp-tracks');
    await page.waitForTimeout(300);
    const pill = await style(page, '[data-testid="vp-tracks"]', ['boxShadow', 'backgroundImage']);
    expect(layerCount(pill.boxShadow!)).toBeGreaterThanOrEqual(3);
    expect(pill.backgroundImage).toContain('linear-gradient');
  });
}

test('Live player (TV layout): the cursor starts on a visible transport button, not on the hidden seek row', async ({ page }) => {
  await tv(page, false, '/play/ch-3-1?channel=1');
  await expect.poll(() => focused(page)).toBe('vp-playpause');
  const box = await page.getByTestId('vp-playpause').boundingBox();
  expect(box!.width).toBeGreaterThan(20);
  const s = await style(page, '[data-testid="vp-playpause"]', ['boxShadow']);
  expect(layerCount(s.boxShadow!)).toBeGreaterThanOrEqual(3);
  await page.screenshot({ path: 'test-results/shots/cursor-live-play.png' });
  await page.keyboard.press('ArrowUp');
  await expect.poll(() => focused(page)).toMatch(/^(live-chup|live-chdown|live-record|live-startover)$/);
  const cur = (await focused(page))!;
  expect(layerCount((await style(page, `[data-testid="${cur}"]`, ['boxShadow'])).boxShadow!)).toBeGreaterThanOrEqual(3);
  await page.screenshot({ path: 'test-results/shots/cursor-live-bar.png' });
});

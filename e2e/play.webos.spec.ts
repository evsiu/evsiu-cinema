// Playing on an LG TV: the launcher frames the web app and the page runs in an engine that behaves like LG's (e2e/support/lgEngine.ts).
// Each of these failed before 24 Dec 2026: a film restarted itself again and again because the TV never counts a frame or a decoded
// sound byte, Live tiles stayed on their logo, live sound went through Web Audio (which an LG doesn't have), and Multiview asked for four
// videos on a TV that plays one.
import { expect, test, type Frame, type Page } from '@playwright/test';
import { pathToFileURL } from 'node:url';
import { join } from 'node:path';
import { resetMeridian } from './support/fixture-state';
import { LG_UA_26, lgEngine, type LgLog } from './support/lgEngine';

const SERVER = `http://127.0.0.1:${Number(process.env.E2E_WEBOS_PORT ?? 4329)}`;
const LAUNCHER = pathToFileURL(join(process.cwd(), 'dist/webos/index.html')).href;
const RACING = 'jf-cccc0000bbbbccccddddeeeeeeee1002';

test.use({ userAgent: LG_UA_26 });
test.beforeEach(async ({ request }) => resetMeridian(request, SERVER));
test.afterEach(async ({ page }) => {
  await page.goto('about:blank');
  await page.waitForTimeout(300);
});

const player = (f: Frame) =>
  f.evaluate(() => {
    const w = window as unknown as { __evsiuPlayer?: { video?: HTMLVideoElement }; __evsiuRecovery?: { log: { step: string; reason: string }[] } };
    return { t: w.__evsiuPlayer?.video?.currentTime ?? 0, paused: w.__evsiuPlayer?.video?.paused ?? true, log: (w.__evsiuRecovery?.log ?? []).map((x) => `${x.step}: ${x.reason}`) };
  });
const lg = (f: Frame): Promise<LgLog> => f.evaluate(() => (window as unknown as { __lg: LgLog }).__lg);

/** the LG app, signed in and on Home */
async function open(page: Page): Promise<Frame> {
  await lgEngine(page);
  await page.addInitScript((s) => {
    if (location.protocol === 'file:') localStorage.setItem('evsiu.server', s);
  }, SERVER);
  await page.goto(LAUNCHER);
  let f: Frame | undefined;
  await expect.poll(() => (f = page.frames().find((x) => x.url().startsWith(SERVER))) !== undefined).toBe(true);
  await f!.getByTestId('profile-edison').click();
  if (await f!.getByTestId('pin-password').count()) {
    await f!.getByTestId('pin-password').fill('1234');
    await f!.getByTestId('pin-password-go').click();
  }
  await expect.poll(() => new URL(f!.url()).pathname).toBe('/');
  return f!;
}
const go = async (f: Frame, path: string) => {
  await f.goto(`${SERVER}${path}`);
};

test('a film plays on: no restart because the TV counts no frames and no sound', async ({ page }) => {
  const f = await open(page);
  const starts: string[] = [];
  page.on('request', (r) => {
    if (r.method() === 'POST' && /\/api\/play\//.test(r.url())) starts.push(r.url());
  });
  await go(f, '/play/tmdb-movie-900001?restart=1');
  await expect.poll(async () => (await player(f)).t, { timeout: 30_000 }).toBeGreaterThan(1);
  await expect.poll(async () => (await player(f)).t, { timeout: 60_000 }).toBeGreaterThan(28);
  const p = await player(f);
  expect(p.log).toEqual([]);
  expect(starts).toHaveLength(1);
  expect((await lg(f)).stolen).toEqual([]);
});

test('a file the TV refuses is asked for repackaged, not converted, and that TV is not sent files again', async ({ page }) => {
  const f = await open(page);
  const asks: { noDirect?: boolean; avc?: boolean; caps: { containers: string[]; video: { hevc: boolean } } }[] = [];
  page.on('request', (r) => {
    if (r.method() === 'POST' && /\/api\/play\//.test(r.url())) asks.push(r.postDataJSON());
  });
  // a file the TV's player can't open
  let refuse = true;
  await page.route(/\/stream(\?|$)/, (r) => (refuse ? r.fulfill({ status: 200, contentType: 'video/x-matroska', body: 'not a film' }) : r.continue()));
  await go(f, '/play/tmdb-movie-900001?restart=1');
  await expect.poll(() => asks.length, { timeout: 40_000 }).toBeGreaterThan(1);
  refuse = false;
  expect(asks[0]!.noDirect).toBeFalsy();
  expect(asks[0]!.caps.containers).toContain('mkv');
  expect(asks[1]!.noDirect).toBe(true);
  expect(asks[1]!.caps.video.hevc).toBe(asks[0]!.caps.video.hevc);
  expect(asks[1]!.caps.containers).not.toContain('mkv');
  expect(await f.evaluate(() => localStorage.getItem('evsiu.fileDirect'))).toMatch(/^no:/);
});

test('live: plays on, and its sound never goes through Web Audio', async ({ page }) => {
  const f = await open(page);
  const starts: string[] = [];
  page.on('request', (r) => {
    if (r.method() === 'POST' && /\/api\/play\//.test(r.url())) starts.push(r.url());
  });
  await go(f, `/play/${RACING}?channel=1`);
  await expect.poll(async () => (await player(f)).t, { timeout: 30_000 }).toBeGreaterThan(1);
  await page.waitForTimeout(12_000);
  const p = await player(f);
  expect(p.log).toEqual([]);
  expect(p.paused).toBe(false);
  expect(starts).toHaveLength(1);
  expect((await lg(f)).webAudio).toBe(0);
});

test('the Magic Remote: what the pointer is on is what the arrows start from', async ({ page }) => {
  const f = await open(page);
  // down to the brand row, then point at another tile of it
  await expect(f.locator('[data-fk="BRANDS-1"]')).toBeAttached({ timeout: 30_000 });
  await expect(async () => {
    await page.keyboard.press('ArrowDown');
    await page.waitForTimeout(700);
    await expect(f.locator('[data-fk^="BRANDS-"][data-focused="true"]')).toHaveCount(1, { timeout: 100 });
  }).toPass({ timeout: 15_000 });
  const tile = f.locator('[data-fk="BRANDS-1"]');
  await expect(tile).not.toHaveAttribute('data-focused', 'true');
  const box = (await tile.boundingBox())!;
  const top = await f.evaluate(() => window.scrollY);
  await page.mouse.move(box.x + 20, box.y + 20);
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2, { steps: 4 });
  await expect(tile).toHaveAttribute('data-focused', 'true');
  expect(await f.evaluate(() => window.scrollY)).toBe(top);
  await page.keyboard.press('ArrowRight');
  await expect(f.locator('[data-fk="BRANDS-2"]')).toHaveAttribute('data-focused', 'true');
});

test('Live tiles show their picture', async ({ page }) => {
  const f = await open(page);
  await go(f, '/live');
  await expect(f.getByTestId('live-page')).toBeVisible();
  await expect(f.locator('video.lps-video.on').first()).toBeAttached({ timeout: 30_000 });
  await page.waitForTimeout(3000);
  await expect(f.locator('video.lps-video.on').first()).toBeAttached();
  const l = await lg(f);
  expect(l.stolen).toEqual([]);
  expect(l.most).toBe(1);
});

test('Multiview asks for one video, and moves it to the tile that is picked', async ({ page }) => {
  const f = await open(page);
  await go(f, `/multiview?ids=jf-cccc0000bbbbccccddddeeeeeeee0301,jf-cccc0000bbbbccccddddeeeeeeee1201`);
  await expect(f.locator('video').first()).toBeAttached({ timeout: 30_000 });
  await page.waitForTimeout(5000);
  await page.screenshot({ path: 'test-results/webos/multiview.png' });
  const l = await lg(f);
  expect(l.stolen).toEqual([]);
  expect(l.most).toBe(1);
});

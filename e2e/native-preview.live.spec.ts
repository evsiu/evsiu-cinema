// Native trailer previews in the TV app ("pv:1", clients/android-tv PreviewLayer.kt; web/src/native/nativePreview.ts).
// A fake window.evsiuNative stands in for the app: it records pvPlay / pvVolume / pvStop and answers with the app's events.
// What this checks is the page's half: the 4K ask, the see-through box (and only the box), the artwork fade, the clean stop.
import { expect, test, type Page } from '@playwright/test';

async function fakeApp(page: Page, opts: { fail?: boolean; screen?: number } = {}) {
  await page.addInitScript(([fail, screen]) => {
    const calls: { m: string; a?: unknown }[] = [];
    const w = window as unknown as { __pv: typeof calls; evsiuNative: Record<string, unknown>; __evsiuPreviewEvent?: (j: string) => void };
    w.__pv = calls;
    const emit = (o: object) => setTimeout(() => w.__evsiuPreviewEvent?.(JSON.stringify(o)), 150);
    w.evsiuNative = {
      capabilities: () => '{}',
      play: () => false,
      version: () => 'test (1)',
      features: () => 'pv:1',
      pvMax: () => (screen ? `{"vp9":2160,"screen":${screen}}` : '{"vp9":2160}'),
      pvPlay: (json: string) => {
        calls.push({ m: 'play', a: JSON.parse(json) });
        emit(fail ? { type: 'error', code: 'ERROR_CODE_DECODING_FAILED', stats: { video: 'OMX.MTK.VIDEO.DECODER.VP9', dropped: 0, underruns: 3, firstFrameMs: -1 } } : { type: 'frame' });
        return true;
      },
      pvVolume: (v: number) => calls.push({ m: 'volume', a: v }),
      pvStop: () => {
        calls.push({ m: 'stop' });
        emit({ type: 'stopped', pos: 3.2 });
      },
    };
  }, [!!opts.fail, opts.screen ?? 0] as const);
}

async function signIn(page: Page) {
  await page.goto('/profiles');
  await page.getByTestId('profile-edison').click();
  if (await page.getByTestId('pin-password').count()) {
    await page.getByTestId('pin-password').fill('1234');
    await page.getByTestId('pin-password-go').click();
  }
  await expect(page.getByTestId('home')).toBeVisible();
}
const calls = (page: Page) => page.evaluate(() => (window as unknown as { __pv: { m: string; a?: Record<string, unknown> }[] }).__pv);

test.beforeEach(async ({ page }) => {
  await page.request.post('/__fake/previews/reset');
});

test('TV app: the banner trailer plays in the app behind a see-through box, artwork fades, and it stops cleanly', async ({ page }) => {
  await page.setViewportSize({ width: 1920, height: 1080 });
  await fakeApp(page);
  await signIn(page);
  await page.goto('/?layout=tv');
  const hero = page.getByTestId('hero-preview');
  await expect(hero.and(page.locator('[data-phase="on"]'))).toHaveCount(1, { timeout: 15_000 });
  await expect(hero).toHaveAttribute('data-kind', 'native');
  const play = (await calls(page)).find((c) => c.m === 'play')!.a!;
  // (i=1: a finished clip with the plain MP4 head, server/src/playback/clipHead.ts)
  expect(play.url).toMatch(/^http:\/\/[^/]+\/api\/preview\/movie\/[^?]+\?t=[\w.-]+&h=2160&v=2160(&n=1)?(&i=1)?$/);
  expect(play.rect).toEqual([0, 0, 1, expect.any(Number)]);
  // no <video> in the page; the page is see-through only inside the box; the artwork under the box is hidden
  await expect(page.locator('.hero video')).toHaveCount(0);
  await expect(page.locator('html')).toHaveClass(/\bnpv\b/);
  expect(await page.evaluate(() => getComputedStyle(document.body).backgroundColor)).toBe('rgba(0, 0, 0, 0)');
  expect(await page.evaluate(() => getComputedStyle(document.getElementById('npv-bg')!).boxShadow)).toMatch(/200vmax|[0-9]{4}px/);
  await expect.poll(() => page.evaluate(() => getComputedStyle(document.querySelector('.hero-pan > .art')!).opacity)).toBe('0');
  // leaving Home: the app is told to stop and the page is opaque again
  // see-through: the box's middle shows what is behind the page (alpha < 1), a row below the banner does not
  const shot = await page.screenshot({ omitBackground: true });
  const alpha = await page.evaluate(async (b64) => {
    const img = new Image();
    img.src = `data:image/png;base64,${b64}`;
    await img.decode();
    const c = document.createElement('canvas');
    c.width = img.width;
    c.height = img.height;
    const g = c.getContext('2d')!;
    g.drawImage(img, 0, 0);
    // the banner's bottom edge: the art's mask fade, painted over the native picture (12 Dec: "trailers have a hard line cutoff")
    const r = document.querySelector('.hero-art')!.getBoundingClientRect();
    const k = img.width / window.innerWidth;
    const at = (y: number) => g.getImageData(Math.round(1400 * k / k), Math.round(y * k), 1, 1).data[3]!;
    return [g.getImageData(1400, 300, 1, 1).data[3], g.getImageData(1400, 1060, 1, 1).data[3], at(r.top + r.height * 0.9), at(r.bottom - 3)];
  }, shot.toString('base64'));
  expect(alpha[2]).toBeGreaterThan(60); // part-way through the fade
  expect(alpha[2]).toBeLessThan(240);
  expect(alpha[3]).toBeGreaterThan(220); // the page colour at the very edge, as the art fades to it
  expect(alpha[0]).toBeLessThan(16); // really see-through (an ignored hole left it the page colour: Fire TV, 11 Dec)
  expect(alpha[1]).toBe(255);
  await page.getByRole('button', { name: 'Search' }).first().click();
  await expect.poll(async () => (await calls(page)).some((c) => c.m === 'stop')).toBe(true);
  await expect(page.locator('html')).not.toHaveClass(/\bnpv\b/);
});

test('TV app: a clip the app can not play falls back to the in-page preview', async ({ page }) => {
  await page.setViewportSize({ width: 1920, height: 1080 });
  await fakeApp(page, { fail: true });
  await signIn(page);
  await page.goto('/?layout=tv');
  const hero = page.getByTestId('hero-preview');
  await expect(hero).toHaveAttribute('data-kind', 'direct', { timeout: 15_000 });
  await expect(page.locator('html')).not.toHaveClass(/\bnpv\b/);
  await expect(page.locator('.hero video')).toHaveCount(1);
});

test('TV app: a TV that outputs 1080p gets a 1080p clip, not 4K; a failed clip reports what the app saw', async ({ page }) => {
  await page.setViewportSize({ width: 1920, height: 1080 });
  await fakeApp(page, { screen: 1080, fail: true });
  const logs: string[] = [];
  page.on('request', (r) => r.url().includes('/api/client-log') && r.method() === 'POST' && logs.push(r.postData() ?? ''));
  await signIn(page);
  await page.goto('/?layout=tv');
  await expect.poll(async () => (await calls(page)).find((c) => c.m === 'play')?.a?.url as string | undefined, { timeout: 15_000 }).toMatch(/&h=1080&v=1080(&n=1)?(&i=1)?$/);
  await expect.poll(() => logs.some((l) => /"surface":"native"/.test(l) && /"underruns":3/.test(l)), { timeout: 10_000 }).toBe(true);
});

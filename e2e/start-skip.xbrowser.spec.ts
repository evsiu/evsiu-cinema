// How a converted film starts on a fast, a slow and an unmeasurable connection, and how a skip into a part nobody loaded gets its head
// start, on every browser family (24 Dec 2026: an iPhone away from home waited 11-17 s, was asked a question and started twice).
// The page is the real one against the real server code (tests/live-fake); the film and the connection are made here.
import { expect, test, type Page } from '@playwright/test';
import { hasFfmpeg, realFilm, VOICES, type RealFilm } from '../tests/helpers/realfilm';
import { planStart } from '../shared/quality/smartstart';

const LIVE = `http://127.0.0.1:${process.env.E2E_LIVE_PORT ?? 4321}`;
test.skip(!hasFfmpeg, 'needs ffmpeg');
let film: RealFilm | undefined;
let made: boolean | undefined;
test.afterAll(() => film?.close());

interface Sent { play: boolean; maxBitrateMbps?: number; event?: string; playSessionId?: string }
/** the rate asked for by each start, in order */
const starts = (page: Page) => page.evaluate(() => (window as unknown as { __sent: Sent[] }).__sent.filter((x) => x.play).map((x) => x.maxBitrateMbps ?? null));
/** the plays the page ended (a report may be delivered twice on purpose: counted by the play it ends) */
const ended = (page: Page) => page.evaluate(() => new Set((window as unknown as { __sent: Sent[] }).__sent.filter((x) => x.event === 'stop').map((x) => x.playSessionId)).size);
interface Net { /** the connection as the probe finds it (Mbps); null = it can't be measured */ mbps: number | null; /** what the page's own traffic suggests before that */ guess?: number; /** the rate of the converted film */ sent?: number; /** open the title page first and press Play there; the line as the title page finds it beside its own traffic */ titlePage?: boolean; /** a picture is put on the page while the line is measured */ latePicture?: boolean; fixed?: boolean; /** true = this piece of the film is not there yet */ hold?: (piece: number) => boolean }
/** opens a 15 Mbps film the server sends as 8 Mbps; answers what the page asked of the server */
async function open(page: Page, net: Net) {
  const seen = { probes: 0, loadingAtProbe: [] as number[], aims: [] as number[] };
  // what the page sends is noted in the page: Playwright can't read a request's body in a browser as old as Samsung's
  await page.addInitScript(() => {
    const w = window as unknown as { __sent: Sent[] };
    w.__sent = [];
    const real = window.fetch;
    window.fetch = (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input instanceof Request ? input.url : input);
      if (init?.method === 'POST' && typeof init.body === 'string' && /\/api\/play(\/|back\/report)/.test(url)) w.__sent.push({ play: url.includes('/api/play/'), ...JSON.parse(init.body) });
      return real.call(window, input, init);
    };
  });
  await page.goto(`${LIVE}/profiles`);
  const h264 = await page.evaluate(() => { const M = window.MediaSource ?? (window as unknown as { ManagedMediaSource?: typeof MediaSource }).ManagedMediaSource; return !M || (M.isTypeSupported('video/mp4;codecs="avc1.42C01E"') && M.isTypeSupported('audio/mp4;codecs="mp4a.40.2"')); });
  if (!film || made !== h264) film = realFilm((made = h264));
  await page.route('**/api/playback/report', (r) => r.fulfill({ status: 200, contentType: 'application/json', body: '{"ok":true}' }));
  await page.route('**/api/stream/realfilm/**', async (r) => {
    const url = new URL(r.request().url());
    const path = url.pathname.replace('/api/stream/realfilm/', '');
    if (path === 'evsiu/aim') { seen.aims.push(Number(url.searchParams.get('sec'))); return r.fulfill({ status: 204 }); }
    const n = Number(/^(\d+)\.mp4$/.exec(path)?.[1] ?? NaN);
    while (Number.isFinite(n) && net.hold?.(n)) await new Promise((res) => setTimeout(res, 50));
    const a = await film!.answer(path);
    await (a ? r.fulfill({ status: 200, contentType: a.type, body: a.body }) : r.fulfill({ status: 404 })).catch(() => {});
  });
  // the page's own reading of the connection is replaced as a whole: its numbers would be this machine's
  await page.route('**/api/probe**', async (r) => {
    seen.probes++;
    if (net.mbps === null) return r.abort();
    // the player's backdrop may be drawn in the middle of the measurement (the title's details came late): it waits as well
    if (net.latePicture) await page.evaluate(() => { const im = document.createElement('img'); im.id = 'late-picture'; im.src = '/api/img?late=1'; document.body.append(im); });
    // 100 KB, over as long as this connection takes for it
    seen.loadingAtProbe.push(await page.evaluate(() => Array.from(document.images).filter((i) => i.getAttribute('src') && !i.complete && !/^(data|blob):/.test(i.src)).length));
    // the title page's reading must say enough to count (256 KB); this machine hands it over at once: at most 26 Mbps
    await r.fulfill({ status: 200, contentType: 'application/octet-stream', body: Buffer.alloc(net.titlePage && seen.probes === 1 ? 262_144 : 100_000) });
  });
  await page.route('**/api/warm/**', (r) => {
    // before the probe the page only has a guess from the pictures it loaded: a slow one, as on the phone
    const link = seen.probes && net.mbps !== null ? net.mbps : net.guess ?? 5;
    const plan = planStart({ rIngest: 200, rClient: link, sentMbps: net.sent ?? 8, bins: [], binSec: 2, avgMbps: 15.4, durationSec: 6000 });
    return r.fulfill({ json: { state: 'warming', warmedBytes: 0, ingestMbps: 200, plan, etaSec: null, ready: plan.mode === 'now' } });
  });
  let n = 0;
  await page.route('**/api/play/**', async (r) => {
    if (r.request().method() !== 'POST') return r.continue();
    n++;
    const res = await r.fetch({ postData: r.request().postData() ?? '{"startSec":0}' });
    const j = (await res.json()) as Record<string, unknown>;
    return r.fulfill({ response: res, json: {
      ...j, url: '/api/stream/realfilm/master.m3u8', protocol: 'hls', startSec: 0, durationSec: 60, segments: [], chapters: [], next: undefined, trickplay: undefined, audioIndex: 2, audioChoice: undefined,
      warm: { id: `w${n}`, local: false }, bitrateMbps: 15.4, convert: { mbps: net.sent ?? 8, ...(net.fixed ? { fixed: true } : {}) },
      audioTracks: VOICES.map(({ hz: _, ...v }) => v), subtitleTracks: [],
    } });
  });
  await page.getByTestId('profile-edison').click();
  if (await page.getByTestId('pin-password').count()) {
    await page.getByTestId('pin-password').fill('1234');
    await page.getByTestId('pin-password-go').click();
  }
  await expect(page.getByTestId('home')).toBeVisible();
  if (net.titlePage) {
    await page.evaluate(() => { history.pushState({}, '', '/title/movie/tmdb-movie-900001'); window.dispatchEvent(new PopStateEvent('popstate')); });
    await expect.poll(() => seen.probes, { timeout: 15_000 }).toBe(1);
    await page.waitForTimeout(300);
  }
  await page.evaluate(() => { history.pushState({}, '', '/play/tmdb-movie-900001?restart=1'); window.dispatchEvent(new PopStateEvent('popstate')); });
  return seen;
}
const time = (page: Page) => page.evaluate(() => document.querySelector<HTMLVideoElement>('.vp video')?.currentTime ?? 0);
const plays = (page: Page) => expect.poll(() => time(page), { timeout: 30_000 }).toBeGreaterThan(0.5);

test('a connection that carries the converted film: it starts, once, with no question', async ({ page }) => {
  await open(page, { mbps: 12 });
  await plays(page);
  await expect(page.getByTestId('smart-start')).toHaveCount(0);
  expect(await starts(page)).toEqual([null]);
  // the lock screen's picture is fetched while the film's first pieces load: never the original file (1.5 MB, twice)
  const art = await page.evaluate(() => navigator.mediaSession?.metadata?.artwork?.map((x) => x.src) ?? []);
  for (const src of art) expect(src).toMatch(/[?&]w=1280/);
});

test('a slower connection: it starts at a rate that fits, with no question', async ({ page }) => {
  await open(page, { mbps: 5 });
  await plays(page);
  await expect(page.getByTestId('smart-start')).toHaveCount(0);
  expect(await starts(page)).toEqual([null, 3.5]);
  expect(await ended(page)).toBe(1); // the first conversion is ended, not left running
});

test('pictures out of the cache made a slow connection look fast: a big conversion starts at a rate that fits', async ({ page }) => {
  await open(page, { mbps: 12, guess: 500, sent: 25.7 });
  await plays(page);
  await expect(page.getByTestId('smart-start')).toHaveCount(0);
  expect(await starts(page)).toEqual([null, 8.4]);
});

test('a low reading taken beside the title page’s own traffic lowers nothing: the player measures again, alone', async ({ page }) => {
  const seen = await open(page, { mbps: 90, sent: 25.7, titlePage: true });
  await plays(page);
  expect(seen.probes).toBe(2);
  expect(await starts(page)).toEqual([null]);
});

test('no picture is loading while the line is measured, and the player’s own backdrop still comes', async ({ page }) => {
  let asked = 0;
  // the full-size backdrops take longer than the measurement
  await page.route(/\/api\/img.*/, async (r) => {
    if (/\/play\//.test(page.url())) asked++;
    await new Promise((res) => setTimeout(res, 800));
    await r.continue().catch(() => {});
  });
  const seen = await open(page, { mbps: 12, sent: 25.7, latePicture: true });
  await plays(page);
  expect(seen.loadingAtProbe).toEqual([0]);
  await expect(page.locator('#late-picture')).toHaveAttribute('src', '/api/img?late=1'); // and it is asked for afterwards
  expect(asked).toBeGreaterThan(0);
  expect(await starts(page)).toEqual([null, 8.4]);
});

test('a big conversion on a fast connection starts once, untouched', async ({ page }) => {
  await open(page, { mbps: 90, sent: 25.7 });
  await plays(page);
  expect(await starts(page)).toEqual([null]);
});

test('Original picked on a slow connection: it asks before it lowers anything', async ({ page }) => {
  await open(page, { mbps: 5, fixed: true });
  await expect(page.getByTestId('smart-start')).toHaveAttribute('data-bottleneck', 'client', { timeout: 30_000 });
  await page.getByTestId('smart-full').click();
  await plays(page);
  expect(await starts(page)).toEqual([null]);
});

test('a connection that can’t be measured: full quality, never lowered on a guess', async ({ page }) => {
  await open(page, { mbps: null });
  await plays(page);
  expect(await starts(page)).toEqual([null]);
});

test('the bar held on a part nobody loaded: the server hears of it before the finger lifts, and the skip lands there', async ({ page }) => {
  let held = true;
  const seen = await open(page, { mbps: 100, hold: (n) => held && n >= 6 });
  await plays(page);
  await page.evaluate(() => document.querySelector('.vp')!.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, clientX: 200, clientY: 200 })));
  if (!(await page.locator('.vp.show').count())) await page.keyboard.press('ArrowDown');
  await expect(page.locator('.vp.show')).toHaveCount(1);
  if (await page.locator('html.layout-tv').count()) {
    // the remote: three quick presses to the right (10, 10 and 20 s) land as one skip
    for (let i = 0; i < 3; i++) await page.keyboard.press('ArrowRight');
    await expect.poll(() => seen.aims.length).toBeGreaterThan(0);
    const to = seen.aims[seen.aims.length - 1];
    expect(to).toBeGreaterThan(18);
    held = false;
    await expect.poll(() => time(page), { timeout: 30_000 }).toBeGreaterThan(to + 1);
    return;
  }
  const box = (await page.getByTestId('scrubber').boundingBox())!;
  const y = box.y + box.height / 2;
  await page.mouse.move(box.x + box.width * 0.1, y);
  await page.mouse.down();
  for (const f of [0.3, 0.5, 0.7]) await page.mouse.move(box.x + box.width * f, y);
  await expect.poll(() => seen.aims.length).toBeGreaterThan(0);
  expect(Math.abs(seen.aims[seen.aims.length - 1] - 42)).toBeLessThan(5);
  expect(await time(page)).toBeLessThan(30); // still held: nothing jumped
  await page.mouse.up();
  held = false;
  await expect.poll(() => time(page), { timeout: 30_000 }).toBeGreaterThan(42.3);
});

// How fast it feels, on every browser family (playwright.xbrowser.config.ts), at home and over a phone's connection. The app times itself
// on every device (web/src/app/feel.ts); here a second clock in the page checks that what it says is true, and every number has a limit, so
// a change that makes a start, a skip, a page or a button slow fails. The numbers are printed for each browser ("speed" lines in the log).
import { expect, test, type Page } from '@playwright/test';
import { hasFfmpeg } from '../tests/helpers/realfilm';
import { closeFilm, open, time } from './support/realplay';
import { loadFresh } from './support/reload';

type Row = { k: string; what: string; ms: number | null; end?: string; loaded?: boolean; presses?: number; by?: number; askMs?: number; doneMs?: number; artMs?: number; file?: Record<string, unknown> };
const rows = (page: Page): Promise<Row[]> => page.evaluate(() => (window as unknown as { __evsiuFeel?: () => never[] }).__evsiuFeel?.() ?? []);
const ready = (page: Page) => expect.poll(() => page.evaluate(() => '__evsiuFeel' in window), { timeout: 20_000 }).toBe(true);
const say = (what: string, r: Row | undefined) => console.log(`speed ${test.info().project.name}: ${what} ${r?.ms} ms${r?.doneMs ? `, all done ${r.doneMs}` : ''}${r?.artMs ? `, pictures ${r.artMs}` : ''}`);

/** a second clock, from a press until the film's time goes on. The press and what it does (`to`: a jump the way the bar makes it) happen in
 *  the same moment as the clock starts: a round trip from the test in between is time the film runs on, or that only one of the clocks counts */
const clock = (page: Page, to?: number) => page.evaluate((s) => {
  const w = window as unknown as { __mine?: number };
  w.__mine = undefined;
  window.dispatchEvent(new PointerEvent('pointerup', { bubbles: true }));
  const t0 = performance.now();
  if (s !== null) document.querySelector<HTMLVideoElement>('.vp video')!.currentTime = s;
  let at: number | null = null;
  const look = () => {
    const v = document.querySelector<HTMLVideoElement>('.vp video');
    if (v && !v.seeking && v.readyState >= 2) {
      if (at === null || v.currentTime < at) at = v.currentTime;
      else if (v.currentTime > at + 0.02) return void (w.__mine = performance.now() - t0);
    } else at = null;
    requestAnimationFrame(look);
  };
  look();
}, to ?? null);
const mine = async (page: Page) => {
  await expect.poll(() => page.evaluate(() => (window as unknown as { __mine?: number }).__mine), { timeout: 45_000 }).toBeTruthy();
  return page.evaluate(() => (window as unknown as { __mine?: number }).__mine!);
};
const last = async (page: Page, k: string, n: number) => {
  await expect.poll(async () => (await rows(page)).filter((r) => r.k === k).length, { timeout: 45_000, message: `${k} number ${n} is timed` }).toBeGreaterThanOrEqual(n);
  return (await rows(page)).filter((r) => r.k === k)[n - 1]!;
};

/** what a piece of film costs on the way: `wait` until its first byte, then `mbps` */
const LINKS = {
  home: { wait: 5, mbps: 200, start: 4000, skip: 2000 },
  cellular: { wait: 150, mbps: 6, start: 7000, skip: 4000 },
} as const;

for (const [name, link] of Object.entries(LINKS)) test(`a film starts and skips fast, ${name}, and the app's own timing is the truth`, async ({ page }) => {
  test.skip(!hasFfmpeg, 'needs ffmpeg');
  test.setTimeout(180_000);
  const sent: Array<{ env: { form: string }; rows: Row[] }> = [];
  await page.route('**/api/feel', (r) => { try { sent.push(JSON.parse(r.request().postData() ?? '{}')); } catch { /* Playwright can't read a body in Samsung's old browser */ } return r.continue(); });
  let extra = 0; // the server has to fetch the piece first
  await open(page, async (path) => {
    if (/\.mp4$|\.m4s$/.test(path)) await new Promise((res) => setTimeout(res, link.wait + (90_000 * 8) / (link.mbps * 1000) + extra));
    return false;
  }, async () => { await ready(page); await clock(page); });

  const start = await last(page, 'start', 1);
  const real = await mine(page);
  say(`${name}, start`, start);
  expect(Math.abs(start.ms! - real), `the app says ${start.ms}, the second clock ${Math.round(real)}`).toBeLessThan(300);
  expect(start.ms!).toBeLessThan(link.start);

  // a spot that is there already
  await expect.poll(() => page.evaluate(() => { const v = document.querySelector<HTMLVideoElement>('.vp video')!; return v.buffered.length ? v.buffered.end(v.buffered.length - 1) - v.currentTime : 0; }), { timeout: 30_000 }).toBeGreaterThan(9);
  await clock(page, (await time(page)) + 5);
  const near = await last(page, 'skip', 1);
  say(`${name}, skip to a loaded spot`, near);
  expect(near.loaded).toBe(true);
  expect(near.by).toBeGreaterThan(2);
  const nearReal = await mine(page);
  expect(Math.abs(near.ms! - nearReal), `the app says ${near.ms}, the second clock ${Math.round(nearReal)}`).toBeLessThan(300);
  expect(near.ms!).toBeLessThan(1500);

  // a spot that is not, which the server has to get first
  const ahead = await page.evaluate(() => { const v = document.querySelector<HTMLVideoElement>('.vp video')!; return Math.max(0, ...Array.from({ length: v.buffered.length }, (_, i) => v.buffered.end(i))); });
  test.info().annotations.push({ type: 'loaded up to', description: String(ahead) });
  if (ahead < 50) {
    extra = 700;
    await clock(page, 55);
    const far = await last(page, 'skip', 2);
    say(`${name}, skip to a spot not loaded (0.7 s at the server)`, far);
    expect(far.loaded).toBe(false);
    const farReal = await mine(page);
    expect(Math.abs(far.ms! - farReal), `the app says ${far.ms}, the second clock ${Math.round(farReal)}`).toBeLessThan(300);
    expect(far.ms!).toBeGreaterThan(600);
    expect(far.ms!).toBeLessThan(link.skip + extra);
    extra = 0;
  }

  // the numbers reach the server as the app is put away, with the device and the file and nothing that names the title
  await page.evaluate(() => { Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true }); document.dispatchEvent(new Event('visibilitychange')); });
  if (test.info().project.name !== 'samsung') {
    await expect.poll(() => sent.flatMap((s) => s.rows).filter((r) => r.k === 'start' || r.k === 'skip').length).toBeGreaterThanOrEqual(2);
    expect(JSON.stringify(sent)).not.toMatch(/900001|Meridian/i);
    expect(sent[0]!.env.form).toMatch(/^(tv|phone|tablet|desktop)$/);
  }
});

const go = (page: Page, url: string) => page.evaluate((u) => { history.pushState({}, '', u); window.dispatchEvent(new PopStateEvent('popstate')); }, url);
const PAGES = ['/movies', '/shows', '/sports', '/live', '/mylist', '/search', '/browse', '/title/movie/m-meridian', '/title/show/s-lowtide', '/person/p-elias', '/downloads', '/settings/playback', '/'];

test('every page is up soon after the press, and every button answers at once', async ({ page }) => {
  test.setTimeout(240_000);
  await loadFresh(page, '/profiles');
  await page.getByTestId('profile-edison').click();
  await expect(page.getByTestId('home')).toBeVisible();
  await ready(page);
  const slow: string[] = [];
  let n = (await rows(page)).filter((r) => r.k === 'page').length;
  for (const url of PAGES) {
    await go(page, url);
    // (a row that waits for its pictures can come after the next page's: by address, not by order)
    const place = url.replace(/^(\/title\/\w+|\/person)\/.*/, '$1/:id').replace(/^(\/(?:live|settings))\/.+/, '$1/:id');
    await expect.poll(async () => (await rows(page)).filter((r) => r.k === 'page').length, { timeout: 30_000, message: `${url} is timed` }).toBeGreaterThan(n).catch((e: Error) => { slow.push(`${url} never timed: ${e.message.split('\n')[0]}`); });
    n = (await rows(page)).filter((r) => r.k === 'page').length;
    const r = (await rows(page)).filter((x) => x.k === 'page' && x.what === place).pop();
    say(url, r);
    if (r && (r.ms === null || r.ms > 3000)) slow.push(`${url}: ${r.ms} ms`);
  }
  // buttons: press to the first change on the screen
  const button = async (id: string) => {
    const before = (await rows(page)).filter((r) => r.k === 'press').length;
    await page.getByTestId(id).first().click();
    const r = await last(page, 'press', before + 1);
    say(id, r);
    if (r.ms === null || r.ms > 600) slow.push(`${id}: ${r.ms} ms`);
  };
  await go(page, '/title/movie/m-meridian');
  await expect(page.getByTestId('title-mylist')).toBeVisible();
  await button('title-mylist');
  await button('title-mylist');
  await go(page, '/settings/playback');
  await expect(page.getByTestId('setting-autoplayNext')).toBeVisible();
  await button('setting-autoplayNext');
  await button('setting-autoplayNext');
  expect(slow).toEqual([]);
});

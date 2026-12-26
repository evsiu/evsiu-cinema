// A show or film page at its busiest (every tag, a next episode, "leaves tonight", a part-watched episode) keeps its order on every device:
// the details are one line (two tidy ones on a phone and an upright tablet), nothing touches or covers anything, the gaps are even, and
// the TV app's "Update" sits in the top bar's own line (26 Dec 2026, Edison: "two lines not one", "it overlaps other things").
import { expect, test, type Page } from '@playwright/test';
import { focusedId, press } from './support/dpad';

const DAY = 86_400_000;
const at = (days: number) => new Date(Date.now() + days * DAY).toISOString();

/** the server's answer for a title, with everything a page can carry at once */
async function busiest(page: Page) {
  await page.route(/\/api\/title\/(show|movie)\/[^/?]+(\?|$)/, async (route) => {
    const res = await route.fetch();
    const t = await res.json().catch(() => null);
    if (!t?.title) return route.fulfill({ response: res });
    const show = t.kind === 'show';
    await route.fulfill({
      response: res,
      json: {
        ...t, year: 2026, genres: ['Science Fiction', 'Fantasy'], cert: show ? 'TV-PG' : 'PG-13', badges: ['4K', 'HDR10+', 'Dolby Vision', 'CC', 'Atmos', 'AD'],
        nasLeaves: { at: at(0.05), why: 'watched', episode: show ? 'S1 · E1' : undefined },
        facts: { countries: [], companies: [], networks: [], keywords: [], ...t.facts, score: 7.5, votes: 900, spokenLanguages: ['English', 'French', 'Spanish'], nextEpisode: { season: 1, number: 3, airDate: at(8).slice(0, 10) }, releases: { digital: at(8).slice(0, 10) } },
      },
    });
  });
}

async function signIn(page: Page, layout: string) {
  await page.goto(`/profiles?layout=${layout}`);
  await page.evaluate(() => localStorage.clear());
  await page.goto(`/profiles?layout=${layout}`);
  await page.getByTestId('profile-edison').click();
  await page.getByTestId('pin-password').fill('1234');
  await page.getByTestId('pin-password').press('Enter');
  await expect(page.getByTestId('home')).toBeVisible();
}

const SIZES = [
  { name: 'Zidoo, Samsung, LG', w: 1920, h: 1080, layout: 'tv', lines: 1, must: ['4K', 'Dolby Vision', 'Dolby Atmos', 'HDR10+', 'CC'] },
  { name: '720p TV', w: 1280, h: 720, layout: 'tv', lines: 1, must: ['4K', 'Dolby Vision', 'Dolby Atmos', 'HDR10+', 'CC'] },
  { name: 'Fire TV, Google TV', w: 960, h: 540, layout: 'tv', lines: 1, must: ['4K', 'Dolby Vision', 'Dolby Atmos'] },
  { name: 'computer', w: 1440, h: 900, layout: 'web', lines: 1, must: ['4K', 'Dolby Vision', 'Dolby Atmos', 'HDR10+', 'CC'] },
  { name: 'small window', w: 1100, h: 760, layout: 'web', lines: 1, must: ['4K', 'Dolby Vision', 'Dolby Atmos'] },
  { name: 'upright tablet', w: 820, h: 1180, layout: 'web', lines: 2, must: ['4K', 'Dolby Vision', 'Dolby Atmos', 'HDR10+', 'CC'] },
  { name: 'phone', w: 390, h: 844, layout: 'web', lines: 2, must: ['4K', 'Dolby Vision'] },
];

// one sign-in per test, not per size: the server allows a few a minute, for all the specs that share it
test('title page at its busiest, on every size of screen', async ({ page }) => {
  test.setTimeout(180_000);
  await busiest(page);
  await signIn(page, 'web');
  for (const s of SIZES) await test.step(s.name, async () => {
    await page.setViewportSize({ width: s.w, height: s.h });
    for (const path of ['/title/show/tmdb-tv-900101', '/title/movie/tmdb-movie-900001']) {
      await page.goto(`${path}?layout=${s.layout}`);
      await expect(page.getByTestId('title-page')).toBeVisible();
      await expect(page.getByTestId('title-coming')).toBeVisible();
      await page.evaluate(() => document.fonts.ready);
      await page.waitForTimeout(600);
      const got = await page.evaluate(() => {
        const box = (e: Element) => e.getBoundingClientRect();
        const meta = document.querySelector('.title-meta')!;
        // what a viewer sees: items inside their own clipped line
        const items = [...meta.querySelectorAll('.tm-facts > *, .tm-tags > *')].filter((e) => { const r = box(e), p = box(e.parentElement!); return r.top < p.bottom - 1 && r.bottom > p.top + 1; });
        const mid = items.map((e) => Math.round((box(e).top + box(e).bottom) / 2));
        const lines = mid.filter((m, i) => !mid.slice(0, i).some((x) => Math.abs(x - m) <= 3)).length;
        const cut = items.filter((e) => { const r = box(e), p = box(e.parentElement!); return r.right > p.right + 1 || r.bottom > p.bottom + 1 || r.top < p.top - 1 || (!e.classList.contains('tm-genres') && e.scrollWidth > e.clientWidth + 1); }).map((e) => e.textContent);
        const blocks = [...document.querySelectorAll('.title-hero > *')].filter((e) => box(e).height > 0).map((e) => ({ n: e.className.split(' ')[0], top: box(e).top, bottom: box(e).bottom }));
        const gaps = blocks.slice(1).map((b, i) => ({ between: `${blocks[i]!.n} / ${b.n}`, px: Math.round(b.top - blocks[i]!.bottom) }));
        const bar = Math.max(...['.tabbar', '.top-right', '.brand-seal'].map((q) => document.querySelector(q)).filter((e) => !!e && box(e).height > 0).map((e) => box(e!).bottom));
        const rem = parseFloat(getComputedStyle(document.documentElement).fontSize);
        return { lines, cut, gaps, rem, underBar: blocks[0]!.top - bar, tags: items.map((e) => e.textContent), right: Math.max(...items.map((e) => box(e).right)), whenLines: Math.round(box(document.querySelector('.title-when')!).height / box(document.querySelector('.title-coming')!).height) };
      });
      expect(got.lines, `${path}: lines of details`).toBe(s.lines);
      expect(got.cut, `${path}: cut words`).toEqual([]);
      for (const m of s.must) expect(got.tags, `${path}: ${m}`).toContain(m);
      expect(got.right).toBeLessThanOrEqual(s.w);
      expect(got.underBar, `${path}: under the top bar`).toBeGreaterThanOrEqual(8);
      for (const g of got.gaps) expect(g.px, `${path}: ${g.between}`).toBeGreaterThanOrEqual(6);
      const by = (n: string) => got.gaps.find((g) => g.between.includes(n))!.px;
      // Play has the same room above and below
      expect(Math.abs(by('/ title-actions') - by('title-actions /')), JSON.stringify(got.gaps)).toBeLessThanOrEqual(3);
      expect(by('/ title-actions')).toBeGreaterThanOrEqual(got.rem);
      if (s.w > 760) expect(got.whenLines, 'next episode and "leaves" share a line').toBe(1);
    }
  });
});

test('TV app: a waiting update sits in the top bar and covers nothing', async ({ page }) => {
  await page.addInitScript(() => {
    const w = window as unknown as { evsiuNative: unknown; __upd: string[] };
    w.__upd = [];
    w.evsiuNative = { capabilities: () => '{}', play: () => false, version: () => '0.18.8 (58)', features: () => 'update:1,updbar:1', checkForUpdates: () => w.__upd.push('open'), updateInBar: (on: boolean) => w.__upd.push(`bar:${on}`) };
  });
  // (an unread notification takes the gear's one dot; another spec on the same server can leave one)
  await page.route(/\/api\/notifications(\?|$)/, async (route) => {
    const res = await route.fetch();
    const body = JSON.stringify(await res.json().catch(() => [])).replace(/"read":false/g, '"read":true');
    await route.fulfill({ response: res, body });
  });
  await page.route('**/api/app/android/latest*', (r) => r.fulfill({ json: { versionCode: 999, versionName: '0.18.9-411', package: 'com.evsiu.cinema.tv' } }));
  await busiest(page);
  await signIn(page, 'tv');
  for (const s of SIZES.filter((x) => x.layout === 'tv')) await test.step(s.name, async () => {
    await page.setViewportSize({ width: s.w, height: s.h });
    await page.goto('/title/show/tmdb-tv-900101?layout=tv');
    await expect(page.getByTestId('title-page')).toBeVisible();
    // the app is told to keep its own capsule away
    await expect.poll(() => page.evaluate(() => (window as unknown as { __upd: string[] }).__upd)).toContain('bar:true');
    await expect(page.getByTestId('top-settings')).toHaveAttribute('aria-label', /update available/);
    const chip = page.getByTestId('top-update');
    if (s.w > 1100) {
      await expect(chip).toBeVisible();
      const [c, bar, gear] = await Promise.all([chip.boundingBox(), page.locator('.tabbar').boundingBox(), page.getByTestId('top-settings').boundingBox()]);
      expect(c!.x - (bar!.x + bar!.width), 'room to the tabs').toBeGreaterThanOrEqual(12);
      expect(gear!.x - (c!.x + c!.width), 'room to the gear').toBeGreaterThanOrEqual(6);
      expect(Math.abs(c!.y + c!.height / 2 - (gear!.y + gear!.height / 2)), 'one line').toBeLessThanOrEqual(1.5);
      // the remote reaches it: Up from Play, Right along the bar, OK opens the update
      await expect.poll(() => focusedId(page)).toBe('title-play');
      await expect.poll(async () => { if ((await focusedId(page))?.startsWith('title-')) await press(page, 'ArrowUp'); return focusedId(page); }).toMatch(/^(tab|top)-/);
      for (let i = 0; i < 12 && (await focusedId(page)) !== 'top-update'; i++) await press(page, 'ArrowRight');
      expect(await focusedId(page)).toBe('top-update');
      await page.keyboard.press('Enter');
      await expect.poll(() => page.evaluate(() => (window as unknown as { __upd: string[] }).__upd)).toContain('open');
    } else {
      await expect(chip).toHaveCount(0);
      await expect(page.locator('.dot-update')).toBeVisible();
    }
  });
});

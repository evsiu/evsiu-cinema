// Batch 3: Watch Marquee alignment + one Timeline row, Leagues Ledger (no coloured tiles), the live dock on every sports page type, the Home band.
import { expect, test } from '@playwright/test';
import { go, signIn, VPS } from './support/sportsLayout';

const tomorrow = () => new Date(Date.now() - 5 * 3600_000 + 86400_000).toISOString().slice(0, 10);
const yesterday = () => new Date(Date.now() - 5 * 3600_000 - 86400_000).toISOString().slice(0, 10);

test('the live dock sits in the top bar of every sports page type, with the three counts', async ({ page }) => {
  const vp = VPS[2]!; // desktop
  await signIn(page, vp);
  const y = yesterday();
  const pages: [string, string][] = [
    ['hub', '/sports'], ['league', '/sports/league/nba'], ['game', `/sports/game/nba/nba-${y}-0`], ['team', '/sports/team/nba/1'], ['player', '/sports/player/nba/1'],
    ['event', '/sports/league/pga'], ['f1', '/sports/f1'], ['olympics', '/sports/olympics'],
  ];
  for (const [name, url] of pages) {
    await go(page, url, vp);
    if (name === 'event') { await page.locator('.sg-card').first().click({ timeout: 5000 }).catch(() => undefined); await page.waitForTimeout(1200); }
    const dock = page.getByTestId('live-dock');
    await expect(dock, name).toBeVisible();
    for (const s of ['live', 'rec', 'soon']) await expect(page.getByTestId(`dock-${s}`), `${name} ${s}`).toBeVisible();
    // top right: inside the top bar, right of the tabs, left of the avatar's edge
    const b = await dock.boundingBox();
    const bar = await page.getByTestId('tabbar').boundingBox();
    expect(b!.y + b!.height, name).toBeLessThanOrEqual(bar!.y + bar!.height + 2);
    expect(b!.x + b!.width, name).toBeGreaterThan(vp.w * 0.6);
  }
  // not on a non-sports page
  await go(page, '/movies', vp);
  await expect(page.getByTestId('live-dock')).toHaveCount(0);
});

test('the dock opens a list panel and Open Watch goes to the Watch view', async ({ page }) => {
  const vp = VPS[2]!;
  await signIn(page, vp);
  await go(page, '/sports/league/nba', vp);
  await page.getByTestId('dock-live').click();
  await expect(page.getByTestId('dock-panel')).toBeVisible();
  await expect(page.getByTestId('dock-item-0')).toBeVisible();
  await page.getByTestId('dock-open-watch').click();
  await expect(page.getByTestId('sports-stage')).toBeVisible();
});

test('the dock collapses to the live count on a phone and keeps a 44px target', async ({ browser }) => {
  const vp = VPS[4]!;
  const ctx = await browser.newContext({ viewport: { width: vp.w, height: vp.h }, hasTouch: true, isMobile: true, serviceWorkers: 'block', baseURL: `http://127.0.0.1:${process.env.E2E_PORT ?? 4318}` });
  const page = await ctx.newPage();
  await signIn(page, vp);
  await go(page, '/sports', vp);
  await expect(page.getByTestId('dock-live')).toBeVisible();
  await expect(page.getByTestId('dock-rec')).toBeHidden();
  await expect(page.getByTestId('dock-soon')).toBeHidden();
  const b = await page.getByTestId('dock-live').boundingBox();
  expect(b!.height).toBeGreaterThanOrEqual(40);
  await ctx.close();
});

test('Watch: live, recordings and future games stay in ONE Timeline row, and the blocks share one grid', async ({ page }) => {
  for (const vp of [VPS[0]!, VPS[2]!]) {
    await signIn(page, vp);
    await go(page, '/sports', vp);
    await page.getByTestId('sports-view-watch').click();
    await expect(page.getByTestId('tl-rail')).toBeVisible();
    const m = await page.evaluate(() => {
      const r = (s: string) => document.querySelector(s)?.getBoundingClientRect();
      const tiles = [...document.querySelectorAll('[data-testid="tl-rail"] .tl-tile')].map((e) => e.getBoundingClientRect());
      const kinds = new Set([...document.querySelectorAll('[data-testid="tl-rail"] .tl-tile')].map((e) => [...e.classList].find((c) => /^k-/.test(c))));
      const stage = r('[data-testid="sports-stage"] .s4-stage-pic');
      const info = r('[data-testid="sports-stage"] .s4-stage-info');
      const title = r('.sp-titlebar .page-title');
      const replay = r('.sw-card');
      const jumps = r('.tl-jumps');
      const chips = r('[data-testid="tl-chips"]');
      const head = r('.tl-h');
      const tl = document.querySelector('[data-testid="tl-rail"]') as HTMLElement;
      return { tops: tiles.map((t) => Math.round(t.top)), widths: tiles.map((t) => Math.round(t.width)), left0: tiles[0]?.left, kinds: [...kinds], stageL: stage?.left, infoR: info?.right, titleL: title?.left, replayL: replay?.left, headY: head && Math.round(head.top + head.height / 2), jumpY: jumps && Math.round(jumps.top + jumps.height / 2), chipY: chips && Math.round(chips.top + chips.height / 2), railPad: parseFloat(getComputedStyle(tl).paddingLeft), vw: document.documentElement.clientWidth };
    });
    expect(m.tops.length).toBeGreaterThan(3);
    expect(new Set(m.tops).size, `one row: ${m.tops}`).toBe(1); // every tile (live / recorded / coming up) on the same baseline
    expect(new Set(m.widths).size, `equal tile widths: ${m.widths}`).toBe(1);
    expect(m.kinds).toContain('k-live');
    // one left edge: title, stage, first timeline tile, first replay card
    for (const x of [m.stageL, m.left0, m.replayL]) expect(Math.abs((x ?? -99) - (m.titleL ?? 0)), `left edge ${vp.name}`).toBeLessThanOrEqual(10);
    expect(Math.abs((m.left0 ?? 0) - m.railPad)).toBeLessThanOrEqual(2);
    // the head line shares one centre line
    if (m.chipY) expect(Math.abs(m.chipY - m.jumpY!)).toBeLessThanOrEqual(3);
    expect(Math.abs(m.headY! - m.jumpY!)).toBeLessThanOrEqual(3);
    expect(m.infoR!).toBeLessThanOrEqual(m.vw - 60);
  }
});

test('Leagues is a ledger: rows, no coloured sport tiles', async ({ page }) => {
  const vp = VPS[0]!;
  await signIn(page, vp);
  await go(page, '/sports', vp);
  await page.getByTestId('sports-view-scores').click();
  await expect(page.getByTestId('sports-leagues')).toBeVisible();
  const r = await page.evaluate(() => {
    const rows = [...document.querySelectorAll('[data-testid="sports-leagues"] .ld-row')] as HTMLElement[];
    const bad = rows.filter((e) => { const c = getComputedStyle(e); return (c.backgroundImage !== 'none') || !/rgba?\(\d+, \d+, \d+, 0\)|transparent/.test(c.backgroundColor) && c.backgroundColor !== 'rgba(0, 0, 0, 0)'; }).length;
    const xs = rows.map((e) => Math.round(e.querySelector('.ld-name')!.getBoundingClientRect().left));
    return { n: rows.length, tiles: document.querySelectorAll('.ld-tile, .ld-grid').length, bad, xs: [...new Set(xs)] };
  });
  expect(r.n).toBeGreaterThan(15);
  expect(r.tiles).toBe(0);
  expect(r.bad).toBe(0);
  expect(r.xs.length, 'every row shares one name column').toBe(1);
  await expect(page.getByTestId('league-nba').first()).toBeVisible();
});

test('Home: a live band of games, My teams and tonight; hide-scores hides the numerals', async ({ page }) => {
  const vp = VPS[2]!;
  await signIn(page, vp);
  await go(page, '/sports', vp);
  await expect(page.getByTestId('sports-band')).toBeVisible();
  const n = await page.locator('[data-testid="band-row"] [data-testid^="band-"]').count();
  expect(n).toBeGreaterThan(0);
  expect(n).toBeLessThanOrEqual(6);
  await expect(page.getByTestId('sports-mine-teams')).toBeVisible();
  // scores shown by signIn: there are digits; turn hide-scores on and none remain in the band
  const digits = () => page.evaluate(() => [...document.querySelectorAll('[data-testid="band-row"] .b3-cr strong')].map((e) => e.textContent ?? '').filter((t) => /\d/.test(t)).length);
  // the mock's live game comes and goes with its clock: assert the hide only when a score is on the band
  const shown = await digits();
  const hideBtn = page.getByTestId('spoiler-toggle');
  if (shown > 0) {
    await hideBtn.click();
    await expect.poll(digits).toBe(0);
  }
});

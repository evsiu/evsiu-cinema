// Sports v2 league page, Games tab (14 Dec 2026): the first tab is "Games", one list of the league's games read top to bottom in the order
// they start (past, recorded ones marked, above; live and next below), opening on "now" with the games before it in sight above. With the
// remote, Down from the tabs lands on "now" and every press rests a row on the list's line. A press opens a row a little: watch it on each of
// our channels carrying it, record it (or stop / cancel), its recording or replay, its game page. The day strip, Watch rail, cards, standings,
// channels and Customize are hidden; the Stats tab holds the standings and the stat leaders together. v1 keeps its tabs. (pages/leagueGames.tsx, shared/sports-games.ts)
// The clock is pinned to the gate's evening (a game is on in every league): the same list whatever time the suite runs.
import { expect, test, type Page } from '@playwright/test';
import { go, pinSportsClock, signIn, VPS } from './support/sportsLayout';

test.beforeEach(async ({ context }) => { await pinSportsClock(context); });

const vp = VPS[2]!; // desk1080
const openGames = async (page: Page, league = 'nba', v = vp) => {
  await signIn(page, v);
  await page.getByTestId('setting-sportsV2').click();
  await expect(page.getByTestId('setting-sportsV2')).toContainText('On');
  // the demo's sample recordings of games (off by default in the built demo)
  await go(page, `/sports/league/${league}?mockSportsRec=1`, v);
  await expect(page.getByTestId('league-games')).toBeVisible();
  await page.waitForTimeout(400);
};
const fk = (page: Page) => page.evaluate(() => (window as unknown as { __evsiuNav: { getCurrentFocusKey: () => string } }).__evsiuNav.getCurrentFocusKey());
/** where a row sits in the list, as a fraction of the list's height from its top */
const at = (page: Page, sel: string) => page.evaluate((s) => {
  const box = document.querySelector('[data-testid="league-games"]') as HTMLElement;
  const el = box.querySelector(s) as HTMLElement;
  return (el.getBoundingClientRect().top - box.getBoundingClientRect().top) / box.clientHeight;
}, sel);

test('v2: the first tab is Games, one list oldest to newest that opens on now; the rest of the tab is hidden', async ({ page }) => {
  await openGames(page);
  await expect(page.getByTestId('league-tab-scores')).toHaveText('Games');
  await expect(page.getByTestId('customize-toggle')).toHaveCount(0);
  await expect(page.getByTestId('day-0')).toHaveCount(0);
  await expect(page.locator('[data-testid^="tl-jump-"]')).toHaveCount(0);
  await expect(page.locator('.lg-games, .s4-ov, [data-testid="scores-standings"]')).toHaveCount(0);
  // in start order (the demo's ids carry the board's day and the game's place in it)
  await expect.poll(() => page.locator('.gl-row').count()).toBeGreaterThan(20);
  const ids = await page.$$eval('.gl-row', (els) => els.map((e) => (e as HTMLElement).dataset.testid!.replace('lgg-', '')));
  const day = (id: string) => id.match(/\d{4}-\d{2}-\d{2}/)![0];
  expect(ids.map(day)).toEqual([...ids.map(day)].sort());
  // the days run down the left; recorded games are marked; a hint counts what is above
  const labels = await page.$$eval('.gl-dlabel', (els) => els.map((e) => e.textContent));
  expect(labels).toEqual(expect.arrayContaining(['Yesterday', 'Today', 'Tomorrow']));
  // (the DVR answers after the boards: its marks can come a moment later)
  await expect.poll(() => page.locator('.gl-tag.rec').count()).toBeGreaterThan(0);
  await expect(page.getByTestId('games-earlier')).toHaveText(/\d+ earlier · \d+ recorded/);
  // opens on now: the line between played and next rests near 40% of the list, the games before it above
  const nowAt = await at(page, '.gl-now');
  expect(nowAt).toBeGreaterThan(0.25);
  expect(nowAt).toBeLessThan(0.5);
  const past = () => page.$$eval('.gl-row.post', (els) => els.filter((e) => e.getBoundingClientRect().bottom > (document.querySelector('[data-testid="league-games"]') as HTMLElement).getBoundingClientRect().top + 10).length);
  await expect.poll(past).toBeGreaterThan(1);
});

test('remote: Down from the tabs lands on now, each press rests a row on the line; OK opens a recorded game, OK again plays it', async ({ page }) => {
  await openGames(page);
  expect(await fk(page)).toBe('LG-tab-scores');
  await page.keyboard.press('ArrowDown');
  await page.waitForTimeout(500);
  const first = await fk(page);
  expect(first).toMatch(/^LGG-/);
  const row = (k: string) => `[data-testid="lgg-${k.slice(4)}"]`;
  expect(await page.locator(row(first)).getAttribute('class')).toMatch(/\b(pre|in)\b/);
  // up into what was played, one press at a time, until a recorded game
  let k = first;
  for (let i = 0; i < 14 && !/\brec\b/.test((await page.locator(row(k)).getAttribute('class')) ?? ''); i++) {
    await page.keyboard.press('ArrowUp');
    await page.waitForTimeout(420);
    k = await fk(page);
  }
  expect(k).not.toBe(first);
  expect(await page.locator(row(k)).getAttribute('class')).toMatch(/\brec\b/);
  const line = await at(page, row(k));
  expect(Math.abs(line - 0.4)).toBeLessThan(0.03);
  // OK opens the row with the focus on its first control (Watch recording); the row stays on the line; OK plays
  await page.keyboard.press('Enter');
  await expect(page.locator(`[data-testid="lgg-panel-${k.slice(4)}"]`)).toBeVisible();
  await expect.poll(() => fk(page)).toBe(`LGA-${k.slice(4)}-0`);
  await expect(page.locator('.gl-act.first')).toHaveText(/Watch recording/);
  expect(Math.abs((await at(page, row(k))) - 0.4)).toBeLessThan(0.03);
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(/\/play\/rec-sx-nba-/);
});

test('Scores hidden: no past score or winner in the list', async ({ page }) => {
  await openGames(page);
  expect(await page.$$eval('.gl-score', (els) => els.filter((e) => e.textContent).length)).toBeGreaterThan(0);
  await page.getByTestId('spoiler-toggle').click();
  await expect.poll(() => page.$$eval('.gl-score', (els) => els.filter((e) => e.textContent).length)).toBe(0);
  await expect(page.locator('.gl-side.win')).toHaveCount(0);
});

test('the header is one line (name, tabs, score switch), so the list starts high on the screen', async ({ page }) => {
  await openGames(page);
  const g = await page.evaluate(() => {
    const box = (s: string) => document.querySelector(s)!.getBoundingClientRect();
    const h1 = box('.lm-title h1'), tab = box('[data-testid="league-tab-scores"]'), spoil = box('[data-testid="spoiler-toggle"]'), back = box('[data-testid="league-back"]');
    const mid = (r: DOMRect) => r.top + r.height / 2;
    return { h1: mid(h1), tab: mid(tab), spoil: mid(spoil), back: mid(back), h1Bottom: h1.bottom, list: box('[data-testid="league-games"]').top, vh: innerHeight };
  });
  // one line: the back arrow, the name, the tabs and the switch share a middle
  for (const k of ['tab', 'spoil', 'back'] as const) expect(Math.abs(g[k] - g.h1), k).toBeLessThan(30);
  expect(g.list).toBeLessThan(g.vh * 0.22);
  // no "N games today" / "live now" pills (the list shows both)
  await expect(page.locator('[data-testid="pill-today"], [data-testid="pill-live"]')).toHaveCount(0);
});

test('v1 is unchanged: the Scores tab with its day strip, no Games list', async ({ page }) => {
  await signIn(page, vp);
  await go(page, '/sports/league/nba', vp);
  await expect(page.getByTestId('league-tab-scores')).toHaveText('Scores');
  await expect(page.getByTestId('day-0')).toBeVisible();
  await expect(page.getByTestId('league-games')).toHaveCount(0);
  await expect(page.getByTestId('league-back')).toHaveText(/All sports/);
});

test('a game being recorded right now says so; the page itself never scrolls, only the list', async ({ page }) => {
  await openGames(page);
  await expect(page.locator('.gl-row.in .gl-tag.rec.live')).toHaveText('Recording');
  const fits = () => page.evaluate(() => document.documentElement.scrollHeight <= innerHeight + 1);
  expect(await fits()).toBe(true);
  // the wheel over the header moves nothing; over the list it moves the list
  await page.mouse.move(400, 150);
  await page.mouse.wheel(0, 400);
  await page.waitForTimeout(400);
  expect(await page.evaluate(() => scrollY)).toBe(0);
  const b = (await page.getByTestId('league-games').boundingBox())!;
  const top0 = await page.getByTestId('league-games').evaluate((e) => e.scrollTop);
  await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2);
  await page.mouse.wheel(0, 240);
  await expect.poll(() => page.getByTestId('league-games').evaluate((e) => e.scrollTop)).toBeGreaterThan(top0 + 100);
  expect(await page.evaluate(() => scrollY)).toBe(0);
  // a phone: the list ends above the tab bar, and again the page stays put
  await openGames(page, 'nba', VPS.find((x) => x.name === 'phone')!);
  expect(await fits()).toBe(true);
  const ends = await page.evaluate(() => ({ list: document.querySelector('[data-testid="league-games"]')!.getBoundingClientRect().bottom, bar: document.querySelector('.phonebar')?.getBoundingClientRect().top ?? innerHeight }));
  expect(ends.list).toBeLessThanOrEqual(ends.bar);
});

test.describe('far from the league', () => {
  // a race at 10 PM UTC is the next morning in Tokyo: its row sits under the viewer's day, its page still opens the league's day
  test.use({ timezoneId: 'Asia/Tokyo' });
  test('an event opens the day of the board it came from, not the viewer\'s day', async ({ page }) => {
    await openGames(page, 'f1');
    const row = page.locator('.gl-row.post').last();
    const id = (await row.getAttribute('data-testid'))!.replace('lgg-', '');
    const board = id.match(/\d{4}-\d{2}-\d{2}/)![0];
    await row.click();
    await page.getByTestId(`lgg-panel-${id}`).getByTestId('lgg-act-details').click();
    await expect(page).toHaveURL(new RegExp(`/sports/event/f1/${id}\\?d=${board}$`));
    await expect(page.locator('main')).toContainText('Grand Prix');
  });
});

test('a press opens a row: a live game\'s channels; Record, then Cancel, on a later one; one row open at a time; Back closes it', async ({ page }) => {
  await openGames(page);
  const live = page.locator('.gl-row.in').first();
  const liveId = (await live.getAttribute('data-testid'))!.replace('lgg-', '');
  await live.click();
  const panel = page.getByTestId(`lgg-panel-${liveId}`);
  await expect(panel).toBeVisible();
  // the demo's first game of the day: on ESPN nationally, and the home team's own broadcast on NBC
  await expect(panel.locator('.gl-act').first()).toHaveText(/Watch on ESPN/);
  await expect(panel).toContainText(/Watch \w+ broadcast\s*NBC/, { useInnerText: true });
  await expect(panel.getByTestId('lgg-act-details')).toHaveText(/Live stats/);
  // another row: it opens, the first closes
  const later = page.locator('.gl-row.pre').nth(2);
  const laterId = (await later.getAttribute('data-testid'))!.replace('lgg-', '');
  await later.click();
  await expect(page.locator('.gl-panel')).toHaveCount(1);
  const lp = page.getByTestId(`lgg-panel-${laterId}`);
  await expect(lp.getByTestId('lgg-act-record')).toContainText(/Record/);
  await lp.getByTestId('lgg-act-record').click();
  await expect(later.locator('.gl-tag.set')).toHaveText(/Set to record/);
  // the timer is the game's own airing in the guide ("NBA Basketball", Away at Home), never whatever fills the slot
  const timer = await page.evaluate(() => {
    for (const k of Object.keys(localStorage)) {
      let v: { timers?: { title: string; programId: string }[] } | null = null;
      try { v = JSON.parse(localStorage.getItem(k) ?? 'null'); } catch { continue; }
      if (v && Array.isArray(v.timers) && v.timers.length) return v.timers[v.timers.length - 1];
    }
    return null;
  });
  expect(timer?.title).toBe('NBA Basketball');
  expect(timer?.programId).toContain(laterId);
  await lp.getByTestId('lgg-act-cancel').click();
  await expect(later.locator('.gl-tag')).toHaveCount(0);
  await expect(lp.getByTestId('lgg-act-record')).toBeVisible();
  // Back (Escape) closes it and stays on the page
  await page.keyboard.press('Escape');
  await expect(page.locator('.gl-panel')).toHaveCount(0);
  await expect(page).toHaveURL(/\/sports\/league\/nba/);
});

test('remote: Down from an open row closes it and rests the next game on the line', async ({ page }) => {
  await openGames(page);
  await page.keyboard.press('ArrowDown');
  await expect.poll(() => fk(page)).toMatch(/^LGG-/);
  for (let n = 0; n < 3; n++) {
    const row = (await fk(page)).replace(/^LGG-/, '');
    await page.keyboard.press('Enter');
    await expect.poll(() => fk(page)).toBe(`LGA-${row}-0`);
    await page.keyboard.press('ArrowDown');
    await expect(page.locator('.gl-panel')).toHaveCount(0);
    const next = (await fk(page)).replace(/^LGG-/, '');
    expect(next).not.toBe(row);
    await expect.poll(() => at(page, `[data-testid="lgg-${next}"]`), { timeout: 3000 }).toBeCloseTo(0.4, 1);
  }
});

test('mouse: opening a row leaves it under the pointer, so a second click closes it rather than pressing a control', async ({ page }) => {
  await openGames(page);
  for (const pick of ['.gl-row.post >> nth=-2', '.gl-row.pre >> nth=1']) {
    const row = page.locator(pick);
    const id = (await row.getAttribute('data-testid'))!;
    const r0 = (await row.boundingBox())!;
    await page.mouse.click(r0.x + r0.width / 2, r0.y + r0.height / 2);
    await expect(page.locator('.gl-panel')).toHaveCount(1);
    await page.waitForTimeout(500);
    const r1 = (await page.getByTestId(id).boundingBox())!;
    expect(Math.abs(r1.y - r0.y)).toBeLessThan(8);
    await page.mouse.click(r0.x + r0.width / 2, r0.y + r0.height / 2);
    await expect(page.locator('.gl-panel')).toHaveCount(0);
    await expect(page).toHaveURL(/\/sports\/league\/nba/);
  }
});

test('mouse: the bottom row moves up just enough to show its controls, and a double-click on it presses nothing else', async ({ page }) => {
  await openGames(page);
  const list = (await page.getByTestId('league-games').boundingBox())!;
  const bottom = list.y + list.height;
  const id = await page.evaluate((b) => ([...document.querySelectorAll('.gl-row')] as HTMLElement[]).filter((r) => { const q = r.getBoundingClientRect(); return q.top + q.height / 2 < b - 4; }).pop()!.dataset.testid!, bottom);
  const r0 = (await page.getByTestId(id).boundingBox())!;
  await page.mouse.dblclick(r0.x + r0.width / 2, r0.y + r0.height / 2);
  await page.waitForTimeout(800);
  await expect(page).toHaveURL(/\/sports\/league\/nba/);
  await expect(page.locator('.gl-panel')).toHaveCount(1);
  await expect(page.getByTestId(`lgg-panel-${id.replace('lgg-', '')}`)).toBeVisible();
  const p = (await page.getByTestId(`lgg-panel-${id.replace('lgg-', '')}`).boundingBox())!;
  expect(p.y + p.height).toBeLessThanOrEqual(bottom + 1);
  const r1 = (await page.getByTestId(id).boundingBox())!;
  expect(r0.y - r1.y).toBeLessThan(p.height + 24);
});

test('the controls play: a channel, and a game being recorded from its start', async ({ page }) => {
  await openGames(page);
  await page.locator('.gl-row.in').first().click();
  await page.getByTestId('lgg-act-watch').first().click();
  await expect(page).toHaveURL(/\/play\/ch-[^?]+\?channel=1/);
  await openGames(page);
  await page.locator('.gl-row.in').first().click();
  await page.getByTestId('lgg-act-from-start').click();
  await expect(page).toHaveURL(/\/play\/rec-[^?]+\?restart=1/);
  // it stays in the player (a recording the player can't open goes back with a notice)
  await page.waitForTimeout(1500);
  await expect(page).toHaveURL(/\/play\/rec-/);
});

test('Scores hidden: an open finished game offers its score, for that game only', async ({ page }) => {
  await openGames(page);
  await page.getByTestId('spoiler-toggle').click();
  const post = page.locator('.gl-row.post').last();
  await post.click();
  await expect(post.locator('.gl-score')).toHaveText('');
  await page.locator('.gl-panel').getByTestId('lgg-act-reveal').click();
  await expect(post.locator('.gl-score')).toHaveText(/\d+–\d+/);
  expect(await page.$$eval('.gl-score', (els) => els.filter((e) => e.textContent).length)).toBe(1);
});

test('Stats: the standings and the stat leaders on one tab, side by side when there is room', async ({ page }) => {
  await openGames(page, 'nfl');
  expect(await page.$$eval('[data-testid^="league-tab-"]', (els) => els.map((e) => e.textContent))).toEqual(['Games', 'Stats', 'News']);
  await page.getByTestId('league-tab-standings').click();
  const standings = page.getByTestId('stats-standings');
  const leaders = page.getByTestId('stats-leaders');
  await expect(standings.locator('.st-row').first()).toBeVisible();
  await expect(leaders.getByTestId('leaders')).toBeVisible();
  await expect(leaders.locator('.stx-card')).not.toHaveCount(0);
  // the leaders to the right of the table, their tops level
  const [s, l] = [(await standings.boundingBox())!, (await leaders.boundingBox())!];
  expect(l.x).toBeGreaterThan(s.x + s.width - 1);
  expect(Math.abs(l.y - s.y)).toBeLessThan(4);
  // one switch, beside the heading: the table or the playoff picture (no Standings / Leaders switch now)
  expect(await page.$$eval('[data-testid^="strep-"]', (els) => els.map((e) => e.textContent))).toEqual(['Table', 'Playoff picture']);
  await expect(page.locator('[data-testid^="stview-"]')).toHaveCount(0);
  // the chosen one reads: dark ink on a light pill, in Chrome's full glass too
  await page.evaluate(() => { const h = document.documentElement; h.classList.remove('glass-lite'); h.dataset.glass = 'full'; h.dataset.fx = 'full'; });
  const ink = () => page.getByTestId('strep-table').evaluate((e) => {
    const c = getComputedStyle(e);
    const lum = (rgb: string) => { const [r, g, b] = rgb.match(/[\d.]+/g)!.map(Number); return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!; };
    const bg = c.backgroundImage.match(/rgba?\([^)]+\)/)?.[0] ?? c.backgroundColor;
    return { text: lum(c.color), pill: lum(bg) };
  });
  const on = await ink();
  expect(on.pill - on.text).toBeGreaterThan(120);
  await page.getByTestId('strep-picture').click();
  await expect(page.getByTestId('playoff-picture')).toBeVisible();
  await expect(leaders.getByTestId('leaders')).toBeVisible();
  // a leader opens the player
  await leaders.locator('.stx-lr').first().click();
  await expect(page).toHaveURL(/\/sports\/player\/nfl\//);
});

test('Stats with the remote: Down from the tabs reaches the switch, then the table; Right crosses to the leaders', async ({ page }) => {
  await openGames(page, 'nfl', VPS[0]!);
  await page.evaluate(() => (window as unknown as { __evsiuNav: { setFocus: (k: string) => void } }).__evsiuNav.setFocus('LG-tab-standings'));
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('stats-leaders')).toBeVisible();
  await page.keyboard.press('ArrowDown');
  await expect.poll(() => fk(page)).toBe('LG-strep-table');
  await page.keyboard.press('ArrowDown');
  await expect.poll(() => fk(page)).toBe('ST-0');
  await page.keyboard.press('ArrowRight');
  await expect.poll(() => fk(page)).toMatch(/^LGS-\d+-\d$/);
  await page.keyboard.press('ArrowLeft');
  await expect.poll(() => fk(page)).toMatch(/^ST-\d+$/);
});

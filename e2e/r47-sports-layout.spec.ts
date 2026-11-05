// Round 47: sports layout gate. No sports page overflows horizontally at 1920 / 1280 / 820 / 390 / 360 wide, the 1080p TV header items sit
// at >= 96px (and the top bar clears the 54px band), nothing overlaps, touch targets are 44px, and a wide card in a one-column grid can
// not widen the page (the ATP league page once measured 3128px). The full audit with pictures is scripts/sports-audit/sports-layout.spec.ts.
import { expect, test } from '@playwright/test';
import { go, measure, openPage, pageDefs, setVp, signIn, VPS } from './support/sportsLayout';

const GATED = new Set(['overflow-x', 'safe-zone-x', 'safe-zone-y', 'overlap', 'tap-target', 'gutter', 'text-floor', 'clipped-text', 'img', 'spill', 'brand', 'heavy-type', 'collision']);
const GATE_PAGES = ['hub', 'olympics', 'nba-scores', 'nba-standings', 'nba-leaders', 'atp-scores', 'atp-standings', 'pga-scores', 'pga-standings', 'ufc-scores', 'ufc-standings', 'f1-scores', 'f1-standings', 'ncaa-bracket', 'game-nba', 'game-mlb', 'team-nba', 'player-nba', 'event-pga', 'event-ufc',
  // the views the first audit never opened: the hub's Leagues + Watch views, upcoming games (countdown line), a soccer game (charts), the F1 analytics chart
  'hub-home', 'hub-watch', 'hub-leagues', 'game-nba-pre', 'game-nfl', 'game-epl', 'game-epl-pre', 'f1-analytics',
  // batch 4: basketball / football game modules (final and in progress), team depth / injuries / rank strips, player career / log / splits, the playoff picture
  'game-nba-live', 'game-nfl-live', 'team-nfl', 'team-nfl-depth', 'team-nfl-injuries', 'team-nba-stats', 'player-nfl', 'player-nfl-career', 'player-nba-log', 'player-nba-splits', 'nfl-playoff', 'nba-playoff',
  // batch 13: per-sport game pages in progress, rugby, cricket, team and player pages of every team sport, event cutouts, odds line movement (last: the switches stay on)
  'game-mlb-live', 'game-nhl-live', 'game-epl-live', 'rugby-scores', 'rugby-standings', 'game-rugby', 'cricket', 'team-mlb', 'player-mlb', 'team-nhl', 'player-nhl', 'team-eng.1', 'player-eng.1', 'team-usa.1', 'player-usa.1', 'team-180659', 'player-180659', 'team-mlb-roster', 'player-mlb-log', 'event-atp', 'event-f1',
  'game-epl-odds', 'game-nba-pre-odds', 'game-nfl-odds'];

// the default mock keeps a game in progress by the clock; the quiet day (?mockQuiet=1) is the real-shaped off day: nothing live anywhere, no scripted guide event,
// upcoming games with broadcasts, networks the guide carries ("Watch · ESPN"), teams without a logo. Both are gated on every viewport.
const QUIET_PAGES = [...GATE_PAGES, 'nba-news', 'hub-leagues'];
for (const quiet of [false, true]) {
  for (const vp of VPS) { // all six: the 14px floor holds on a tablet and a 1920 desktop too (TV floors only where html.layout-tv)
    test(`no overflow, safe zone, overlap, text below the floor, clipped text or small tap target: ${vp.name}${quiet ? ' (quiet day)' : ''}`, async ({ browser }) => {
      test.setTimeout(400_000);
      const ctx = await browser.newContext({ viewport: { width: vp.w, height: vp.h }, hasTouch: vp.touch, isMobile: vp.touch, deviceScaleFactor: 1, serviceWorkers: 'block', baseURL: `http://127.0.0.1:${process.env.E2E_PORT ?? 4318}` });
      const page = await ctx.newPage();
      await signIn(page, vp, quiet);
      await go(page, '/sports', vp); // classes first: switching the layout class after the page is up is itself a layout shift
      await setVp(page, vp);
      const bad: string[] = [];
      for (const d of pageDefs().filter((x) => (quiet ? QUIET_PAGES : GATE_PAGES).includes(x.name))) {
        await openPage(page, d, vp);
        const m = await measure(page, vp, d.name);
        for (const x of m.defects) if (GATED.has(x.kind)) bad.push(`${d.name} ${x.kind}: ${x.detail.slice(0, 300)}`);
      }
      await ctx.close();
      expect(bad, bad.join('\n')).toEqual([]);
    });
  }
}

test('1080p TV: the league header, back button and first tab sit at the 96px gutter; the top bar clears 54px', async ({ page }) => {
  await signIn(page, VPS[0]);
  for (const id of ['nba', 'atp', 'pga', 'ufc', 'f1']) {
    await go(page, `/sports/league/${id}`, VPS[0]);
    const x = await page.evaluate(() => {
      const left = (s: string) => document.querySelector(s)?.getBoundingClientRect().left ?? -1;
      const top = (s: string) => document.querySelector(s)?.getBoundingClientRect().top ?? -1;
      return { back: left('[data-testid="league-back"]'), h1: left('.lm-title h1'), tab: left('[data-testid="league-tab-scores"]'), navTop: top('.tabbar-wrap .tabbar'), brandTop: top('.tabbar-wrap .brand-word'), sw: document.documentElement.scrollWidth };
    });
    expect(x.back, `${id} back`).toBeGreaterThanOrEqual(95);
    expect(x.h1, `${id} title`).toBeGreaterThanOrEqual(95);
    expect(x.tab, `${id} tab`).toBeGreaterThanOrEqual(95);
    expect(x.navTop, `${id} nav`).toBeGreaterThanOrEqual(53);
    expect(x.brandTop, `${id} brand`).toBeGreaterThanOrEqual(53);
    expect(x.sw, `${id} scrollWidth`).toBeLessThanOrEqual(1920);
  }
});

test('a wide results card in a one-column grid does not widen the page', async ({ page }) => {
  await signIn(page, VPS[0]);
  await go(page, '/sports/league/atp', VPS[0]);
  const sw = await page.evaluate(async () => {
    const g = document.querySelector('.lg-games') as HTMLElement | null;
    if (!g) return -1;
    g.style.gridTemplateColumns = '1fr'; // what a narrow container does
    const card = g.querySelector('.sg-card') as HTMLElement;
    card.classList.add('wide');
    const t = document.createElement('div');
    t.className = 'sg-title';
    t.style.whiteSpace = 'nowrap';
    t.textContent = 'x'.repeat(400); // a title that cannot wrap
    card.appendChild(t);
    await new Promise((r) => setTimeout(r, 100));
    return document.documentElement.scrollWidth;
  });
  expect(sw).toBeGreaterThan(0);
  expect(sw).toBeLessThanOrEqual(1920);
});

for (const vp of [VPS[4]!, VPS[5]!]) {
  test(`the league header buttons show a word, not only an icon, and fit: ${vp.name}`, async ({ browser }) => {
    const ctx = await browser.newContext({ viewport: { width: vp.w, height: vp.h }, hasTouch: true, isMobile: true, serviceWorkers: 'block', baseURL: `http://127.0.0.1:${process.env.E2E_PORT ?? 4318}` });
    const page = await ctx.newPage();
    await signIn(page, vp);
    await go(page, '/sports/league/nba', vp);
    await setVp(page, vp);
    const tools = await page.evaluate(() => {
      const de = document.documentElement;
      const out = [...document.querySelectorAll('.lm-tools button, .lm-tools [role="button"]')].map((b) => {
        const r = b.getBoundingClientRect();
        // the VISIBLE words: text nodes of the button that are painted (display none / aria-hidden-only labels do not count)
        const words = [...b.querySelectorAll('*')].concat([b as Element]).filter((e) => getComputedStyle(e).display !== 'none').map((e) => [...e.childNodes].filter((n) => n.nodeType === 3).map((n) => (n.textContent ?? '').trim()).join('')).join('').trim();
        return { testid: b.getAttribute('data-testid'), words, w: Math.round(r.width), h: Math.round(r.height), right: Math.round(r.right) };
      });
      return { out, scrollW: de.scrollWidth, clientW: de.clientWidth };
    });
    expect(tools.out.length).toBeGreaterThan(1);
    for (const b of tools.out) { expect(b.words.length, JSON.stringify(b)).toBeGreaterThan(2); expect(b.w).toBeGreaterThanOrEqual(44); expect(b.h).toBeGreaterThanOrEqual(44); expect(b.right, JSON.stringify(b)).toBeLessThanOrEqual(vp.w); }
    expect(tools.out.some((b) => b.testid === 'spoiler-toggle' && /scores/i.test(b.words))).toBe(true);
    expect(tools.scrollW).toBeLessThanOrEqual(tools.clientW + 1);
    await ctx.close();
  });
}

test('an empty timeline note (a league with nothing on) sits at the page gutter: 96px on the TV, 16px on a phone', async ({ browser }) => {
  for (const [vp, want] of [[VPS[0]!, 96], [VPS[4]!, 16], [VPS[5]!, 16]] as const) {
    const ctx = await browser.newContext({ viewport: { width: vp.w, height: vp.h }, hasTouch: vp.touch, isMobile: vp.touch, serviceWorkers: 'block', baseURL: `http://127.0.0.1:${process.env.E2E_PORT ?? 4318}` });
    const page = await ctx.newPage();
    await signIn(page, vp, true);
    let seen = 0; // the quiet day must really have empty notes to check, or the test checks nothing
    for (const id of ['f1', 'nba', 'atp', 'ufc', 'pga', 'eng.1']) {
      await go(page, `/sports/league/${id}`, vp);
      await setVp(page, vp);
      await page.waitForTimeout(400);
      // EVERY empty note on the page (the league's bled Watch rail, any second one further down), not only the first
      const lefts = await page.evaluate(() => [...document.querySelectorAll('.tl-empty')].map((p) => {
        const rg = document.createRange(); rg.selectNodeContents(p);
        const r = rg.getBoundingClientRect();
        return { left: Math.round(r.left), right: Math.round(r.right), vw: document.documentElement.clientWidth };
      }));
      seen += lefts.length;
      for (const [i, l] of lefts.entries()) {
        expect(l.left, `${vp.name} ${id} note ${i}`).toBeGreaterThanOrEqual(want - 1);
        expect(l.vw - l.right, `${vp.name} ${id} note ${i} right gap`).toBeGreaterThanOrEqual(want - 1);
      }
    }
    expect(seen, `${vp.name}: empty timeline notes found`).toBeGreaterThan(0);
    await ctx.close();
  }
});

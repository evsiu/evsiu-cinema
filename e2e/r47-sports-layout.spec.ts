// Round 47: sports layout gate. No sports page overflows horizontally at 1920 / 1280 / 820 / 390 / 360 wide, the 1080p TV header items sit
// at >= 96px (and the top bar clears the 54px band), nothing overlaps, touch targets are 44px, and a wide card in a one-column grid can
// not widen the page (the ATP league page once measured 3128px). The full audit with pictures is scripts/sports-audit/sports-layout.spec.ts.
import { expect, test } from '@playwright/test';
import { go, measure, openPage, pageDefs, setVp, signIn, VPS } from './support/sportsLayout';

const GATED = new Set(['overflow-x', 'safe-zone-x', 'safe-zone-y', 'overlap', 'tap-target', 'gutter', 'text-floor', 'clipped-text']);
const GATE_PAGES = ['hub', 'olympics', 'nba-scores', 'nba-standings', 'nba-leaders', 'atp-scores', 'atp-standings', 'pga-scores', 'pga-standings', 'ufc-scores', 'ufc-standings', 'f1-scores', 'f1-standings', 'ncaa-bracket', 'game-nba', 'game-mlb', 'team-nba', 'player-nba', 'event-pga', 'event-ufc'];

for (const vp of VPS.filter((v) => v.name !== 'desk1080' && v.name !== 'tablet')) {
  test(`no overflow, safe zone, overlap, text below the floor, clipped text or small tap target: ${vp.name}`, async ({ browser }) => {
    test.setTimeout(400_000);
    const ctx = await browser.newContext({ viewport: { width: vp.w, height: vp.h }, hasTouch: vp.touch, isMobile: vp.touch, deviceScaleFactor: 1, serviceWorkers: 'block', baseURL: `http://127.0.0.1:${process.env.E2E_PORT ?? 4318}` });
    const page = await ctx.newPage();
    await signIn(page);
    await go(page, '/sports', vp); // classes first: switching the layout class after the page is up is itself a layout shift
    await setVp(page, vp);
    const bad: string[] = [];
    for (const d of pageDefs().filter((x) => GATE_PAGES.includes(x.name))) {
      await openPage(page, d, vp);
      const m = await measure(page, vp, d.name);
      for (const x of m.defects) if (GATED.has(x.kind)) bad.push(`${d.name} ${x.kind}: ${x.detail.slice(0, 300)}`);
    }
    await ctx.close();
    expect(bad, bad.join('\n')).toEqual([]);
  });
}

test('1080p TV: the league header, back button and first tab sit at the 96px gutter; the top bar clears 54px', async ({ page }) => {
  await signIn(page);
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
  await signIn(page);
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

test('the league header buttons are labelled: no unnamed circular button', async ({ browser }) => {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, serviceWorkers: 'block', baseURL: `http://127.0.0.1:${process.env.E2E_PORT ?? 4318}` });
  const page = await ctx.newPage();
  await signIn(page);
  await go(page, '/sports/league/nba', VPS[3]);
  const names = await page.evaluate(() => [...document.querySelectorAll('.lm-tools button, .lm-tools [role="button"]')].map((b) => ({ n: b.getAttribute('aria-label') || (b.textContent ?? '').trim(), svg: !!b.querySelector('svg'), w: Math.round(b.getBoundingClientRect().width), h: Math.round(b.getBoundingClientRect().height) })));
  expect(names.length).toBeGreaterThan(1);
  for (const b of names) { expect(b.n.length, JSON.stringify(b)).toBeGreaterThan(2); expect(b.w).toBeGreaterThanOrEqual(44); expect(b.h).toBeGreaterThanOrEqual(44); }
  await setVp(page, VPS[3]);
  await ctx.close();
});

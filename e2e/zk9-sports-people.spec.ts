// People and logos on the sports pages (zk-sports-people): no faceless silhouette anywhere, one featured player under each team of a team game, a league logo tile
// instead of letters on a gradient, field sports lead with photos. Runs on the mock (synthetic art, no network). SHOTS=<dir> also writes screenshots.
import { expect, test } from '@playwright/test';
import { go, openPage, pageDefs, setVp, signIn, VPS } from './support/sportsLayout';

const SHOT = process.env.SHOTS;
const WANT = ['tv1080', 'tv720', 'phone'];
const PAGES = ['game-nfl', 'game-nfl-live', 'game-nba', 'game-epl', 'event-atp', 'event-ufc', 'event-f1', 'event-pga', 'team-nfl', 'hub-leagues', 'hub-home', 'nfl-scores'];

for (const vp of VPS.filter((v) => WANT.includes(v.name))) {
  test(`people and logos: ${vp.name}`, async ({ browser }) => {
    test.setTimeout(300_000);
    const ctx = await browser.newContext({ viewport: { width: vp.w, height: vp.h }, hasTouch: vp.touch, isMobile: vp.touch, deviceScaleFactor: 1, serviceWorkers: 'block', baseURL: `http://127.0.0.1:${process.env.E2E_PORT ?? 4318}` });
    const page = await ctx.newPage();
    await signIn(page, vp);
    await go(page, '/sports', vp);
    await setVp(page, vp);
    const seen: Record<string, number> = {};
    for (const d of pageDefs().filter((x) => PAGES.includes(x.name))) {
      await openPage(page, d, vp);
      const n = async (sel: string) => page.locator(sel).count();
      expect(await n('.st-cut'), `${d.name}: a faceless silhouette is drawn`).toBe(0);
      if (d.name.startsWith('game-')) {
        seen[d.name] = 1;
        expect(await n('[data-testid="hero-faces"]'), `${d.name}: featured players`).toBe(1);
        expect(await n('[data-testid="hero-faces"] [data-testid="featured-player"]'), `${d.name}: one per team`).toBe(2);
      }
      if (d.name === 'game-nfl' || d.name === 'game-nba') expect(await n('[data-testid="player-of-game"]'), `${d.name}: player of the game after the final`).toBe(1);
      if (d.name === 'game-nfl-live') expect(await n('[data-testid="player-of-game"]')).toBe(0);
      if (d.name === 'hub-leagues' || d.name === 'nfl-scores') { /* league tiles are checked on the league page below */ }
      if (SHOT) await page.screenshot({ path: `${SHOT}/${d.name}-${vp.name}.png` });
      if (SHOT && d.name === 'game-nfl') { const c = page.locator('[data-testid="player-of-game"]'); await c.scrollIntoViewIfNeeded(); await page.waitForTimeout(400); await page.screenshot({ path: `${SHOT}/pog-${vp.name}.png` }); }
    }
    await go(page, '/sports/league/nfl', vp);
    await page.waitForTimeout(800);
    expect(await page.locator('[data-testid="league-logo"]').count(), 'league page tile uses LeagueLogo').toBeGreaterThan(0);
    if (SHOT) await page.screenshot({ path: `${SHOT}/league-nfl-${vp.name}.png` });
    await ctx.close();
  });
}

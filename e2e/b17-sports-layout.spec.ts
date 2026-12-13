// Batch 17 layout gate for the three pages that gained live data (cricket, Olympics, UFC event) at all six viewports: the same measurement and the same
// gated defect kinds as e2e/r47-sports-layout.spec.ts, but only these pages, so it runs in about a minute per viewport instead of the full sports sweep.
import { expect, test } from '@playwright/test';
import { go, measure, openPage, pageDefs, pinSportsClock, setVp, signIn, VPS } from './support/sportsLayout';

const GATED = new Set(['overflow-x', 'safe-zone-x', 'safe-zone-y', 'overlap', 'tap-target', 'gutter', 'text-floor', 'clipped-text', 'img', 'spill', 'brand', 'heavy-type', 'collision']);
const PAGES = ['olympics', 'cricket', 'event-ufc'];

for (const vp of VPS) {
  test(`cricket, olympics and UFC event pages: layout clean at ${vp.name}`, async ({ browser }) => {
    test.setTimeout(600_000);
    const ctx = await browser.newContext({ viewport: { width: vp.w, height: vp.h }, hasTouch: vp.touch, isMobile: vp.touch, deviceScaleFactor: 1, serviceWorkers: 'block', baseURL: `http://127.0.0.1:${process.env.E2E_PORT ?? 4318}` });
    await pinSportsClock(ctx); // same moment every run: the gate never depends on the hour it runs
    const page = await ctx.newPage();
    await signIn(page, vp);
    await go(page, '/sports', vp);
    await setVp(page, vp);
    const bad: string[] = [];
    for (const d of pageDefs().filter((x) => PAGES.includes(x.name))) {
      const t0 = Date.now();
      await openPage(page, d, vp);
      const t1 = Date.now();
      const m = await measure(page, vp, d.name);
      console.log(`${vp.name} ${d.name}: open ${t1 - t0} ms, measure ${Date.now() - t1} ms`);
      for (const x of m.defects) if (GATED.has(x.kind)) bad.push(`${d.name} ${x.kind}: ${x.detail.slice(0, 300)}`);
    }
    await ctx.close();
    expect(bad, bad.join('\n')).toEqual([]);
  });
}

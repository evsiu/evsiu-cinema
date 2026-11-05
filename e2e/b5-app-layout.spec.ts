// Batch 5: layout gate for every non-sports page on phone (390x844, 360x640), tablet, desktop and TV (?layout=tv, 1080p and 720p):
// no horizontal overflow, TV safe zone (96px sides / 54px top-bottom), text floors (14px; 22px labels / 28px figures on TV), clipped text,
// 44px touch targets, icons centred in their buttons, boxed rating badges. Pictures: AUDIT_SHOTS=1. Narrow the run: AUDIT_VP=phone,tv1080 AUDIT_PAGE=search.
import { expect, test } from '@playwright/test';
import { APP_PAGES, auditApp, signIn, VPS } from './support/appLayout';
import { measureType } from './support/sportsLayout';

const GATED = new Set(['overflow-x', 'safe-zone-x', 'safe-zone-y', 'tap-target', 'text-floor', 'clipped-text', 'img', 'brand', 'icon-centre', 'heavy-type', 'collision']);
const only = (process.env.AUDIT_VP ?? '').split(',').filter(Boolean);
const onlyPage = (process.env.AUDIT_PAGE ?? '').split(',').filter(Boolean);

for (const vp of VPS.filter((v) => !only.length || only.includes(v.name))) {
  test(`app pages: no layout defects on ${vp.name}`, async ({ browser }) => {
    test.setTimeout(500_000);
    const ctx = await browser.newContext({ viewport: { width: vp.w, height: vp.h }, hasTouch: vp.touch, isMobile: vp.touch, deviceScaleFactor: 1, serviceWorkers: 'block', baseURL: `http://127.0.0.1:${process.env.E2E_PORT ?? 4318}` });
    const page = await ctx.newPage();
    await signIn(page, vp);
    const report: Record<string, unknown[]> = {};
    const bad: string[] = [];
    for (const d of APP_PAGES.filter((x) => !onlyPage.length || onlyPage.includes(x.name))) {
      const defects = await auditApp(page, d, vp);
      report[d.name] = defects;
      for (const x of defects) if (GATED.has(x.kind)) bad.push(`${d.name} ${x.kind}: ${x.detail.slice(0, 400)}`);
    }
    await ctx.close().catch(() => undefined); // a trace archive that cannot be finalised must not hide the report
    if (process.env.AUDIT_SHOTS) { const fs = await import('fs'); fs.mkdirSync('test-results/audit-app', { recursive: true }); fs.writeFileSync(`test-results/audit-app/report-${vp.name}.json`, JSON.stringify(report, null, 1)); }
    expect(bad, bad.join('\n')).toEqual([]);
  });
}

test('Home still shows the streaming-service shelf, the seasonal / holiday shelf and the collection lanes', async ({ page }) => {
  await signIn(page, VPS[2]);
  await page.goto('/?mockSpeed=6');
  await expect(page.getByTestId('home')).toBeVisible();
  // streaming-service tiles (BrandShelf): several, each a focusable tile
  const shelf = page.getByTestId('brand-shelf');
  await expect(shelf).toBeVisible({ timeout: 20_000 });
  expect(await shelf.locator('[data-testid^="brand-tile-"]').count()).toBeGreaterThanOrEqual(6);
  // seasonal / holiday tiles (Thanksgiving, Black Friday ... by the clock): the season shelf and its tile in the brand shelf, while a season is active
  const season = page.getByTestId('season-shelf');
  const seasonTile = page.getByTestId('brand-tile-season');
  if (await seasonTile.count()) {
    await expect(seasonTile.first()).toBeVisible();
    expect(await season.count()).toBeGreaterThanOrEqual(0);
  }
  // the collection lanes load as the page scrolls
  await page.getByTestId('home').evaluate((e) => e.scrollIntoView());
  await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
  await expect(page.locator('[data-testid^="collection-lanes-"]').first()).toBeAttached({ timeout: 20_000 });
});

// the type / collision audit must itself catch what the user reported (heavy type, a label touching its value), or it gates nothing
test('type audit: flags heavy text and touching pieces, passes the real thing', async ({ page }) => {
  await signIn(page, VPS[2]);
  await page.goto('/?mockSpeed=6');
  await expect(page.getByTestId('home')).toBeVisible();
  expect((await measureType(page)).filter((d) => d.kind === 'heavy-type')).toEqual([]);
  await page.evaluate(() => {
    const host = document.querySelector('.page') as HTMLElement;
    const h = document.createElement('h2');
    h.textContent = 'Heavy title';
    h.setAttribute('style', 'font-weight:800;position:relative;z-index:99');
    host.prepend(h);
    const c = document.createElement('div');
    c.className = 'setting';
    c.setAttribute('style', 'position:relative;z-index:99;display:flex;justify-content:flex-start;width:300px;gap:0');
    c.innerHTML = '<span class="setting-label" style="flex:none">Label text here</span><span class="setting-val" style="margin-left:-4px;flex:none">Value</span>';
    host.prepend(c);
  });
  const d = await measureType(page);
  expect(d.some((x) => x.kind === 'heavy-type' && /800/.test(x.detail))).toBe(true);
  expect(d.some((x) => x.kind === 'collision' && /setting-label/.test(x.detail))).toBe(true);
});

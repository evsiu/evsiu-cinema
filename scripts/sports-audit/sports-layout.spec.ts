// Full sports layout audit: every sports page x five viewports (TV 1080p, TV 720p, tablet, phone, small phone). Writes a picture per page
// to test-results/audit/<viewport>-<page>.png and a defect list to test-results/audit/report.json; prints a summary per page.
// Copy to e2e/_sports-layout.spec.ts and run:  AUDIT_VP=tv1080,phone AUDIT_PAGE=atp npx playwright test -c playwright.local.config.ts e2e/_sports-layout.spec.ts --project=mock
// (filters are optional substrings). Not part of the suite; the gate is e2e/r47-sports-layout.spec.ts.
import { test } from '@playwright/test';
import { mkdirSync, writeFileSync } from 'node:fs';
import { go, measure, openPage, pageDefs, setVp, signIn, VPS, type Measure } from './support/sportsLayout';

const vpFilter = (process.env.AUDIT_VP ?? '').split(',').filter(Boolean);
// AUDIT_MOCK=default|quiet narrows the mock day (both by default): quiet = the real-shaped off day, see support/sportsLayout.ts
const days = (process.env.AUDIT_MOCK ?? 'default,quiet').split(',').filter(Boolean);
const pgFilter = (process.env.AUDIT_PAGE ?? '').split(',').filter(Boolean);
for (const day of days) for (const vp of VPS.filter((v) => !vpFilter.length || vpFilter.includes(v.name))) {
  const quiet = day === 'quiet';
  const tag = `${vp.name}${quiet ? '-quiet' : ''}`;
  test(`audit ${tag}`, async ({ browser }) => {
    const ctx = await browser.newContext({ viewport: { width: vp.w, height: vp.h }, hasTouch: vp.touch, isMobile: vp.touch, deviceScaleFactor: 1, serviceWorkers: 'block', baseURL: `http://127.0.0.1:${process.env.E2E_PORT ?? 4318}` });
    const page = await ctx.newPage();
    test.setTimeout(900_000);
    mkdirSync('test-results/audit', { recursive: true });
    await page.setViewportSize({ width: vp.w, height: vp.h });
    await signIn(page, vp, quiet);
    await go(page, '/sports', vp); // classes first: switching the layout class after the page is up is itself a layout shift
    await setVp(page, vp);
    const rows: Measure[] = [];
    for (const d of pageDefs().filter((x) => !pgFilter.length || pgFilter.some((f) => x.name.includes(f)))) {
      await openPage(page, d, vp);
      await page.screenshot({ path: `test-results/audit/${tag}-${d.name}.png` });
      const m = await measure(page, vp, d.name);
      rows.push(m);
      console.log(`${tag} ${d.name}: ${m.defects.length} defects  left=${m.minLeft} radii=${m.radii.join('/')}\n` + m.defects.map((x) => `    - ${x.kind} [${x.where}] ${x.detail}`).join('\n'));
    }
    writeFileSync(`test-results/audit/report-${tag}.json`, JSON.stringify(rows, null, 1));
    await ctx.close();
    console.log(`== ${tag}: ${rows.reduce((n, r) => n + r.defects.length, 0)} defects on ${rows.length} pages`);
  });
}

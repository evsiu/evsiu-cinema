// Sports layout audit: every sports page at TV (1920x1080, layout-tv) and phone (390x844). For each it writes a screenshot to
// test-results/audit/ and reports (a) horizontal overflow, (b) the smallest visible text, (c) anything outside the TV safe zone.
// Copy to e2e/_sports-pages.spec.ts and run with `--project=mock` (see README); not part of the suite.
import { expect, test, type Page } from '@playwright/test';
async function signIn(page: Page) {
  await page.goto('/profiles?mockSpeed=6');
  await page.evaluate(() => localStorage.clear());
  await page.goto('/profiles?mockSpeed=6');
  await page.getByTestId('profile-edison').click();
  await expect(page.getByTestId('home')).toBeVisible();
}
async function go(page: Page, url: string) { await page.evaluate((u) => { history.pushState({}, '', u); window.dispatchEvent(new PopStateEvent('popstate')); }, url); await page.waitForTimeout(1100); }
const PAGES: [string, string, string?][] = [
  ['hub', '/sports'], ['olympics', '/sports/olympics'], ['f1-analytics', '/sports/f1'],
  ['nba', '/sports/league/nba'], ['nba-standings', '/sports/league/nba', 'standings'], ['nba-leaders', '/sports/league/nba', 'leaders'], ['nba-news', '/sports/league/nba', 'news'],
  ['hoops-bracket', '/sports/league/mens-college-basketball', 'standings'],
  ['olympics-x', '/sports/olympics'], ['pga-event', '/sports/league/pga', 'scores'], ['ufc-event', '/sports/league/ufc', 'scores'], ['atp-event', '/sports/league/atp', 'scores'],
  ['f1', '/sports/league/f1'], ['f1-standings', '/sports/league/f1', 'standings'],
  ['pga', '/sports/league/pga'], ['atp', '/sports/league/atp'], ['ufc', '/sports/league/ufc'],
];
for (const mode of ['tv', 'phone'] as const) {
  test(`pages ${mode}`, async ({ page }) => {
    test.setTimeout(240_000);
    await page.setViewportSize(mode === 'tv' ? { width: 1920, height: 1080 } : { width: 390, height: 844 });
    await signIn(page);
    if (mode === 'tv') await page.evaluate(() => { const h = document.documentElement; h.classList.add('layout-tv', 'kbd', 'glass-lite'); h.classList.remove('layout-web'); });
    const report: string[] = [];
    for (const [name, url, tab] of PAGES) {
      await go(page, url);
      if (tab) { await page.getByTestId(`league-tab-${tab}`).click({ timeout: 2500 }).catch(() => report.push(`${name}: no ${tab} tab`)); await page.waitForTimeout(600); }
      if (name === 'hoops-bracket') { await page.getByTestId('stview-bracket').click({ timeout: 2500 }).catch(() => report.push('no bracket toggle')); await page.waitForTimeout(900); }
      if (name.endsWith('-event')) { await page.locator('.sg-card').first().click({ timeout: 2500 }).catch(() => report.push(`${name}: no card`)); await page.waitForTimeout(900); }
      await page.screenshot({ path: `test-results/audit/${mode}-${name}.png` });
      const m = await page.evaluate((tv) => {
        const de = document.documentElement;
        const vw = de.clientWidth;
        let small = 1e9, smallEl = ''; const out: string[] = []; const low = new Map<string, number>();
        const w = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
        for (let n = w.nextNode(); n; n = w.nextNode()) {
          const t = (n.textContent ?? '').trim(); const el = n.parentElement;
          if (!t || !el || el.closest('script,style,svg,[aria-hidden="true"]')) continue;
          const r = el.getBoundingClientRect(); if (r.width < 2 || r.height < 2) continue;
          const cs = getComputedStyle(el); if (cs.visibility === 'hidden' || cs.display === 'none' || +cs.opacity === 0) continue;
          if (r.bottom < 0 || r.top > innerHeight * 6) continue;
          const fs = parseFloat(cs.fontSize);
          if (fs < small) { small = fs; smallEl = `${el.className || el.tagName}:${t.slice(0, 20)}`; }
          if (tv && fs < 22) low.set(String(el.className || el.tagName).split(' ').slice(0, 2).join('.'), Math.round(fs * 10) / 10);
          if (tv && (r.left < 90 || r.right > vw - 90) && r.width < vw * 0.9) out.push(`${el.className || el.tagName}@${Math.round(r.left)}-${Math.round(r.right)}`);
        }
        return { scrollW: de.scrollWidth, vw, small, smallEl, out: [...new Set(out)].slice(0, 6), low: [...low.entries()].map(([k, v]) => `${k}=${v}`).slice(0, 40) };
      }, mode === 'tv');
      report.push(`${name}: overflowX=${m.scrollW > m.vw ? 'YES ' + m.scrollW : 'no'} minFont=${m.small}px (${m.smallEl}) ${m.out.length ? 'outsideSafe=' + m.out.join(' | ') : ''}${m.low.length ? '\n     below22: ' + m.low.join(' ') : ''}`);
    }
    console.log(`\n== ${mode}\n` + report.join('\n'));
  });
}

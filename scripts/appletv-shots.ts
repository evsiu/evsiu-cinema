// Apple TV pass screenshots (look-shots + a 'more' settings section)
// Look-gap screenshots: node-run (tsx) script. usage: E2E_PORT=5583 tsx scripts/look-shots.ts <outDir> <tag> [pageNames,...] [vps,...]
import { chromium } from '@playwright/test';
import { go, openPage, pageDefs, signIn, VPS, type PageDef } from '../e2e/support/sportsLayout';
import { APP_PAGES, openApp } from '../e2e/support/appLayout';
const out = process.argv[2]!, tag = process.argv[3] ?? 'before';
const only = (process.argv[4] ?? '').split(',').filter(Boolean);
const vpsel = (process.argv[5] ?? 'tv1080,tv720,phone').split(',');
const port = process.env.E2E_PORT ?? '5583';
const extra: PageDef[] = [
  { name: 'home', url: '/' }, { name: 'movies', url: '/movies' }, { name: 'shows', url: '/shows' }, { name: 'live', url: '/live' }, { name: 'search', url: '/search' },
  { name: 'mylist', url: '/mylist' }, { name: 'settings', url: '/settings' }, { name: 'title', url: '/', click: '[data-testid^="tile-"]' }, { name: 'downloads', url: '/downloads' },
  { name: 'browse', url: '/browse' }, { name: 'more', url: '/settings' }, { name: 'profiles', url: '/profiles' },
];
const defs = [...pageDefs(), ...extra, ...APP_PAGES.map((a) => ({ name: a.name, url: a.url }) as PageDef)];
const browser = await chromium.launch({ args: ['--autoplay-policy=no-user-gesture-required'] });
for (const vp of VPS.filter((v) => vpsel.includes(v.name))) {
  const ctx = await browser.newContext({ viewport: { width: vp.w, height: vp.h }, hasTouch: vp.touch, isMobile: vp.touch, deviceScaleFactor: 1, serviceWorkers: 'block', baseURL: `http://127.0.0.1:${port}` });
  const page = await ctx.newPage();
  await signIn(page, vp, false);
  await go(page, '/sports', vp);
  for (const d of defs.filter((x) => only.includes(x.name))) {
    const ap = APP_PAGES.find((a) => a.name === d.name);
    if (d.name === 'more') { await go(page, '/settings', vp); await page.waitForTimeout(1500); await page.evaluate("(function(){var e=document.getElementById('group-more');if(e)e.scrollIntoView();})()"); await page.waitForTimeout(700); }
    else if (ap) await openApp(page, ap, vp);
    else if (d.name === 'profiles') { await page.goto('/profiles?mockSpeed=6'); await page.waitForTimeout(1200); }
    else await openPage(page, d, vp);
    if (process.env.SX2 === '1') { await page.addStyleTag({ content: '.tabbar-wrap,.phonebar,.toasts,.route-back{visibility:hidden!important}' }); await page.waitForTimeout(800); await page.locator('.page.sx2').first().screenshot({ path: `${out}/${tag}-${d.name}-${vp.name}.png`, animations: 'disabled' }).catch(() => console.log('no sx2', d.name)); }
    else await page.screenshot({ path: `${out}/${tag}-${d.name}-${vp.name}.png`, fullPage: process.env.FULL === '1' });
    console.log('shot', d.name, vp.name);
  }
  await ctx.close();
}
await browser.close();

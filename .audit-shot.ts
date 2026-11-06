import { chromium } from '/home/claude/wt-b10/node_modules/@playwright/test/index.mjs';
import { signIn, go, openPage, pageDefs, VPS } from '/home/claude/wt-b10/e2e/support/sportsLayout';
const S='/tmp/claude-0/-home-claude/0a18f282-5d37-5043-9c40-d5f4f7b62b9d/scratchpad/shots';
const which = process.argv.slice(2);
const vps = [VPS[0], VPS[1], VPS[4]];
const names = ['hub','hub-watch','hub-leagues','nba-scores','nba-standings','game-nba-live','game-nba','team-nba','player-nba','game-epl-live','f1-scores','event-ufc','cricket','game-mlb-live'];
const b = await chromium.launch({args:['--autoplay-policy=no-user-gesture-required']});
for (const vp of vps) {
  const ctx = await b.newContext({ viewport:{width:vp.w,height:vp.h}, hasTouch:vp.touch, isMobile:vp.touch, deviceScaleFactor:1, serviceWorkers:'block', baseURL:'http://127.0.0.1:5518' });
  const page = await ctx.newPage();
  await signIn(page, vp, false);
  await go(page, '/', vp); await page.waitForTimeout(2500);
  await page.screenshot({path:`${S}/home-${vp.name}.png`});
  await page.evaluate(()=>window.scrollTo(0,700)); 
  await page.screenshot({path:`${S}/home2-${vp.name}.png`});
  for (const n of names) {
    const d = pageDefs().find(x=>x.name===n); if(!d) {console.log('nodef',n);continue;}
    try { await openPage(page,d,vp); await page.waitForTimeout(800); await page.screenshot({path:`${S}/${n}-${vp.name}.png`}); } catch(e){console.log('fail',n,vp.name,String(e).slice(0,100));}
  }
  for (const [n,u] of [['movies','/movies'],['search','/search'],['settings','/settings'],['live','/live'],['brand-season','/brand/season']] as const) {
    await go(page,u,vp); await page.waitForTimeout(1500); await page.screenshot({path:`${S}/${n}-${vp.name}.png`});
  }
  await ctx.close();
}
await b.close();

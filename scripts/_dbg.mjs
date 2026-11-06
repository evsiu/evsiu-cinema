import { chromium } from '/home/claude/wt-league/node_modules/playwright/index.mjs';
const b = await chromium.launch(); const p = await (await b.newContext({ viewport: { width: +process.argv[2], height: 860 } })).newPage();
p.on('console', m => console.log('C', m.type(), m.text().slice(0,200))); p.on('pageerror', e => console.log('E', e.message));
await p.goto('http://127.0.0.1:4390/profiles?mockSpeed=6'); await p.waitForTimeout(12000);
console.log(await p.evaluate(() => document.body.innerText.slice(0, 200)));
await b.close();

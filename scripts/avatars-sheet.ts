// Contact sheet of the 28 default avatars, night palette above, day palette below, at 1920×1080:
//   npx tsx scripts/avatars-sheet.ts [out.png]
// Used to review the set as a whole (cohesion, contrast, nothing that reads as a real character or brand).
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { chromium } from '@playwright/test';
import { AVATARS, avatarSvg } from '../shared/avatars';

const out = process.argv[2] ?? 'test-results/screens/r5-avatars.png';
const tile = (id: string, name: string, theme: 'night' | 'day') => `<figure><div class="t">${avatarSvg(id, { theme, uid: `${id}-${theme}` })}</div><figcaption>${name}</figcaption></figure>`;
const html = `<!doctype html><html><head><meta charset="utf-8"><style>
@font-face{font-family:Jost;src:local('Jost')}
*{box-sizing:border-box;margin:0}
body{width:1920px;height:1080px;font-family:Jost,'IBM Plex Sans',system-ui,sans-serif;overflow:hidden}
section{height:540px;padding:40px 64px 0;display:flex;flex-direction:column}
.night{background:radial-gradient(120% 140% at 20% 0%,#1d2a31 0%,#0d1215 70%);color:#e9dfc8}
.day{background:radial-gradient(120% 140% at 80% 0%,#f6efe0 0%,#e7dabf 75%);color:#3b2f27}
h2{font-weight:300;letter-spacing:.32em;text-transform:uppercase;font-size:17px;opacity:.8;margin-bottom:22px;display:flex;justify-content:space-between}
h2 span:last-child{letter-spacing:.12em;opacity:.7}
.grid{display:grid;grid-template-columns:repeat(14,1fr);gap:34px 14px;margin:auto 0;padding-bottom:40px}
figure{display:flex;flex-direction:column;align-items:center;gap:9px}
.t{width:116px;height:116px;filter:drop-shadow(0 10px 18px rgba(0,0,0,.35))}
.day .t{filter:drop-shadow(0 8px 14px rgba(80,60,30,.25))}
.t svg{width:100%;height:100%;display:block}
figcaption{font-size:13px;letter-spacing:.06em;opacity:.78;white-space:nowrap}
</style></head><body>
<section class="night"><h2><span>evsiu Cinema · profile avatars · night</span><span>28 original art-glass tiles</span></h2><div class="grid">${AVATARS.map((a) => tile(a.id, a.name, 'night')).join('')}</div></section>
<section class="day"><h2><span>day palette</span><span>Taliesin / Prairie-window idiom · no characters, no brands</span></h2><div class="grid">${AVATARS.map((a) => tile(a.id, a.name, 'day')).join('')}</div></section>
</body></html>`;

const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1920, height: 1080 } });
await page.setContent(html);
mkdirSync(dirname(out), { recursive: true });
await page.screenshot({ path: out });
writeFileSync(out.replace(/\.png$/, '.html'), html);
await browser.close();
console.log(`wrote ${out}`);

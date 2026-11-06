// Screenshots every lab page (normal / ghost = text hidden, shadows kept / raw = art only / mask = glyph ink) and measures WCAG contrast of each
// label against the rendered pixels behind its glyphs, per tile, per treatment, per viewport.
//   node scripts/season-text-lab/run-lab.mjs <labDir> <shotsDir> [treatment,treatment]
import { chromium } from '@playwright/test';
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { PNG } from 'pngjs';

const [LAB, SHOTS, ONLY] = process.argv.slice(2);
mkdirSync(SHOTS, { recursive: true });
const man = JSON.parse(readFileSync(join(LAB, 'manifest.json'), 'utf8'));
const want = ONLY ? ONLY.split(',') : man.treatments.map((t) => t.id);

const lin = (c) => { const s = c / 255; return s <= 0.04045 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4); };
const L = (r, g, b) => 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
const ratio = (a, b) => (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
const pct = (arr, p) => { const s = [...arr].sort((a, b) => a - b); return s[Math.min(s.length - 1, Math.floor(s.length * p))]; };

const browser = await chromium.launch();
const results = [];
for (const T of man.treatments.filter((t) => want.includes(t.id))) {
  for (const vp of man.vps) {
    const ctx = await browser.newContext({ viewport: { width: vp.w, height: vp.h }, deviceScaleFactor: vp.dpr });
    const page = await ctx.newPage();
    await page.goto('file://' + join(LAB, `${T.id}-${vp.id}.html`));
    await page.evaluate(() => document.fonts.ready);
    await page.waitForTimeout(150);
    // geometry: tile rect, label line rects, overflow flags
    const geo = await page.evaluate(() => {
      const out = [];
      for (const cell of document.querySelectorAll('.lab-cell')) {
        const tile = cell.querySelector('[data-tile]');
        const tr = tile.getBoundingClientRect();
        const rects = (el) => {
          const r = document.createRange();
          r.selectNodeContents(el);
          return [...r.getClientRects()].map((q) => ({ x: q.left + scrollX, y: q.top + scrollY, w: q.width, h: q.height }));
        };
        const title = tile.querySelector('.bt-title');
        const sub = tile.querySelector('.bt-sub');
        const box = tile.querySelector('.bt-plate, .bt-text').getBoundingClientRect();
        const inside = (q) => q.left >= tr.left - 0.5 && q.right <= tr.right + 0.5 && q.top >= tr.top - 0.5 && q.bottom <= tr.bottom + 0.5;
        out.push({
          art: cell.dataset.art,
          tile: { x: tr.left + scrollX, y: tr.top + scrollY, w: tr.width, h: tr.height },
          title: rects(title), sub: rects(sub),
          titleClipped: title.scrollHeight > title.clientHeight + 1 || title.scrollWidth > title.clientWidth + 1,
          subClipped: sub.scrollHeight > sub.clientHeight + 1 || sub.scrollWidth > sub.clientWidth + 1,
          textInside: inside(title.getBoundingClientRect()) && inside(sub.getBoundingClientRect()) && inside(box),
          fs: { title: parseFloat(getComputedStyle(title).fontSize), sub: parseFloat(getComputedStyle(sub).fontSize) },
          titleLines: Math.round(title.getBoundingClientRect().height / parseFloat(getComputedStyle(title).lineHeight)),
        });
      }
      return out;
    });
    const shot = async (cls, name) => {
      await page.evaluate((c) => { document.documentElement.classList.remove('pass-ghost', 'pass-raw', 'pass-mask'); if (c) document.documentElement.classList.add(c); }, cls);
      await page.waitForTimeout(60);
      const buf = await page.screenshot({ fullPage: true });
      if (name) writeFileSync(join(SHOTS, `${T.id}-${vp.id}.png`), buf);
      else if (process.env.SAVE_PASSES) writeFileSync(join(SHOTS, `${T.id}-${vp.id}-${cls}.png`), buf);
      return PNG.sync.read(buf);
    };
    const normal = await shot('', true);
    const ghost = await shot('pass-ghost');
    const raw = await shot('pass-raw');
    const mask = await shot('pass-mask');
    const D = vp.dpr;
    const px = (img, x, y) => { const i = (y * img.width + x) * 4; return [img.data[i], img.data[i + 1], img.data[i + 2]]; };
    for (const g of geo) {
      const measure = (rs) => {
        const ratios = [];
        for (const q of rs) {
          const x0 = Math.floor(q.x * D), x1 = Math.ceil((q.x + q.w) * D), y0 = Math.floor(q.y * D), y1 = Math.ceil((q.y + q.h) * D);
          for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) {
            const m = px(mask, x, y);
            if (m[0] > 90) continue; // glyph core only
            const f = px(normal, x, y), b = px(ghost, x, y);
            ratios.push(ratio(L(...f), L(...b)));
          }
        }
        return ratios.length ? { n: ratios.length, min: Math.min(...ratios), p5: pct(ratios, 0.05), med: pct(ratios, 0.5) } : { n: 0, min: 0, p5: 0, med: 0 };
      };
      // brightness the art keeps (tile mean luminance, ghost vs raw) and in the top 30% (should be untouched)
      const t = g.tile;
      let sr = 0, sg = 0, sT = 0, sTr = 0, cnt = 0, cntT = 0;
      for (let y = Math.floor(t.y * D); y < Math.floor((t.y + t.h) * D); y += 2) for (let x = Math.floor(t.x * D); x < Math.floor((t.x + t.w) * D); x += 2) {
        const a = L(...px(raw, x, y)), b = L(...px(ghost, x, y));
        sr += a; sg += b; cnt++;
        if (y < (t.y + t.h * 0.3) * D) { sTr += a; sT += b; cntT++; }
      }
      results.push({ t: T.id, vp: vp.id, art: g.art, title: measure(g.title), sub: measure(g.sub), keep: sg / sr, keepTop: sT / Math.max(sTr, 1e-9), titleClipped: g.titleClipped, subClipped: g.subClipped, textInside: g.textInside, fs: g.fs, titleLines: g.titleLines });
    }
    await ctx.close();
  }
}
await browser.close();
writeFileSync(join(SHOTS, 'results.json'), JSON.stringify(results, null, 1));

console.log('done: node scripts/season-text-lab/summarize.mjs <shotsDir> <labDir>');

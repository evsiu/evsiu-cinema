// Decode-cost check (batch 9): the same 1920x1080 backdrop and 320x480 poster as AVIF q62 / WebP q85 / JPEG q86, decoded in Chromium at 1x and 6x CPU.
//   node scripts/imgdecode.mjs <path to a large photographic JPEG>   (edit `src` below)
import sharp from 'sharp';
import { chromium } from '@playwright/test';
import { writeFileSync, mkdirSync } from 'node:fs';
import http from 'node:http';
const src = '/tmp/claude-0/scratch/tmdb/8Gxv8gSFCU0XGDykEGv7zR1n2ua.jpg';
const files = {};
for (const [name, w, h] of [['bd', 1920, 1080], ['poster', 320, 480]]) {
  const base = await sharp(src).extract({ left: 0, top: 800, width: 2000, height: 1125 }).resize(w, name === 'bd' ? h : undefined).toBuffer();
  const b = name === 'bd' ? base : await sharp(src).resize({ width: w }).toBuffer();
  files[name + '.avif'] = [await sharp(b).avif({ quality: 62, effort: 2 }).toBuffer(), 'image/avif'];
  files[name + '.webp'] = [await sharp(b).webp({ quality: 85, effort: 2 }).toBuffer(), 'image/webp'];
  files[name + '.jpg'] = [await sharp(b).jpeg({ quality: 86, mozjpeg: true }).toBuffer(), 'image/jpeg'];
}
for (const [k, [b]] of Object.entries(files)) console.log(k, (b.length / 1024).toFixed(1) + ' KB');
const srv = http.createServer((q, r) => { const f = files[q.url.split('?')[0].slice(1)]; if (f) { r.setHeader('content-type', f[1]); r.setHeader('cache-control', 'no-store'); r.end(f[0]); } else r.end('<!doctype html><title>x</title>'); }).listen(5440);
const exe = '/opt/pw-browsers/chromium-1243/chrome-linux64/chrome';
const b = await chromium.launch({ executablePath: exe });
for (const rate of [1, 6]) {
  const ctx = await b.newContext({ viewport: { width: 1920, height: 1080 } });
  const page = await ctx.newPage();
  const cdp = await ctx.newCDPSession(page);
  await page.goto('http://127.0.0.1:5440/');
  if (rate > 1) await cdp.send('Emulation.setCPUThrottlingRate', { rate });
  for (const name of ['bd', 'poster']) for (const ext of ['avif', 'webp', 'jpg']) {
    const res = await page.evaluate(async ([n, e]) => {
      const t = [];
      for (let i = 0; i < 6; i++) {
        const im = new Image();
        im.src = `/${n}.${e}?i=${Math.random()}`;
        await im.decode().catch(() => {}); // network + decode
        // decode alone: second decode of an already-fetched file with a fresh element + canvas draw to force raster
        const im2 = new Image();
        const buf = await (await fetch(`/${n}.${e}?j=${i}`)).blob();
        const u = URL.createObjectURL(buf);
        const t0 = performance.now();
        im2.src = u;
        await im2.decode();
        const c = document.createElement('canvas'); c.width = 64; c.height = 64; c.getContext('2d').drawImage(im2, 0, 0, 64, 64);
        t.push(performance.now() - t0);
        URL.revokeObjectURL(u);
      }
      t.sort((a, b) => a - b);
      return t[3];
    }, [name, ext]);
    console.log(`cpu ${rate}x ${name} ${ext} decode median ${res.toFixed(0)} ms`);
  }
  await ctx.close();
}
await b.close(); srv.close();

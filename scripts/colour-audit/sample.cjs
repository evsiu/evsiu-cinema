// Draw every picture the way fx/artPalette.ts does (24x24) in real Chromium, plus 12x6 (components/ambient.ts); writes <dir>/samples.json
const { chromium } = require('playwright');
const fs = require('fs');
const dir = process.argv[2];
const m = JSON.parse(fs.readFileSync(dir + '/manifest.json', 'utf8'));
(async () => {
  const b = await chromium.launch();
  const p = await b.newPage();
  await p.setContent('<html><body></body></html>');
  const out = [];
  for (let i = 0; i < m.length; i += 50) {
    const chunk = m.slice(i, i + 50).filter((x) => x.file && !x.err).map((x) => ({ ...x, src: `data:${x.type};base64,` + fs.readFileSync(dir + '/art/' + x.file).toString('base64') }));
    const res = await p.evaluate(async (items) => Promise.all(items.map((x) => new Promise((ok) => {
      const img = new Image();
      img.onload = () => {
        const g = (w, h) => { const c = document.createElement('canvas'); c.width = w; c.height = h; const k = c.getContext('2d'); k.drawImage(img, 0, 0, w, h); return Array.from(k.getImageData(0, 0, w, h).data); };
        ok({ file: x.file, w: img.naturalWidth, h: img.naturalHeight, s24: g(24, 24), s12: g(12, 6) });
      };
      img.onerror = () => ok({ file: x.file, err: 1 });
      img.src = x.src;
    }))), chunk);
    out.push(...res);
  }
  fs.writeFileSync(dir + '/samples.json', JSON.stringify(out));
  console.log('sampled', out.length, out.filter((x) => x.err).length, 'errors');
  await b.close();
})();

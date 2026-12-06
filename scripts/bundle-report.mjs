// Reports gzip sizes of what the browser downloads on first load (index.html + its scripts, preloads and CSS).
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { gzipSync } from 'node:zlib';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
const dir = fileURLToPath(new URL('../dist/web/', import.meta.url));
const html = readFileSync(join(dir, 'index.html'), 'utf8');
const refs = [...html.matchAll(/(?:src|href)="\.?\/?(assets\/[^"]+\.(?:js|css))"/g)].map((m) => m[1]);
const kb = (n) => (n / 1024).toFixed(1) + ' KB';
let js = 0;
let css = 0;
console.log('Initial load (index.html references):');
for (const r of [...new Set(refs)]) {
  const buf = readFileSync(join(dir, r));
  const gz = gzipSync(buf, { level: 9 }).length;
  if (r.endsWith('.js')) js += gz; else css += gz;
  console.log(`  ${r.padEnd(48)} ${kb(buf.length).padStart(10)}  gz ${kb(gz)}`);
}
console.log(`Initial JS gz: ${kb(js)}   CSS gz: ${kb(css)}   (budget: JS ≤ 250 KB gz)`);
console.log('Lazy chunks:');
for (const f of readdirSync(join(dir, 'assets')).filter((f) => f.endsWith('.js') && !refs.includes(`assets/${f}`))) {
  const buf = readFileSync(join(dir, 'assets', f));
  console.log(`  assets/${f.padEnd(41)} ${kb(buf.length).padStart(10)}  gz ${kb(gzipSync(buf, { level: 9 }).length)}`);
}
const demo = fileURLToPath(new URL('../dist-demo/index.html', import.meta.url));
try {
  console.log(`dist-demo/index.html: ${kb(statSync(demo).size)} (single file)`);
} catch {
  /* demo not built */
}
if (js > 250 * 1024) process.exit(1);

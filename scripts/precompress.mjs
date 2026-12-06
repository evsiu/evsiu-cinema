// Batch 9: pre-compress the built SPA once, at build time (brotli q11 + gzip 9), so the BFF serves ready-made .br / .gz files
// (@fastify/static preCompressed) instead of compressing every asset per request at a low brotli quality.
// The entry chunk: 745 KB -> 233 KB gz, 197 KB brotli-11 (the on-the-fly brotli the BFF used before was 232 KB, i.e. gzip-sized).
//   node scripts/precompress.mjs [dir=dist/web]
import { readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { brotliCompressSync, constants, gzipSync } from 'node:zlib';

const dir = process.argv[2] ?? fileURLToPath(new URL('../dist/web/', import.meta.url));
const TEXT = /\.(?:js|mjs|css|html|svg|json|webmanifest|wasm|txt|map)$/i;
const MIN = 1024;
let files = 0, raw = 0, br = 0, gz = 0;
function walk(d) {
  for (const n of readdirSync(d)) {
    const p = join(d, n);
    const st = statSync(p);
    if (st.isDirectory()) walk(p);
    else if (TEXT.test(n) && st.size >= MIN && !/\.(?:br|gz)$/.test(n)) {
      const buf = readFileSync(p);
      const b = brotliCompressSync(buf, { params: { [constants.BROTLI_PARAM_QUALITY]: 11, [constants.BROTLI_PARAM_SIZE_HINT]: buf.length, [constants.BROTLI_PARAM_MODE]: /\.(?:wasm)$/.test(n) ? constants.BROTLI_MODE_GENERIC : constants.BROTLI_MODE_TEXT } });
      const g = gzipSync(buf, { level: 9 });
      if (b.length < buf.length) writeFileSync(p + '.br', b);
      if (g.length < buf.length) writeFileSync(p + '.gz', g);
      files++; raw += buf.length; br += Math.min(b.length, buf.length); gz += Math.min(g.length, buf.length);
    }
  }
}
walk(dir);
const kb = (n) => (n / 1024).toFixed(0) + ' KB';
console.log(`precompress: ${files} files, ${kb(raw)} -> gzip ${kb(gz)}, brotli ${kb(br)}`);

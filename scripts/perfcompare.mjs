// Side-by-side of two perfbench runs: node scripts/perfcompare.mjs before.json after.json [--visit cold|warm]
import { readFileSync } from 'node:fs';
const [a, b] = [process.argv[2], process.argv[3]].map((f) => JSON.parse(readFileSync(f, 'utf8')).results);
const visit = process.argv.includes('--visit') ? process.argv[process.argv.indexOf('--visit') + 1] : 'cold';
const key = (r) => `${r.profile}/${r.route}`;
const by = (rs) => new Map(rs.filter((r) => (r.warm ? 'warm' : 'cold') === visit).map((r) => [key(r), r]));
const A = by(a), B = by(b);
const f = (x) => (x == null ? '-' : String(x));
const d = (x, y) => (x == null || y == null || x === 0 ? '' : ` (${y - x >= 0 ? '+' : ''}${Math.round(((y - x) / x) * 100)}%)`);
console.log('| page | LCP ms | first picture | first tile | CLS | long tasks ms | requests | KB |');
console.log('|---|---:|---:|---:|---:|---:|---:|---:|');
for (const [k, x] of A) {
  const y = B.get(k);
  if (!y) continue;
  const cell = (n) => `${f(x[n])} -> ${f(y[n])}${d(x[n], y[n])}`;
  console.log(`| ${k} | ${cell('lcp')} | ${cell('firstImg')} | ${cell('firstTile')} | ${x.cls} -> ${y.cls} | ${cell('longMs')} | ${cell('requests')} | ${cell('totalKB')} |`);
}

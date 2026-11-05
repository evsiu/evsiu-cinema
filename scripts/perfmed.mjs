// Median per page of an A/B perfbench run (--bases A,B): node scripts/perfmed.mjs run.json   (first base = before, second = after)
import { readFileSync } from 'node:fs';
const j = JSON.parse(readFileSync(process.argv[2], 'utf8'));
const med = (xs) => { const v = xs.filter((x) => x != null).sort((a, b) => a - b); return v.length ? v[Math.floor((v.length - 1) / 2)] : null; };
const bases = [...new Set(j.results.map((r) => r.base))];
const routes = [...new Set(j.results.map((r) => r.route))];
const fields = ['cpuMs', 'lcp', 'firstImg', 'firstTile', 'longMs', 'requests', 'totalKB', 'cls'];
console.log('| page | ' + fields.map((f) => f).join(' | ') + ' |');
console.log('|---|' + fields.map(() => '---:').join('|') + '|');
for (const rt of routes) {
  const row = fields.map((f) => {
    const [a, b] = bases.map((bs) => med(j.results.filter((r) => r.route === rt && r.base === bs).map((r) => r[f])));
    if (a == null && b == null) return '-';
    const d = a && b != null ? ` (${b - a >= 0 ? '+' : ''}${Math.round(((b - a) / a) * 100)}%)` : '';
    return f === 'cls' ? `${a} -> ${b}` : `${a ?? '-'} -> ${b ?? '-'}${d}`;
  });
  console.log(`| ${rt} | ${row.join(' | ')} |`);
}

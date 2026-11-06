// Ranks the treatments from run-lab.mjs's results.json.   node scripts/season-text-lab/summarize.mjs <shotsDir> <labDir> [--md]
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const [SHOTS, LAB, MD] = process.argv.slice(2);
const results = JSON.parse(readFileSync(join(SHOTS, 'results.json'), 'utf8'));
const man = JSON.parse(readFileSync(join(LAB, 'manifest.json'), 'utf8'));
const f = (n) => (Number.isFinite(n) ? n.toFixed(2) : 'n/a');
const pct = (arr, p) => { const s = [...arr].sort((a, b) => a - b); return s.length ? s[Math.min(s.length - 1, Math.floor(s.length * p))] : NaN; };
const rows = [];
for (const T of man.treatments) {
  const rs = results.filter((r) => r.t === T.id);
  if (!rs.length) continue;
  const p5 = (r) => Math.min(...[r.title, r.sub].filter((m) => m.n).map((m) => m.p5));
  const all = rs.flatMap((r) => [r.title, r.sub]).filter((m) => m.n);
  const worst = rs.reduce((a, r) => (p5(r) < p5(a) ? r : a));
  const fail = rs.filter((r) => p5(r) < 4.5);
  const fail3 = rs.filter((r) => p5(r) < 3);
  const keep = rs.reduce((s, r) => s + r.keep, 0) / rs.length;
  const keepTop = rs.reduce((s, r) => s + r.keepTop, 0) / rs.length;
  const clip = rs.filter((r) => r.titleClipped || r.subClipped || !r.textInside).length;
  rows.push({ id: T.id, name: T.name, n: rs.length, fail: fail.length, fail3: fail3.length, worstP5: Math.min(...all.map((m) => m.p5)), worstArt: `${worst.art}@${worst.vp}`, absMin: Math.min(...all.map((m) => m.min)), medP5: pct(all.map((m) => m.p5), 0.5), keep, keepTop, clip, failArts: [...new Set(fail.map((r) => r.art))] });
}
if (MD) {
  console.log('| Treatment | tiles failing 4.5 (p5) | worst p5 (art@vp) | absolute min | median p5 | art brightness kept | clipped/overflow |\n|---|---|---|---|---|---|---|');
  for (const r of rows) console.log(`| ${r.name} | ${r.fail}/${r.n} | ${f(r.worstP5)} (${r.worstArt}) | ${f(r.absMin)} | ${f(r.medP5)} | ${f(r.keep)} | ${r.clip} |`);
} else {
  for (const r of rows) console.log(`${r.id} ${r.name}\n   tiles=${r.n} fail(p5<4.5)=${r.fail} fail(p5<3)=${r.fail3} worst p5=${f(r.worstP5)} (${r.worstArt}) abs min=${f(r.absMin)} median p5=${f(r.medP5)} art kept=${f(r.keep)} (top30% ${f(r.keepTop)}) clip=${r.clip}\n   failing: ${r.failArts.join(',')}`);
}

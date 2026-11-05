// Replay A/B for the prepare pipeline. Offline: compares two exports of GET /api/admin/prepare-timings (before and after a change, or a
// shadow period and a live period) and prints per-stage p50 / p95 and the failure rate for each side, and the difference.
//   curl -s -H "x-evsiu-session: $S" "$BASE/api/admin/prepare-timings?days=7&limit=500" > a.json   (before)
//   ... change the knob, wait for traffic ...                                                         > b.json   (after)
//   node scripts/prepare-replay-ab.mjs --a a.json --b b.json [--kind episode|movie] [--min-n 5]
// Rule of thumb it applies: B passes when p95 total is not worse by more than 10 % and the failure rate is not higher. It exits 1 otherwise.
import { readFileSync } from 'node:fs';

const args = Object.fromEntries(process.argv.slice(2).map((a, i, all) => (a.startsWith('--') ? [a.slice(2), all[i + 1]] : null)).filter(Boolean));
if (!args.a || !args.b) { console.error('usage: prepare-replay-ab.mjs --a before.json --b after.json [--kind episode|movie] [--min-n 5]'); process.exit(2); }
const load = (f) => { const j = JSON.parse(readFileSync(f, 'utf8')); return (j.records ?? j).filter((r) => !args.kind || r.kind === args.kind); };
const pct = (xs, p) => { if (!xs.length) return null; const s = [...xs].sort((x, y) => x - y); return s[Math.min(s.length - 1, Math.ceil((p / 100) * s.length) - 1)]; };
const STAGES = ['request', 'search', 'sourceChosen', 'grab', 'import', 'refresh', 'ready'];
const summarize = (rows) => {
  const done = rows.filter((r) => r.outcome === 'ready' || r.outcome === 'failed');
  const out = { n: done.length, failed: done.filter((r) => r.outcome === 'failed').length, total: {}, stages: {} };
  const tot = done.filter((r) => r.outcome === 'ready' && typeof r.totalMs === 'number').map((r) => r.totalMs);
  out.total = { n: tot.length, p50: pct(tot, 50), p95: pct(tot, 95) };
  for (const s of STAGES) { const xs = done.map((r) => r.stages?.[s]).filter((x) => typeof x === 'number'); out.stages[s] = { n: xs.length, p50: pct(xs, 50), p95: pct(xs, 95) }; }
  return out;
};
const A = summarize(load(args.a));
const B = summarize(load(args.b));
const f = (x) => (x === null || x === undefined ? '-' : `${(x / 1000).toFixed(1)}s`);
console.log(`stage          A p50   A p95   B p50   B p95   (n A/B)`);
for (const s of STAGES) console.log(`${s.padEnd(13)} ${f(A.stages[s].p50).padStart(7)} ${f(A.stages[s].p95).padStart(7)} ${f(B.stages[s].p50).padStart(7)} ${f(B.stages[s].p95).padStart(7)}   ${A.stages[s].n}/${B.stages[s].n}`);
console.log(`total ready   ${f(A.total.p50).padStart(7)} ${f(A.total.p95).padStart(7)} ${f(B.total.p50).padStart(7)} ${f(B.total.p95).padStart(7)}   ${A.total.n}/${B.total.n}`);
console.log(`failed        ${A.failed}/${A.n}  vs  ${B.failed}/${B.n}`);
const minN = Number(args['min-n'] ?? 5);
if (A.n < minN || B.n < minN) { console.log(`not enough finished prepares (need ${minN} each): no verdict`); process.exit(0); }
const worse = A.total.p95 !== null && B.total.p95 !== null && B.total.p95 > A.total.p95 * 1.1;
const moreFail = B.failed / B.n > A.failed / A.n;
console.log(worse || moreFail ? `VERDICT: B is worse (${worse ? 'p95 total +10 %' : ''}${worse && moreFail ? ', ' : ''}${moreFail ? 'higher failure rate' : ''})` : 'VERDICT: B is not worse');
process.exit(worse || moreFail ? 1 : 0);

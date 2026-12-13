// The installer's side of the playback storage plan (shared/storage-plan.ts, the same maths as Settings > Setup).
// Run by install.sh in the pinned Node image (type stripping reads the .ts as it is):
//   node plan.mjs recommend '<machine json>'               -> plan json
//   node plan.mjs show '<machine json>' '<plan json>'       -> the plan and its estimates, numbered for changing
//   node plan.mjs set '<machine json>' '<plan json>' N VAL  -> plan json with knob N changed (kept inside its limits)
//   node plan.mjs env '<machine json>' '<plan json>'        -> KEY=value lines for .env
const p = await import(new URL('../../shared/storage-plan.ts', import.meta.url).href);
const [cmd, mj, pj, n, val] = process.argv.slice(2);
const m = JSON.parse(mj);
const plan = pj ? p.clampPlan(JSON.parse(pj), p.recommend(m)) : p.recommend(m);
const rows = [
  ['openingsGb', 'Title openings', (x) => `${x} GB`, (e) => `${e.openings} titles re-open at once`],
  ['recentGb', 'Recent pieces', (x) => `${x} GB`, (e) => `the last ${e.recentHours} h of watching rewinds at once`],
  ['streamGb', 'Streaming cache', (x) => `${x} GB`, () => 'what plays now + titles in progress'],
  ['parts', 'Parallel parts', (x) => `${x}`, (e) => `${e.coldMBps} MB/s for anything not kept`],
  ...(m.pins ? [['keepDays', 'Keep openings', (x) => `${x} days`, () => 'how long an opening stays']] : []),
];
const s = (x) => `${x < 10 ? x.toFixed(1) : Math.round(x)} s`;
switch (cmd) {
  case 'recommend':
    console.log(JSON.stringify(plan));
    break;
  case 'set': {
    const k = rows[Number(n) - 1]?.[0];
    console.log(JSON.stringify(k ? p.clampPlan({ ...plan, [k]: val }, plan) : plan));
    break;
  }
  case 'env':
    for (const [k, v] of Object.entries(p.planEnv(plan, m))) console.log(`${k}=${v}`);
    break;
  case 'show': {
    const e = p.estimate(plan, m);
    const rec = JSON.stringify(plan) === JSON.stringify(p.recommend(m));
    rows.forEach(([k, label, fmt, why], i) => console.log(`    ${i + 1}. ${label.padEnd(16)} ${fmt(plan[k]).padStart(8)}   ${why(e)}`));
    console.log(`\n    Start ${s(e.start)} · Re-open ${s(e.reopen)} · Resume ${s(e.resume)} · Jump ${Math.round(e.jump[0])}–${Math.round(e.jump[1])} s`);
    console.log(`    Uses ${e.diskGb} GB of ${Math.round(m.freeGb)} GB free · memory up to ${e.ramGb} of ${Math.round(m.ramGb)} GB${rec ? ' · recommended' : ''}`);
    for (const x of e.notes) console.log(`    ! ${x}`);
    break;
  }
  default:
    console.error('usage: plan.mjs recommend|show|set|env MACHINE [PLAN] [N VALUE]');
    process.exit(2);
}

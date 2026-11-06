// Read a flicker-capture JSON and report, over frames that actually changed (the loader draws at 30 fps, the page runs faster, so half the
// captured frames repeat): steady-state change per frame, the change in a window around each step change, and the worst jump.
//   node scripts/flicker-analyze.mjs file.json [file2.json ...]
import { readFileSync } from 'node:fs';

for (const f of process.argv.slice(2)) {
  const { frames } = JSON.parse(readFileSync(f, 'utf8'));
  // the capture machine draws the page slowly (software GL), so consecutive CHANGED frames can be far apart in time: normalise each change to a
  // 33 ms frame (rate = diff * 33 / ms since the previous changed frame), which is what a viewer at 30 fps would see
  let lastT = frames[0]?.t ?? 0;
  const moving = [];
  frames.forEach((x, i) => {
    if (x.diff > 0) {
      moving.push({ ...x, i, diff: (x.diff * 33) / Math.max(33, x.t - lastT) });
      lastT = x.t;
    }
  });
  const sorted = moving.map((x) => x.diff).sort((a, b) => a - b);
  const q = (p) => sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * p))] ?? 0;
  const changes = frames.map((x, i) => (i && x.step !== frames[i - 1].step ? i : -1)).filter((i) => i > 0);
  const jump = (x) => Math.hypot(x.cx - (frames[x.i - 1]?.cx ?? x.cx), x.cy - (frames[x.i - 1]?.cy ?? x.cy));
  console.log(`\n${f}\n frames ${frames.length}, changed ${moving.length}; per-frame change: p50 ${q(0.5).toFixed(4)}  p90 ${q(0.9).toFixed(4)}  p99 ${q(0.99).toFixed(4)}  max ${q(1).toFixed(4)}  (max/p50 = ${(q(1) / q(0.5)).toFixed(1)}x)`);
  for (const c of changes) {
    const win = moving.filter((x) => Math.abs(x.i - c) <= 20);
    const w = win.reduce((m, x) => Math.max(m, x.diff), 0);
    const base = moving.filter((x) => Math.abs(x.i - c) > 40 && Math.abs(x.i - c) <= 160).map((x) => x.diff).sort((a, b) => a - b);
    const b50 = base[Math.floor(base.length / 2)] ?? 0;
    console.log(` step ${frames[c - 1].step} -> ${frames[c].step} at frame ${c}: worst change within +-20 frames ${w.toFixed(4)} vs surrounding p50 ${b50.toFixed(4)} (${(w / (b50 || 1e-6)).toFixed(1)}x)`);
  }
  const mass = frames.map((x) => x.mass).sort((a, b) => a - b);
  console.log(` alpha mass p5 ${mass[Math.floor(mass.length * 0.05)].toFixed(0)} p50 ${mass[Math.floor(mass.length / 2)].toFixed(0)} p95 ${mass[Math.floor(mass.length * 0.95)].toFixed(0)}`);
}

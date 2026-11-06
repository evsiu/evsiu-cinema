// Flicker evidence: drive the real Preparing screen in a real Chromium (mock backend), copy the loader canvas every animation frame
// into a small offscreen canvas, and measure frame-to-frame change. A seamless loader changes a little every frame; a flicker is a frame
// whose change is far above the steady state (a blob teleporting, the colours snapping, an empty frame, a size reset).
//   node scripts/flicker-capture.mjs --base http://127.0.0.1:5551 --sel ".prepare-loader canvas" [--out file.json] [--seconds 14] [--fx full]
// Output (stdout + optional JSON): per-frame {t, step, diff, mass, cx, cy, w}, and a summary: steady-state median diff, the worst frame,
// frames above 4x the median, empty frames (mass collapsing to 0), canvas replacements, canvas size resets.
import { chromium } from '@playwright/test';
import { writeFileSync } from 'node:fs';

const args = Object.fromEntries(process.argv.slice(2).reduce((a, v, i, all) => (v.startsWith('--') ? [...a, [v.slice(2), all[i + 1] && !all[i + 1].startsWith('--') ? all[i + 1] : '1']] : a), []));
const base = args.base ?? 'http://127.0.0.1:5551';
const sel = args.sel ?? '.prepare-loader canvas';
const seconds = Number(args.seconds ?? 14);

const browser = await chromium.launch({ args: ['--autoplay-policy=no-user-gesture-required', '--enable-unsafe-swiftshader'] });
const page = await browser.newPage({ viewport: { width: 1920, height: 1080 }, deviceScaleFactor: 1 });
await page.goto(`${base}/profiles?mockSpeed=${args.speed ?? 3}${args.fx ? `&fx=${args.fx}` : ''}`);
await page.evaluate(() => localStorage.clear());
await page.goto(`${base}/profiles?mockSpeed=${args.speed ?? 3}${args.fx ? `&fx=${args.fx}` : ''}`);
await page.getByTestId('profile-edison').click();
await page.getByTestId('home').waitFor();
await page.goto(`${base}/title/movie/m-ashfall`);
await page.evaluate((s) => {
  const w = window;
  w.__cap = { frames: [], replaced: 0, resets: 0 };
  const off = document.createElement('canvas');
  off.width = off.height = 96;
  const o = off.getContext('2d', { willReadFrequently: true });
  let prev = null;
  let el = null;
  let lastW = 0;
  const tick = (t) => {
    requestAnimationFrame(tick);
    const c = document.querySelector(s);
    if (!c) return;
    if (el && el !== c) w.__cap.replaced++;
    el = c;
    if (lastW && c.width !== lastW) w.__cap.resets++;
    lastW = c.width;
    o.clearRect(0, 0, 96, 96);
    o.drawImage(c, 0, 0, 96, 96);
    const d = o.getImageData(0, 0, 96, 96).data;
    let diff = 0, mass = 0, cx = 0, cy = 0;
    for (let i = 0, p = 0; i < d.length; i += 4, p++) {
      mass += d[i + 3];
      cx += (p % 96) * d[i + 3];
      cy += Math.floor(p / 96) * d[i + 3];
      if (prev) diff += Math.abs(d[i] - prev[i]) + Math.abs(d[i + 1] - prev[i + 1]) + Math.abs(d[i + 2] - prev[i + 2]) + Math.abs(d[i + 3] - prev[i + 3]);
    }
    const step = document.querySelector('[data-testid=prepare]')?.getAttribute('data-step') ?? '';
    w.__cap.frames.push({ t: Math.round(t), step, diff: prev ? diff / (96 * 96 * 4 * 255) : 0, mass: mass / 255, cx: mass ? cx / mass : 0, cy: mass ? cy / mass : 0, w: c.width });
    prev = d;
  };
  requestAnimationFrame(tick);
}, sel);
await page.getByTestId('title-play').click();
await page.getByTestId('prepare').waitFor();
await page.waitForTimeout(seconds * 1000);
const cap = await page.evaluate(() => window.__cap);
await browser.close();

const fr = cap.frames.filter((f) => f.t > 0).slice(1);
const diffs = fr.map((f) => f.diff).sort((a, b) => a - b);
const median = diffs[Math.floor(diffs.length / 2)] || 1e-6;
const masses = fr.map((f) => f.mass).sort((a, b) => a - b);
const medMass = masses[Math.floor(masses.length / 2)] || 1;
const spikes = fr.map((f, i) => ({ i, ...f })).filter((f) => f.diff > median * 4 && f.diff > 0.004);
const stepChanges = fr.map((f, i) => ({ i, step: f.step, prev: fr[i - 1]?.step })).filter((f, i) => i && f.step !== f.prev).map((f) => f.i);
const near = (i) => stepChanges.some((s) => Math.abs(s - i) <= 20);
const summary = {
  frames: fr.length,
  medianDiff: +median.toFixed(5),
  worstDiff: +Math.max(...diffs).toFixed(5),
  worstOverMedian: +(Math.max(...diffs) / median).toFixed(1),
  spikes: spikes.length,
  spikesNearStepChange: spikes.filter((s) => near(s.i)).length,
  emptyFrames: fr.filter((f) => f.mass < medMass * 0.2).length,
  canvasReplaced: cap.replaced,
  canvasSizeResets: cap.resets,
  stepChangesAtFrame: stepChanges,
  steps: [...new Set(fr.map((f) => f.step))],
  worst: spikes.sort((a, b) => b.diff - a.diff).slice(0, 5).map((s) => ({ frame: s.i, step: s.step, diff: +s.diff.toFixed(4), x: +s.cx.toFixed(1), y: +s.cy.toFixed(1) })),
};
console.log(JSON.stringify(summary, null, 1));
if (args.out) writeFileSync(args.out, JSON.stringify({ summary, frames: fr }, null, 0));

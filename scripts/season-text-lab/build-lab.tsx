// Writes the lab pages for the season-tile text treatments: one HTML per treatment x viewport, every season / holiday scene
// (plus the worst cases: white, bright snow, busy, bright yellow) as a real-sized tile.
//   npx tsx --tsconfig web/tsconfig.json scripts/season-text-lab/build-lab.tsx <outDir> <cssHref>
import { renderToStaticMarkup } from 'react-dom/server';
import { mkdirSync, writeFileSync, copyFileSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';
import { createElement } from 'react';
import { SeasonScene } from '../../web/src/components/SeasonScene';
import { THEME_LABEL } from '../../shared/catalog/brands';
import type { SeasonTheme } from '../../shared/catalog/collections';
import { toneFromPixels, solveAlpha, ZONE, PROBE, type RGB } from '../../web/src/components/seasonTone';

const here = dirname(fileURLToPath(import.meta.url));
const OUT = process.argv[2]!;
const CSS = process.argv[3]!; // absolute path of the built app stylesheet
mkdirSync(OUT, { recursive: true });
copyFileSync(CSS, join(OUT, 'app.css'));
copyFileSync(join(here, 'lab.css'), join(OUT, 'lab.css'));

const NS = 'xmlns="http://www.w3.org/2000/svg"';
const themes = Object.keys(THEME_LABEL) as SeasonTheme[];
const scene = (t: SeasonTheme) => renderToStaticMarkup(createElement(SeasonScene, { theme: t, className: 'bt-photo' })).replace('<svg ', `<svg ${NS} `);

/** hand-made worst cases for the label (not in the app: the lab's stress art) */
const wrap = (inner: string) => `<svg ${NS} class="season-scene bt-photo" viewBox="0 0 320 180" preserveAspectRatio="xMidYMid slice" aria-hidden="true">${inner}</svg>`;
let seed = 7;
const rnd = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296);
const flakes = Array.from({ length: 90 }, () => `<circle cx="${(rnd() * 320).toFixed(1)}" cy="${(rnd() * 180).toFixed(1)}" r="${(1 + rnd() * 3).toFixed(1)}" fill="${rnd() > 0.5 ? '#fff' : '#e4f0fb'}"/>`).join('');
const checker = Array.from({ length: 24 * 14 }, (_, i) => {
  const pal = ['#ffffff', '#ffe14a', '#ff3b6b', '#29d3ff', '#111111', '#7dff6b', '#ff9d00'];
  return `<rect x="${(i % 24) * 13.4}" y="${Math.floor(i / 24) * 13}" width="13.4" height="13" fill="${pal[Math.floor(rnd() * pal.length)]}"/>`;
}).join('');
const STRESS: Record<string, { svg: string; label: string }> = {
  zwhite: { svg: wrap('<rect width="320" height="180" fill="#ffffff"/>'), label: 'Independence Day Fireworks Weekend' },
  zsnow: { svg: wrap(`<defs><linearGradient id="zs" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#e8f4ff"/><stop offset="1" stop-color="#ffffff"/></linearGradient></defs><rect width="320" height="180" fill="url(#zs)"/><path d="M0 120C70 100 130 125 200 112S290 100 320 118V180H0Z" fill="#fbfdff"/>${flakes}`), label: 'Winter Holidays' },
  zbusy: { svg: wrap(checker), label: 'Back to School' },
  zsun: { svg: wrap('<defs><linearGradient id="zy" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#fff3a0"/><stop offset="1" stop-color="#ffe14a"/></linearGradient></defs><rect width="320" height="180" fill="url(#zy)"/>'), label: 'Lunar New Year' },
};

const LINES = ['In season now', 'This season', 'Coming up · in 11 days'];
interface Item { id: string; label: string; line: string; svg: string }
const items: Item[] = [
  ...themes.map((t, i) => ({ id: t, label: THEME_LABEL[t], line: LINES[i % 3]!, svg: scene(t) })),
  ...Object.entries(STRESS).map(([id, s], i) => ({ id, label: s.label, line: LINES[(i + 2) % 3]!, svg: s.svg })),
];

// ---- per-art tones (the same maths the app uses) ----
interface Tones { light: number; black: number; tint: number; tintRgb: RGB; top: boolean; topAlpha: number; ratio: number }
const tones: Record<string, Tones> = {};
for (const it of items) {
  const { data, info } = await sharp(Buffer.from(it.svg)).resize(PROBE.w, PROBE.h, { fit: 'fill' }).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  const t = toneFromPixels(data, info.width, info.height);
  const tintA = solveAlpha(t.hi, t.tint).alpha;
  // calm-region: the same read on the vertically flipped picture = the top zone
  const flip = Buffer.alloc(data.length);
  for (let y = 0; y < info.height; y++) data.copy(flip, (info.height - 1 - y) * info.width * 4, y * info.width * 4, (y + 1) * info.width * 4);
  const tt = toneFromPixels(flip, info.width, info.height);
  tones[it.id] = { light: solveAlpha(t.hi, [0, 0, 0], 3.4).alpha, black: t.alpha, tint: tintA, tintRgb: t.tint, top: tt.alpha < t.alpha, topAlpha: tt.alpha, ratio: t.ratio };
}
writeFileSync(join(OUT, 'tones.json'), JSON.stringify({ zone: ZONE, tones }, null, 1));

const TREATMENTS: { id: string; name: string; cls: string }[] = [
  { id: 't0', name: 'T0 current: frosted glass plate', cls: '' },
  { id: 't1', name: 'T1 eased black scrim (fixed 0.62)', cls: 'lab-new ease lt1' },
  { id: 't2', name: 'T2 text-shadow stack only', cls: 'lab-new lt2' },
  { id: 't3', name: 'T3 adaptive black scrim (alpha solved per art)', cls: 'lab-new ease lt3' },
  { id: 't4', name: 'T4 radial vignette (fixed)', cls: 'lab-new lt4' },
  { id: 't5', name: 'T5 mix-blend-mode: difference', cls: 'lab-new lt5' },
  { id: 't6', name: 'T6 adaptive tinted scrim (art colour)', cls: 'lab-new ease lt6' },
  { id: 't7', name: 'T7 progressive blur + light scrim', cls: 'lab-new lt7' },
  { id: 't8', name: 'T8 hard outline + soft shadow', cls: 'lab-new lt8' },
  { id: 't10', name: 'T10 text-hugging eased black scrim, adaptive alpha (ratio 5.2 from scrim alone)', cls: 'lab-new hug lt10' },
  { id: 't11', name: 'T11 text-hugging eased TINTED scrim, adaptive alpha', cls: 'lab-new hug lt11' },
  { id: 't12', name: 'T12 text-hugging light adaptive scrim (3.4 alone) + shadow stack', cls: 'lab-new hug lt12' },
  { id: 't9', name: 'T9 calm-region placement (top/bottom per art) + adaptive scrim', cls: 'lab-new ease lt9' },
];
const VPS = [
  { id: 'v1920', w: 1920, h: 1080, dpr: 1, html: 'layout-tv' },
  { id: 'v1280', w: 1280, h: 720, dpr: 1.5, html: 'layout-tv' },
  { id: 'v390', w: 390, h: 844, dpr: 2, html: '' },
];

const tile = (it: Item, T: (typeof TREATMENTS)[number]): string => {
  const tn = tones[it.id]!;
  let style = '';
  let cls = T.cls;
  if (T.id === 't1') style = '--st-a:0.62';
  if (T.id === 't3') style = `--st-a:${tn.black}`;
  if (T.id === 't6') style = `--st-a:${tn.tint};--st-rgb:${tn.tintRgb.map((n) => Math.round(n)).join(',')}`;
  if (T.id === 't10') style = `--st-a:${tn.black}`;
  if (T.id === 't11') style = `--st-a:${tn.tint};--st-rgb:${tn.tintRgb.map((n) => Math.round(n)).join(',')}`;
  if (T.id === 't12') style = `--st-a:${tn.light}`;
  if (T.id === 't9') {
    style = `--st-a:${tn.top ? tn.topAlpha : tn.black}`;
    if (tn.top) cls += ' top';
  }
  const text = `<span class="bt-title">${it.label}</span><span class="bt-sub">${it.line}</span>`;
  const body = T.id === 't0'
    ? `<span class="bt-shade" aria-hidden="true"></span><span class="bt-plate"><span class="bt-text">${text}</span></span>`
    : `<span class="bt-shade" aria-hidden="true"></span><span class="bt-text">${text}</span>`;
  return `<div class="lab-cell" data-art="${it.id}"><div class="brand-tile brand-tile-season season-${it.id} live ${cls}" style="${style}" data-tile>${it.svg}${body}</div><div class="lab-cap">${it.id}${['t3', 't10'].includes(T.id) ? ` a=${tn.black}` : ''}${T.id === 't12' ? ` a=${tn.light}` : ''}${['t6', 't11'].includes(T.id) ? ` a=${tn.tint}` : ''}</div></div>`;
};

for (const T of TREATMENTS) {
  for (const vp of VPS) {
    const html = `<!doctype html><html class="${vp.html}" lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="app.css"><link rel="stylesheet" href="lab.css"><title>${T.name}</title></head><body><div class="lab-h">${T.name} @ ${vp.w}</div><div class="lab-grid">${items.map((it) => tile(it, T)).join('')}</div></body></html>`;
    writeFileSync(join(OUT, `${T.id}-${vp.id}.html`), html);
  }
}
writeFileSync(join(OUT, 'manifest.json'), JSON.stringify({ treatments: TREATMENTS, vps: VPS, items: items.map(({ id, label, line }) => ({ id, label, line })) }, null, 1));
console.log('lab pages:', TREATMENTS.length * VPS.length, 'arts:', items.length);
void readFileSync;

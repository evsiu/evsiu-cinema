// Loader lab: every concept in loaderScenes.ts live in the exact renderer MetaCanvas uses. Dev tool only (built by
// scripts/loader-lab.mjs into one self-contained html; never part of the app bundle).
//   cards: left = indeterminate loop, right = driven by the progress slider / Ready / Error
//   ?strip=<id>: a 4-row filmstrip of one concept (loop, progress ramp, ready, error), 6 frames each, for screenshots
//   window.__lab: deterministic control for Playwright (freeze, set)
import { CONCEPTS, fieldSize, moodAlpha, moodColors, renderField, rgb, sceneBalls, type Concept, type LoaderState } from '../src/fx/loaderScenes';

const PALETTE = ['#6aa7ff', '#7bdcff', '#a98bff', '#d6e2ff'].map(rgb);
const SIZE = 150;
const dpr = Math.min(2, window.devicePixelRatio || 1);

const S = { p: 0.4, st: 'run' as LoaderState, since: 0, low: false, frozen: null as number | null, t0: performance.now() };
const now = () => (S.frozen ?? (performance.now() - S.t0) / 1000);

function paint(cv: HTMLCanvasElement, con: Concept, o: { t: number; p: number | null; st: LoaderState; ts: number; low: boolean }) {
  const F = fieldSize(SIZE, dpr, o.low);
  if (cv.width !== F) {
    cv.width = F;
    cv.height = F;
  }
  const ctx = cv.getContext('2d')!;
  const img = ctx.createImageData(F, F);
  const balls = sceneBalls(con, { t: o.t, p: o.p, low: o.low, st: o.st, ts: o.ts });
  renderField(img.data, F, balls, moodColors(PALETTE, o.st, o.ts), moodAlpha(o.st, o.ts));
  ctx.putImageData(img, 0, 0);
}

function loaderEl(): { wrap: HTMLElement; cv: HTMLCanvasElement } {
  const wrap = document.createElement('span');
  wrap.className = 'meta-loader';
  const cv = document.createElement('canvas');
  cv.style.width = cv.style.height = `${SIZE}px`;
  wrap.appendChild(cv);
  return { wrap, cv };
}

const q = new URLSearchParams(location.search);
const root = document.getElementById('root')!;

if (q.has('strip')) {
  const con = CONCEPTS.find((c) => c.id === q.get('strip')) ?? CONCEPTS[0]!;
  const low = q.has('low');
  document.body.classList.add('strip');
  const rows: Array<[string, Array<{ t: number; p: number | null; st: LoaderState; ts: number }>]> = [
    ['loop (no progress)', [0, 0.45, 0.9, 1.35, 1.8, 2.25].map((t) => ({ t: 3 + t, p: null, st: 'run' as const, ts: 0 }))],
    ['progress 5 25 45 65 85 97 %', [0.05, 0.25, 0.45, 0.65, 0.85, 0.97].map((p, i) => ({ t: 3 + i * 0.4, p, st: 'run' as const, ts: 0 }))],
    ['ready 0 .15 .3 .45 .7 1.3 s', [0, 0.15, 0.3, 0.45, 0.7, 1.3].map((ts) => ({ t: 6 + ts, p: 1, st: 'ready' as const, ts }))],
    ['error 0 .2 .4 .6 1 2 s', [0, 0.2, 0.4, 0.6, 1, 2].map((ts) => ({ t: 7 + ts, p: 0.6, st: 'failed' as const, ts }))],
  ];
  const box = document.createElement('div');
  box.id = 'strip';
  box.innerHTML = `<h2>${con.name} <small>${con.id}</small></h2>`;
  for (const [label, frames] of rows) {
    const row = document.createElement('div');
    row.className = 'srow';
    row.innerHTML = `<span class="lab">${label}</span>`;
    for (const f of frames) {
      const { wrap, cv } = loaderEl();
      row.appendChild(wrap);
      paint(cv, con, { ...f, low });
    }
    box.appendChild(row);
  }
  root.appendChild(box);
} else {
  const cards: Array<{ con: Concept; a: HTMLCanvasElement; b: HTMLCanvasElement }> = [];
  const grid = document.createElement('div');
  grid.id = 'grid';
  for (const con of CONCEPTS) {
    const card = document.createElement('section');
    card.className = 'card';
    card.dataset.id = con.id;
    card.innerHTML = `<h3>${con.name} <small>${con.id} &middot; ${con.balls} balls</small></h3><p>${con.blurb}</p><div class="pair"></div>`;
    const pair = card.querySelector('.pair')!;
    const A = loaderEl();
    const B = loaderEl();
    pair.append(A.wrap, B.wrap);
    grid.appendChild(card);
    cards.push({ con, a: A.cv, b: B.cv });
  }
  root.appendChild(grid);
  const frame = () => {
    const t = now();
    for (const c of cards) {
      paint(c.a, c.con, { t, p: null, st: 'run', ts: 0, low: S.low });
      paint(c.b, c.con, { t, p: S.p, st: S.st, ts: Math.max(0, t - S.since), low: S.low });
    }
  };
  let last = 0;
  const loop = (ms: number) => {
    requestAnimationFrame(loop);
    if (S.frozen == null && ms - last < (S.low ? 50 : 33)) return;
    last = ms;
    frame();
  };
  requestAnimationFrame(loop);
  const $ = (id: string) => document.getElementById(id) as HTMLInputElement;
  const readout = $('pv');
  $('p').addEventListener('input', () => {
    S.p = Number($('p').value) / 100;
    if (S.st !== 'run') S.st = 'run';
    readout.textContent = `${$('p').value}%`;
  });
  document.getElementById('ready')!.addEventListener('click', () => ((S.st = 'ready'), (S.since = now()), (S.p = 1)));
  document.getElementById('fail')!.addEventListener('click', () => ((S.st = 'failed'), (S.since = now())));
  document.getElementById('reset')!.addEventListener('click', () => ((S.st = 'run'), (S.p = Number($('p').value) / 100)));
  document.getElementById('play')!.addEventListener('click', () => {
    // auto-run the slider 0 -> 100 over 12 s, then Ready
    S.st = 'run';
    const start = now();
    const step = () => {
      const k = Math.min(1, (now() - start) / 12);
      S.p = k;
      $('p').value = String(Math.round(k * 100));
      readout.textContent = `${Math.round(k * 100)}%`;
      if (k < 1) requestAnimationFrame(step);
      else ((S.st = 'ready'), (S.since = now()));
    };
    step();
  });
  $('low').addEventListener('change', () => (S.low = $('low').checked));
  (window as unknown as { __lab: unknown }).__lab = {
    freeze: (t: number) => ((S.frozen = t), frame()),
    set: (o: { p?: number; st?: LoaderState; since?: number; low?: boolean }) => Object.assign(S, o),
    frame,
  };
}

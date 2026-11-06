// Swarm loader lab: every variant (fx/swarmScenes.ts) live, driven by the SAME engine and renderer the app ships (fx/swarm.ts, fx/swarmRender.ts).
// Dev tool only (built by scripts/loader-lab.mjs into a folder, and by scripts/swarm-lab-standalone.mjs into ONE html with inline JS).
//   cards: one canvas per variant, all fed the same inputs (progress / unknown / stage / ready / failed / stalled / retry / art colours)
//   ?strip=<id>: filmstrips of one variant (idle, progress by stage, ready, failed, stalled, retry, art arrival) at 2x DPR, for the doc
//   window.__lab: deterministic control for Playwright
import { IDLE_INPUT, STAGES, STEP_PROGRESS, SwarmEngine, hexToRgb, type SwarmInput } from '../src/fx/swarm';
import { createRenderer, type SwarmRenderer } from '../src/fx/swarmRender';
import { VARIANTS, composeBalls, type SwarmVariant } from '../src/fx/swarmScenes';
import { simulate, type SimFrame } from '../src/fx/swarmSim';
import { SCORES } from './scores';

const BLUE = ['#6aa7ff', '#7bdcff', '#a98bff', '#d6e2ff'];
const ART = ['#ff8a3d', '#ffc857', '#ff5d8f', '#fff1d0'];
const q = new URLSearchParams(location.search);
const SIZE = Number(q.get('size') ?? 150);
const dprWanted = Number(q.get('dpr') ?? 0) || Math.min(2, window.devicePixelRatio || 1);
const root = document.getElementById('root')!;
const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

// one shared renderer (one GL context for 14 cards); each card copies the frame into its own 2D canvas, so it also works where a page may hold few contexts
const stage = document.createElement('canvas');
let shared: SwarmRenderer | null = createRenderer(stage, { gl: q.get('renderer') !== 'vec' });
if (!shared) shared = createRenderer(document.createElement('canvas'), { gl: false });
const renderer = shared!;

function paint(cv: HTMLCanvasElement, v: SwarmVariant, f: { P: SimFrame['P']; balls: SimFrame['balls'] }, size = SIZE, dpr = dprWanted) {
  const px = renderer.resize(size, dpr);
  renderer.draw(f.balls, f.P.colors, f.P.alpha);
  if (cv.width !== px) {
    cv.width = px;
    cv.height = px;
    cv.style.width = cv.style.height = `${px / dpr}px`;
  }
  const c2 = cv.getContext('2d')!;
  c2.clearRect(0, 0, px, px);
  c2.drawImage(stage, 0, 0);
  void v;
}

function cell(label: string): { wrap: HTMLElement; cv: HTMLCanvasElement } {
  const wrap = document.createElement('figure');
  wrap.className = 'cell';
  const cv = document.createElement('canvas');
  const cap = document.createElement('figcaption');
  cap.textContent = label;
  wrap.append(cv, cap);
  return { wrap, cv };
}

// ---------------------------------------------------------------------------------------------------------------------------------------------

if (q.has('strip')) {
  const v = VARIANTS.find((x) => x.id === q.get('strip')) ?? VARIANTS[0]!;
  const low = q.has('low');
  document.body.classList.add('strip');
  const box = document.createElement('div');
  box.id = 'strip';
  box.innerHTML = `<h2>${v.name} <small>${v.id}</small></h2>`;
  const row = (title: string, frames: Array<{ f: SimFrame; label: string }>) => {
    const r = document.createElement('div');
    r.className = 'srow';
    const lab = document.createElement('span');
    lab.className = 'lab';
    lab.textContent = title;
    r.appendChild(lab);
    for (const { f, label } of frames) {
      const c = cell(label);
      r.appendChild(c.wrap);
      paint(c.cv, v, f, 112, 2);
    }
    box.appendChild(r);
  };
  const pick = (fr: SimFrame[], times: number[]) => times.map((t) => ({ f: fr[Math.min(fr.length - 1, Math.round(t * 30))]!, label: `${t.toFixed(1)}s` }));
  // 1 idle: progress unknown
  row('idle (progress unknown)', pick(simulate(v, () => ({}), 8, 30, { low }), [3, 3.6, 4.2, 4.8, 5.4, 6, 6.6, 7.2]));
  // 2 the real Prepare steps, each held 3 s; frames at the end of each hold
  const steps: Array<[string, number]> = [['requested', STEP_PROGRESS.requested!], ['searching', STEP_PROGRESS.searching!], ['found', STEP_PROGRESS.found!], ['mounted', STEP_PROGRESS.mounted!], ['library', STEP_PROGRESS.library!], ['almost', 0.97]];
  const prog = simulate(v, (t) => ({ progress: null, ...(t < 1.2 ? {} : { progress: steps[Math.min(5, Math.floor((t - 1.2) / 3))]![1] }) }), 1.2 + 6 * 3, 30, { low });
  row('progress by step', steps.map(([n], i) => ({ f: prog[Math.round((1.2 + 3 * i + 2.8) * 30)]!, label: n })));
  // 3 ready: from 0.9 progress, ready at t = 3
  const rd = simulate(v, (t) => (t < 3 ? { progress: 0.9 } : { progress: 1, state: 'ready' }), 6, 30, { low });
  row('ready (merge, pop, settle)', [0, 0.2, 0.4, 0.6, 0.9, 1.3, 2.0].map((d) => ({ f: rd[Math.round((3 + d) * 30)]!, label: `+${d.toFixed(1)}s` })));
  // 4 failed
  const fl = simulate(v, (t) => (t < 3 ? { progress: 0.6 } : { progress: 0.6, state: 'failed' }), 6, 30, { low });
  row('failed (separate, dim, droop)', [0, 0.2, 0.4, 0.7, 1.2, 2.2].map((d) => ({ f: fl[Math.round((3 + d) * 30)]!, label: `+${d.toFixed(1)}s` })));
  // 5 stalled
  const st = simulate(v, (t) => ({ progress: 0.45, stalled: t >= 3 }), 8, 30, { low });
  row('stalled (slows, dims)', [-0.1, 0.4, 0.9, 1.5, 2.5, 4].map((d) => ({ f: st[Math.round((3 + d) * 30)]!, label: d < 0 ? 'before' : `+${d.toFixed(1)}s` })));
  // 6 retry
  const rt = simulate(v, (t) => ({ progress: 0.45, shedSeq: t < 3 ? 0 : 1 }), 7, 30, { low });
  row('retry (sheds droplets)', [0, 0.3, 0.6, 0.95, 1.4, 2.2].map((d) => ({ f: rt[Math.round((3 + d) * 30)]!, label: `+${d.toFixed(1)}s` })));
  // 7 art colours arriving
  const art = simulate(v, (t) => ({ progress: 0.45, palette: t < 3 ? BLUE : ART }), 7, 30, { low });
  row('art colours arrive (glide)', [0, 0.2, 0.4, 0.7, 1.2, 2.2].map((d) => ({ f: art[Math.round((3 + d) * 30)]!, label: `+${d.toFixed(1)}s` })));
  root.appendChild(box);
} else {
  // ---- live gallery ---------------------------------------------------------------------------------------------------------------------
  const S = { progress: null as number | null, state: 'run' as SwarmInput['state'], stalled: false, shedSeq: 0, art: false, low: false, motion: 'full' as SwarmInput['motion'], rate: 1 };
  const cards: Array<{ v: SwarmVariant; eng: SwarmEngine; cv: HTMLCanvasElement }> = [];
  const grid = document.createElement('div');
  grid.id = 'grid';
  for (const v of VARIANTS) {
    const sc = SCORES[v.id];
    const card = document.createElement('section');
    card.className = 'card';
    card.dataset.id = v.id;
    const total = sc ? sc.rank : '';
    card.innerHTML = `<h3>${total ? `<b class="rk">#${total}</b> ` : ''}${v.name} <small>${v.id}</small></h3><p>${v.blurb}</p>
      <ul class="reads"><li><b>progress</b> ${v.reads.progress}</li><li><b>stage</b> ${v.reads.stage}</li><li><b>unknown</b> ${v.reads.idle}</li></ul>
      ${sc ? `<div class="score" title="loading / progress / stage / seamless / aesthetic / calm / cost / sharp">${sc.s.map((n, i) => `<i data-k="${['load', 'acc', 'stage', 'seam', 'aes', 'calm', 'cost', 'sharp'][i]}">${n}</i>`).join('')}<span>${sc.total.toFixed(1)}</span></div>` : ''}
      <div class="pair"></div>`;
    const cv = document.createElement('canvas');
    card.querySelector('.pair')!.appendChild(cv);
    grid.appendChild(card);
    cards.push({ v, eng: new SwarmEngine(), cv });
  }
  root.appendChild(grid);

  let last = performance.now();
  let frozen = false;
  const input = (): SwarmInput => ({ ...IDLE_INPUT, progress: S.progress, state: S.state, stalled: S.stalled, shedSeq: S.shedSeq, palette: S.art ? ART : BLUE, motion: S.motion, taskKey: 'lab' });
  const frame = (dt: number) => {
    const inp = input();
    for (const c of cards) {
      const P = c.eng.step(dt, inp);
      paint(c.cv, c.v, { P, balls: composeBalls(c.v, P, S.low) });
    }
  };
  const loop = (now: number) => {
    requestAnimationFrame(loop);
    if (frozen) return;
    const dt = ((now - last) / 1000) * S.rate;
    last = now;
    frame(dt);
  };
  requestAnimationFrame(loop);

  // ---- controls
  const readout = $('pv');
  const setP = (p: number | null) => {
    S.progress = p;
    S.state = 'run';
    $<HTMLInputElement>('unk').checked = p == null;
    if (p != null) {
      $<HTMLInputElement>('p').value = String(Math.round(p * 100));
      readout.textContent = `${Math.round(p * 100)}%  (${STAGES[Math.min(4, Math.floor(p < 0.1 ? 0 : p < 0.3 ? 1 : p < 0.65 ? 2 : p < 1 ? 3 : 4))]})`;
    } else readout.textContent = 'unknown';
  };
  setP(null);
  $('p').addEventListener('input', () => setP(Number($<HTMLInputElement>('p').value) / 100));
  $('unk').addEventListener('change', () => setP($<HTMLInputElement>('unk').checked ? null : Number($<HTMLInputElement>('p').value) / 100));
  for (const [k, p] of Object.entries(STEP_PROGRESS)) {
    const b = document.querySelector<HTMLElement>(`[data-step="${k}"]`);
    if (b) b.addEventListener('click', () => (k === 'ready' ? ((S.progress = 1), (S.state = 'ready'), setReadyUi()) : k === 'failed' ? ((S.state = 'failed'), setReadyUi()) : setP(p)));
  }
  const setReadyUi = () => (readout.textContent = S.state);
  $('play').addEventListener('click', () => {
    // the real Prepare timeline: unknown (1 s), then each step reached at the pace the server reports it
    setP(null);
    const timeline: Array<[number, number | 'ready']> = [[1, STEP_PROGRESS.requested!], [4, STEP_PROGRESS.searching!], [9, STEP_PROGRESS.found!], [14, STEP_PROGRESS.mounted!], [18, STEP_PROGRESS.library!], [21, 'ready']];
    let i = 0;
    const t0 = performance.now();
    const tick = () => {
      const s = (performance.now() - t0) / 1000;
      while (i < timeline.length && s >= timeline[i]![0]) {
        const v = timeline[i]![1];
        if (v === 'ready') {
          S.progress = 1;
          S.state = 'ready';
          setReadyUi();
        } else setP(v);
        i++;
      }
      if (i < timeline.length) requestAnimationFrame(tick);
    };
    tick();
  });
  $('fail').addEventListener('click', () => ((S.state = 'failed'), setReadyUi()));
  $('reset').addEventListener('click', () => {
    S.state = 'run';
    S.stalled = false;
    $<HTMLInputElement>('stall').checked = false;
    setP(null);
  });
  $('stall').addEventListener('change', () => (S.stalled = $<HTMLInputElement>('stall').checked));
  $('retry').addEventListener('click', () => S.shedSeq++);
  $('art').addEventListener('change', () => (S.art = $<HTMLInputElement>('art').checked));
  $('low').addEventListener('change', () => (S.low = $<HTMLInputElement>('low').checked));
  $('still').addEventListener('change', () => (S.motion = $<HTMLInputElement>('still').checked ? 'still' : 'full'));
  $('rate').addEventListener('input', () => (S.rate = Number($<HTMLInputElement>('rate').value)));
  void hexToRgb;
  (window as unknown as { __lab: unknown }).__lab = {
    freeze: (on: boolean) => (frozen = on),
    set: (o: Partial<typeof S>) => Object.assign(S, o),
    step: (dt: number, n = 1) => {
      for (let i = 0; i < n; i++) frame(dt);
    },
    kind: renderer.kind,
  };
  const kind = document.getElementById('kind');
  if (kind) kind.textContent = `renderer: ${renderer.kind === 'gl' ? 'WebGL shader, per device pixel' : 'vector contour (no WebGL)'} · DPR ${dprWanted}`;
}

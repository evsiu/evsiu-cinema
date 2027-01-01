// THE loader (docs/notes/swarm-loader-2026-11-05.md): the tightening swarm. One canvas, one renderer, one engine for the life of the
// component, so nothing can flash:
//   - props only move TARGETS (fx/swarm.ts eases everything); no effect re-runs on progress / art / state / stalled / retry changes
//   - the canvas is created once; a change of `size` or of the device pixel ratio resizes it and redraws in the same task (never blank)
//   - the renderer (WebGL shader or the vector path) is chosen once at mount and never switched; a slow device only gets a lower frame
//     rate and DPR 1 (same canvas, same scene), never a different renderer
//   - a loader that replaces another within 1.5 s (Suspense -> page spinner, Loading -> Checking -> Starting) adopts the engine state of the
//     one that went away, so the swarm carries on from the same pose
// Crisp: the drawing buffer is whole device pixels (size * DPR, DPR 1..2, 3 only on a large TV once the probe passed), the canvas is
// sized to exactly that many device pixels, and the field is evaluated per device pixel (no upscaled low-res field).
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { cachedPalette, paletteFor } from './artPalette';
import { DEFAULT_PALETTE, SwarmEngine, swarmDpr, type LoaderState, type SwarmInput, type SwarmSnapshot } from './swarm';
import { createRenderer, type SwarmRenderer } from './swarmRender';
import { composeBalls, TIGHT, type SwarmVariant } from './swarmScenes';
import { createTvGovernor, createTvPace, watchOnScreen } from './tvBudget';
import type { FxInput } from './swarmFx';

type FxMod = typeof import('./swarmFx');

const PROBE_KEY = 'evsiu-gpu-probe-v2';
let probe: boolean | null = null;
function readProbe(): boolean | null {
  if (probe !== null) return probe;
  try {
    const v = localStorage.getItem(PROBE_KEY);
    if (v === '1') probe = true;
    else if (v === '0') probe = false;
  } catch {
    /* no storage */
  }
  return probe;
}
function writeProbe(ok: boolean) {
  probe = ok;
  try {
    localStorage.setItem(PROBE_KEY, ok ? '1' : '0');
  } catch {
    /* no storage */
  }
}

/** hand-off between loaders that replace each other */
let parked: { snap: SwarmSnapshot; at: number } | null = null;
const HANDOFF_MS = 1500;

function env() {
  const html = document.documentElement;
  const fx = html.dataset.fx ?? 'full';
  const tv = html.classList.contains('layout-tv') || html.classList.contains('native-tv');
  return { fx, tv, fast: html.classList.contains('fast') };
}

/** median of frame gaps over a window; > 1.7x the target means this device cannot afford what is on screen */
export function tooSlowFor(gaps: number[], targetMs: number): boolean {
  if (gaps.length < 30) return false;
  const s = [...gaps].sort((a, b) => a - b);
  return s[Math.floor(s.length / 2)]! > targetMs * 1.7;
}

export interface SwarmLoaderProps {
  /** css px of the (square) canvas; the swarm itself fills about 80% of it */
  size?: number;
  label?: string;
  /** real progress 0..1; leave out when it is not known (the swarm idles and implies no end) */
  progress?: number | null;
  /** same-origin image URL the colours are taken from */
  art?: string;
  /** the colours themselves (wins over `art`): the player's loader over a paused frame (loaderPalette.contentPalette) */
  palette?: string[];
  failed?: boolean;
  /** the work finished: the swarm merges, pops and settles green */
  ready?: boolean;
  /** nothing has moved for a while: the swarm slows and dims a little */
  stalled?: boolean;
  /** bump to shed droplets (a retry happened) */
  shedSeq?: number;
  /** a different task (another title) may restart progress */
  taskKey?: string;
  /** the shipped variant by default; the others live in swarmScenes.VARIANTS (lab and tests), pass one explicitly to use it */
  variant?: SwarmVariant;
  className?: string;
  /** OPT-IN effects (error suite, stage colour, finish effects, livelier gradient; fx/swarmFx.ts). Passing it (even `{}`) at mount switches this instance to the fx engine and shader; leave it out and nothing changes. Its fields may change freely afterwards. */
  fx?: FxInput;
  /** fx loaders with a `finish` form: called once when the form has formed, held and handed off (P.done); the caller may now unmount this loader */
  onFinished?: () => void;
}

export function SwarmLoader({ size = 64, label = 'Loading', progress, art, palette: given, failed = false, ready = false, stalled = false, shedSeq = 0, taskKey = '', variant = TIGHT, className = '', fx, onFinished }: SwarmLoaderProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [gen, setGen] = useState(0); // only bumped when WebGL could not start (a fresh canvas for the vector renderer), before the first paint
  const [artPal, setPalette] = useState<string[]>(() => cachedPalette(art) ?? DEFAULT_PALETTE);
  const palette = given && given.length ? given : artPal;
  const state: LoaderState = failed ? 'failed' : ready ? 'ready' : 'run';
  const input = useRef<SwarmInput>({ progress: null, state: 'run', stalled: false, palette, shedSeq, taskKey, motion: 'full' });
  input.current = { ...input.current, progress: progress ?? null, state, stalled, palette, shedSeq, taskKey };
  const state0 = useRef(state);
  state0.current = state;
  const fxAtMount = useRef(fx !== undefined);
  // the fx code is its own chunk: loaders that never pass `fx` never download it. An fx loader draws nothing until the chunk is in (one request, first use only).
  const [fxMod, setFxMod] = useState<FxMod | null>(null);
  useEffect(() => {
    if (fxAtMount.current) void import('./swarmFx').then(setFxMod);
  }, []);
  const fxRef = useRef<FxInput | undefined>(fx);
  fxRef.current = fx;
  const finishedRef = useRef(onFinished);
  finishedRef.current = onFinished;
  const cssSize = useRef(size);
  cssSize.current = size;
  const variantRef = useRef(variant);
  variantRef.current = variant;

  useEffect(() => {
    if (!art) return;
    let live = true;
    void paletteFor(art).then((p) => live && p && setPalette(p));
    return () => {
      live = false;
    };
  }, [art]);

  const forceVec = useRef(false);
  useLayoutEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    if (fxAtMount.current && !fxMod) return;
    const lowAtMount = readProbe() === false;
    let r: SwarmRenderer | null = null;
    try {
      r = createRenderer(canvas, { gl: !forceVec.current, grid: lowAtMount ? 48 : 64, fs: fxMod?.FS_FX });
    } catch {
      r = null;
    }
    if (!r) {
      forceVec.current = true;
      setGen((g) => g + 1); // a canvas that tried WebGL cannot give a 2D context: one fresh canvas, once
      return;
    }
    const renderer = r;
    const snap0 = parked && performance.now() - parked.at < HANDOFF_MS ? parked.snap : undefined;
    const engine = fxMod ? new fxMod.SwarmEngineFx(snap0) : new SwarmEngine(snap0);
    parked = null;
    let lowQ = lowAtMount;
    let raf = 0;
    let last = 0;
    let stop = false;
    let slowChecked = false;
    const gaps: number[] = [];
    let lastSig = '';
    let lastPx = 0;
    let finishSent = false;
    const gov = createTvGovernor(readProbe, () => Math.max(screen.width, screen.height) * (window.devicePixelRatio || 1)); // TV cost cap (fx/tvBudget.ts)
    const pace = createTvPace(readProbe); // 60 drawings a second wherever the device can (fx/tvBudget.ts)
    let lastRaf = 0;
    const vis = watchOnScreen(canvas); // no drawing while hidden / off-screen

    const frame = (now: number) => {
      const e = env();
      const motion = e.fx === 'off' || (typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches && e.fx !== 'full') ? 'still' : 'full';
      const dt = last ? (now - last) / 1000 : 1 / 30;
      last = now;
      const inp = { ...input.current, motion } as SwarmInput;
      const P = engine.step(dt, fxMod ? { ...inp, ...fxRef.current } : inp);
      const dpr = gov.cap(swarmDpr({ dpr: window.devicePixelRatio || 1, probe: readProbe(), tv: e.tv, screenPx: Math.max(screen.width, screen.height) * (window.devicePixelRatio || 1), low: lowQ }), e.tv);
      const px = renderer.resize(cssSize.current, dpr);
      if (px !== lastPx) {
        lastPx = px;
        canvas.style.width = canvas.style.height = `${px / dpr}px`; // exactly one css pixel per px/dpr: no browser resampling
      }
      const sig = motion === 'still' ? `${P.p.toFixed(3)}|${P.known.toFixed(2)}|${P.ready.toFixed(2)}|${P.fail.toFixed(2)}|${P.stall.toFixed(2)}|${P.colors[0]!.join(',')}|${px}|${variantRef.current.id}${fxMod ? `|${(P as import('./swarmFx').SwarmParamsFx).ring.toFixed(2)}|${(P as import('./swarmFx').SwarmParamsFx).gl.toFixed(2)}` : ''}` : '';
      if (motion === 'full' || sig !== lastSig) {
        lastSig = sig;
        if (fxMod) {
          const Pf = P as import('./swarmFx').SwarmParamsFx;
          if (!finishSent && Pf.done && state0.current === 'ready' && Pf.finish !== 'drop') {
            finishSent = true;
            finishedRef.current?.();
          }
          renderer.draw(fxMod.composeBallsFx(variantRef.current, Pf, lowAtMount), P.colors, P.alpha * Pf.fxAlpha, fxMod.fxUniforms(Pf));
        } else renderer.draw(composeBalls(variantRef.current, P, lowAtMount), P.colors, P.alpha);
      }
    };

    // first frame now, in this task, so the canvas is never seen empty
    frame(performance.now());
    // Fast mode: the swarm holds still and the compositor turns its picture (styles/fast.css), so it is only looked at ten times a second, and drawn
    // again when the work has moved on. No oftener: while something loads, the page has better uses for the processor
    let pause = 0;
    const next = () => {
      if (env().fast) pause = window.setTimeout(() => (raf = requestAnimationFrame(tick)), 90);
      else raf = requestAnimationFrame(tick);
    };
    const tick = (now: number) => {
      if (stop) return;
      next();
      const e = env();
      if (e.fast) return void (vis.on() && frame(now));
      const paced = e.tv || e.fx === 'lite';
      const fps = lowQ ? 30 : paced ? pace.fps() : 60;
      const gapMs = 1000 / fps;
      if (!vis.on()) {
        last = 0; // resume with a normal first step, not one long one
        lastRaf = 0;
        return;
      }
      if (paced && lastRaf) pace.refresh(now - lastRaf);
      lastRaf = now;
      if (now - last < gapMs - 3) return;
      if (pace.held() && readProbe() === null) writeProbe(true);
      // (at 60 the pace above decides first: a device that can't hold 60 goes to 30, not straight to the low quality)
      if (!slowChecked && last && !(paced && fps === 60)) {
        gaps.push(now - last);
        if (gaps.length >= 60) {
          slowChecked = true;
          if (tooSlowFor(gaps, gapMs)) {
            writeProbe(false);
            lowQ = true; // same canvas, same renderer: a lower frame rate and DPR 1
          } else if (readProbe() !== true) writeProbe(true);
        }
      }
      if (last) gov.sample(now - last, gapMs, e.tv);
      frame(now);
    };
    next();
    return () => {
      stop = true;
      clearTimeout(pause);
      cancelAnimationFrame(raf);
      vis.stop();
      parked = { snap: engine.snapshot(), at: performance.now() };
      renderer.destroy();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the whole point: this runs once per canvas; every prop is read through refs
  }, [gen, fxMod]);

  return (
    <span className={`meta-loader swarm-loader ml-${state}${className ? ` ${className}` : ''}`} role="status" aria-label={label} data-state={state} style={{ ['--ml' as string]: `${size}px` }}>
      <canvas key={gen} ref={canvasRef} aria-hidden="true" />
    </span>
  );
}

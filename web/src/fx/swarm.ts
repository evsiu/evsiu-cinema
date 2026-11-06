// The swarm loader's engine. Pure TypeScript (no DOM), so the lab, the unit tests and the React component all run the same code.
//
// WHY THIS EXISTS (the flicker, docs/swarm-loader-2026-11-05.md): the old scenes were functions of (time, progress): `angle = t * w(p)`.
// Any change of progress changes w, and the angle jumps by t * dw (at t = 60 s a 0.05 change of w is a 3 rad jump), so every Prepare step
// made the blobs teleport. On top of that the palette snapped when the art arrived, `lowCost` and `size` re-ran the canvas effect (width
// reset = one blank frame, clock back to 0), unknown -> known progress started from a different radius, and the tier switch re-created the
// renderer. Here nothing is a function of raw input: the engine owns STATE and every input only moves a TARGET that the state eases to.
//   - phases (orbit angle, breath, ...) are INTEGRATED (phase += rate * dt), so a rate change bends the motion, it never moves a blob
//   - progress is eased and monotonic (it holds, it never goes back, except for a different task)
//   - colours live in OKLab and ease there; ready / failed / stalled are 0..1 amounts that ramp, never switches
//   - every output is Lipschitz in time (tests/unit/swarm-continuity.test.ts)
export type RGB = [number, number, number];
export type LoaderState = 'run' | 'ready' | 'failed';

export const clamp01 = (v: number) => (v < 0 ? 0 : v > 1 ? 1 : v);
export const sm = (x: number) => {
  const t = clamp01(x);
  return t * t * (3 - 2 * t);
};
export const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
const TAU = Math.PI * 2;

// ---- colour: OKLab so a blend between two palettes never passes through mud or flashes a brighter midpoint -----------------------------------

type Lab = [number, number, number];
const toLin = (v: number) => (v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4));
const fromLin = (v: number) => (v <= 0.0031308 ? v * 12.92 : 1.055 * Math.pow(v, 1 / 2.4) - 0.055);

export function rgbToLab(c: RGB): Lab {
  const r = toLin(c[0] / 255), g = toLin(c[1] / 255), b = toLin(c[2] / 255);
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  return [0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s, 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s, 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s];
}
export function labToRgb(L: Lab): RGB {
  const l = Math.pow(L[0] + 0.3963377774 * L[1] + 0.2158037573 * L[2], 3);
  const m = Math.pow(L[0] - 0.1055613458 * L[1] - 0.0638541728 * L[2], 3);
  const s = Math.pow(L[0] - 0.0894841775 * L[1] - 1.291485548 * L[2], 3);
  const ch = (v: number) => Math.round(255 * clamp01(fromLin(v)));
  return [ch(4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s), ch(-1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s), ch(-0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s)];
}
export const hexToRgb = (h: string): RGB => [parseInt(h.slice(1, 3), 16), parseInt(h.slice(3, 5), 16), parseInt(h.slice(5, 7), 16)];
export const DEFAULT_PALETTE = ['#6aa7ff', '#7bdcff', '#a98bff', '#d6e2ff'];
export const READY_PALETTE = ['#6fd49a', '#9af0c0', '#d4ffe6', '#ffffff'];
export const FAIL_PALETTE = ['#8d8296', '#a98c98', '#7a8296', '#c4b8be'];
const labs = (p: string[]): Lab[] => [0, 1, 2, 3].map((i) => rgbToLab(hexToRgb(p[i % p.length]!)));
const READY_LAB = labs(READY_PALETTE);
const FAIL_LAB = labs(FAIL_PALETTE);

// ---- stages ---------------------------------------------------------------------------------------------------------------------------------

export const STAGES = ['Resolving', 'Searching sources', 'Grabbing', 'Importing', 'Ready'] as const;
/** progress at which each stage begins (the last is Ready). The swarm turns progress into a stage float with this, so structure and caption agree. */
export const STAGE_AT = [0, 0.1, 0.3, 0.65, 1];
export function stageOf(p: number): number {
  const q = clamp01(p);
  for (let i = 0; i < 4; i++) if (q <= STAGE_AT[i + 1]!) return i + (q - STAGE_AT[i]!) / (STAGE_AT[i + 1]! - STAGE_AT[i]!);
  return 4;
}

// ---- the state ------------------------------------------------------------------------------------------------------------------------------

export interface SwarmInput {
  /** real progress 0..1, or null when it is not known (the swarm then idles: breathes and orbits at its widest, implying no end) */
  progress: number | null;
  state: LoaderState;
  /** nothing has moved for a while: the swarm slows and dims a little (the caller shows the text hint) */
  stalled: boolean;
  /** 4 hex colours (art palette); changing it is a glide in OKLab, never a swap */
  palette: string[];
  /** bump to shed droplets (a retry happened) */
  shedSeq: number;
  /** a different task (another title): progress may start over */
  taskKey: string;
  /** 'still': reduced motion. The loops ease to a stop (phases freeze); progress and colour still glide, as fades are allowed */
  motion: 'full' | 'still';
}

export const IDLE_INPUT: SwarmInput = { progress: null, state: 'run', stalled: false, palette: DEFAULT_PALETTE, shedSeq: 0, taskKey: '', motion: 'full' };

/** everything a scene may read; all continuous in time */
export interface SwarmParams {
  /** clock, seconds since the loader started (survives hand-off) */
  t: number;
  /** shown progress 0..1: eased, monotonic */
  p: number;
  /** 0 = progress unknown (idle), 1 = known; eased, so unknown -> known is a glide */
  known: number;
  /** progress as a stage float 0..4 (0 resolving .. 4 ready) */
  stage: number;
  /** orbit phases (rad), integrated */
  a: number;
  a2: number;
  /** a steady phase (cycles, rate independent of progress: for loops whose cadence must not change when progress does), integrated */
  c: number;
  /** breath phase (rad), integrated */
  b: number;
  /** 0..1 finish morph (merge), and its pop envelope */
  ready: number;
  pop: number;
  fail: number;
  stall: number;
  /** seconds since the last stage change / retry (capped), envelopes for scenes that react to them */
  kickAge: number;
  shedAge: number;
  /** the four current colours, linear in OKLab already mixed for ready / failed / stalled, as sRGB 0..255 */
  colors: RGB[];
  /** overall opacity (dimmer when stalled or failed) */
  alpha: number;
  /** the finish has fully played (the caller may unmount) */
  done: boolean;
}

export interface SwarmSnapshot {
  t: number; mo: number; p: number; pTarget: number; known: number; a: number; a2: number; c: number; b: number; readyLin: number; readyAge: number; failLin: number; stallLin: number;
  kickAge: number; shedAge: number; shedSeq: number; stageFloor: number; taskKey: string; lab: Lab[]; fresh: boolean;
}

export class SwarmEngine {
  private s: SwarmSnapshot;
  constructor(snap?: SwarmSnapshot) {
    this.s = snap ? { ...snap, lab: snap.lab.map((l) => [...l] as Lab) } : { t: 0, mo: 1, p: 0, pTarget: 0, known: 0, a: 0.7, a2: 2.1, c: 0, b: 0, readyLin: 0, readyAge: 0, failLin: 0, stallLin: 0, kickAge: 9, shedAge: 9, shedSeq: 0, stageFloor: 0, taskKey: '', lab: labs(DEFAULT_PALETTE), fresh: true };
  }
  snapshot(): SwarmSnapshot {
    return { ...this.s, lab: this.s.lab.map((l) => [...l] as Lab) };
  }

  step(dtIn: number, inp: SwarmInput): SwarmParams {
    const s = this.s;
    const dt = Math.min(0.1, Math.max(0, dtIn)); // a hitch (hidden tab) may not teleport anything
    const k1 = (tau: number) => 1 - Math.exp(-dt / tau);
    s.mo += ((inp.motion === 'still' ? 0 : 1) - s.mo) * k1(0.4);
    // a first frame takes the palette as given, so art that was cached does not glide from blue
    if (s.fresh) {
      s.lab = labs(inp.palette);
      s.taskKey = inp.taskKey;
      s.shedSeq = inp.shedSeq;
      s.fresh = false;
    }
    // a different task may start over (the only way progress goes down, and then it glides)
    let allowDown = false;
    if (inp.taskKey !== s.taskKey) {
      s.taskKey = inp.taskKey;
      s.pTarget = 0; // (ready / failed amounts are NOT reset: they ramp down by themselves, so a finished swarm relaxes instead of popping)
      s.stageFloor = 0;
      allowDown = true;
    }
    // progress: a target that only rises, eased, rate limited
    const want = inp.state === 'ready' ? 1 : inp.progress == null ? s.pTarget : clamp01(inp.progress);
    s.pTarget = allowDown ? want : Math.max(s.pTarget, want);
    const tau = inp.state === 'ready' ? 0.3 : 1.2;
    let dp = (s.pTarget - s.p) * k1(tau);
    dp = Math.max(-0.25 * dt, Math.min(0.25 * dt, dp));
    s.p += dp;
    s.known += ((inp.progress != null || inp.state === 'ready' ? 1 : 0) - s.known) * k1(0.8);
    // stage change -> a kick envelope for scenes that react
    const floor = Math.min(4, Math.floor(stageOf(s.pTarget) + 1e-6));
    if (floor > s.stageFloor) s.kickAge = 0;
    s.stageFloor = floor;
    s.kickAge = Math.min(9, s.kickAge + dt);
    if (inp.shedSeq !== s.shedSeq) {
      s.shedSeq = inp.shedSeq;
      s.shedAge = 0;
    }
    s.shedAge = Math.min(9, s.shedAge + dt);
    // linear integrators for the finish / failure / stall amounts, shaped by sm() on the way out
    const ramp = (v: number, on: boolean, secs: number) => Math.max(0, Math.min(1, v + (on ? dt : -dt) / secs));
    s.readyLin = ramp(s.readyLin, inp.state === 'ready', 1.0);
    s.readyAge = inp.state === 'ready' ? s.readyAge + dt : 0;
    s.failLin = ramp(s.failLin, inp.state === 'failed', 0.9);
    s.stallLin = ramp(s.stallLin, inp.stalled && inp.state === 'run', 1.6);
    const ready = sm(s.readyLin);
    const fail = sm(s.failLin);
    const stall = sm(s.stallLin);
    // phases: rates change, positions never jump
    const calm = (1 - 0.62 * stall) * (1 - 0.75 * ready) * (1 - 0.6 * fail);
    const w = (1.05 + 1.6 * s.p * s.p) * calm;
    s.a += w * s.mo * dt;
    s.a2 -= w * 0.63 * s.mo * dt;
    s.c += 0.17 * s.mo * dt;
    s.b += (TAU / 3.4) * (1 + 0.8 * s.p) * (1 - 0.5 * stall) * s.mo * dt;
    s.t += dt;
    // colours: each channel eases toward the art palette
    const target = labs(inp.palette);
    const ck = k1(0.55);
    for (let i = 0; i < 4; i++) for (let j = 0; j < 3; j++) s.lab[i]![j] += (target[i]![j]! - s.lab[i]![j]!) * ck;
    const colors: RGB[] = s.lab.map((l, i) => {
      let c: Lab = [...l] as Lab;
      c = [lerp(c[0], READY_LAB[i]![0], ready), lerp(c[1], READY_LAB[i]![1], ready), lerp(c[2], READY_LAB[i]![2], ready)];
      c = [lerp(c[0], FAIL_LAB[i]![0], fail), lerp(c[1], FAIL_LAB[i]![1], fail), lerp(c[2], FAIL_LAB[i]![2], fail)];
      c = [c[0] - 0.05 * stall, c[1] * (1 - 0.3 * stall), c[2] * (1 - 0.3 * stall)];
      return labToRgb(c);
    });
    const popT = (s.readyAge - 0.45) / 0.8;
    return {
      t: s.t, p: s.p, known: s.known, stage: stageOf(s.p), a: s.a, a2: s.a2, c: s.c, b: s.b, ready, pop: popT > 0 && popT < 1 ? Math.sin(Math.PI * popT) * (1 - 0.3 * popT) : 0, fail, stall,
      kickAge: s.kickAge, shedAge: s.shedAge, colors, alpha: 1 - 0.28 * stall - 0.36 * fail, done: s.readyAge > 1.7 && ready >= 1,
    };
  }
}

// ---- the 'Prepare' mapping: real server steps -> progress ----------------------------------------------------------------------------------

/** where each real Prepare step sits on the 0..1 swarm (mid-window of its stage, so a step is never read as the next stage) */
export const STEP_PROGRESS: Record<string, number> = { requested: 0.05, searching: 0.2, found: 0.45, mounted: 0.78, library: 0.9, ready: 1, failed: 0 };

/**
 * Progress for the Prepare screen: the step the server reports; while a source is loading (`found`) real measured bytes fill the
 * window up to the next step; otherwise what this step has taken against what it usually takes here (typicalSec, measured history) may
 * creep up to 60% of the way to the next step, never further. No guesses beyond those two; nothing when neither is known.
 */
export function prepareProgress(o: { step: string; measuredFraction?: number; stepElapsedSec?: number; typicalSec?: number }): number {
  const base = STEP_PROGRESS[o.step] ?? 0;
  if (o.step === 'ready') return 1;
  const order = ['requested', 'searching', 'found', 'mounted', 'library', 'ready'];
  const nextKey = order[order.indexOf(o.step) + 1];
  const next = nextKey ? STEP_PROGRESS[nextKey]! : base;
  const room = next - base;
  if (o.step === 'found' && o.measuredFraction !== undefined) return base + room * 0.9 * clamp01(o.measuredFraction);
  if (o.stepElapsedSec !== undefined && o.typicalSec && o.typicalSec > 0) return base + room * 0.6 * Math.min(1, o.stepElapsedSec / o.typicalSec);
  return base;
}

/** device pixel ratio for the loader: full device resolution, capped at 2 (3 only on a large TV once the GPU probe passed) */
export function swarmDpr(o: { dpr: number; probe: boolean | null; tv: boolean; screenPx: number; low: boolean }): number {
  if (o.low) return 1;
  const cap = o.tv && o.probe === true && o.screenPx >= 2500 ? 3 : 2;
  return Math.max(1, Math.min(cap, o.dpr || 1));
}

/**
 * The honest pipeline model (shared/prepare-progress.ts) works in 8 work stages weighted by seconds; the swarm shows 4 stage groups
 * (STAGE_AT). This maps the model's monotonic fraction onto the swarm so that the structure and the stage caption agree: the model's own
 * boundaries (cumulative weights) land exactly on the swarm's stage boundaries. Piecewise linear and increasing, so it keeps the model's
 * monotonic, never-backwards guarantee.
 */
export function swarmProgressFrom(fraction: number, sec: { request: number; adding: number; searching: number; chosen: number; fetching: number; importing: number; library: number; verifying: number }): number {
  const total = sec.request + sec.adding + sec.searching + sec.chosen + sec.fetching + sec.importing + sec.library + sec.verifying || 1;
  const b1 = (sec.request + sec.adding) / total;
  const b2 = b1 + sec.searching / total;
  const b3 = b2 + (sec.chosen + sec.fetching) / total;
  const f = clamp01(fraction);
  const edges = [0, b1, b2, b3, 1];
  for (let g = 0; g < 4; g++) if (f <= edges[g + 1]! || g === 3) return STAGE_AT[g]! + (STAGE_AT[g + 1]! - STAGE_AT[g]!) * clamp01((f - edges[g]!) / Math.max(1e-6, edges[g + 1]! - edges[g]!));
  return 1;
}

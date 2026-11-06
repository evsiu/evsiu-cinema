// OPT-IN effects for the swarm loader (docs/swarm-fx-2026-11-05.md): error suite, stage colour, finish effects, livelier gradient.
// Nothing here runs unless a loader asks for it: the default SwarmEngine / composeBalls / shader are untouched, and SwarmEngineFx with no fx
// input returns exactly the base engine's output (tests/unit/swarm-fx.test.ts). Same rules as the engine: every extra output is a smooth
// function of time (targets move, state eases), the number of balls is fixed per instance (20 when fx is on, padded with r = 0).
import { clamp01, labToRgb, lerp, rgbToLab, hexToRgb, sm, SwarmEngine, type RGB, type SwarmInput, type SwarmParams } from './swarm';
import { composeBalls, MAX_BALLS, type Ball, type SwarmVariant } from './swarmScenes';
import type { FxUniforms } from './swarmRender';

type Lab = [number, number, number];
export type ErrKind = 'source' | 'nofound' | 'offline' | 'disk' | 'timeout' | 'cancelled' | 'fatal' | 'warn';
export type FinishId = 'drop' | 'check' | 'checkin' | 'smile' | 'play' | 'splitplay' | 'iris' | 'ring' | 'ripple' | 'splash' | 'pulse';
export type StageColor = 'fixed' | 'hybrid';

export interface FxInput {
  /** persistent error level 0..1 (target; eased). With `errKind` it decides the look. 0 = none */
  err?: number;
  errKind?: ErrKind;
  /** bump = one transient flash (a source failed, the pipeline moves on). Does not stop or move anything */
  errSeq?: number;
  stageColor?: StageColor;
  finish?: FinishId;
  /** 0..1 livelier gradient (flowing palette, rim light, inner glow) */
  lively?: number;
  /** hue drift in OKLab, degrees (the whole palette slowly swings +- this much) */
  hueDrift?: number;
  /** 0..1 colour wave travelling along the orbit (per-blob palette position) */
  wave?: number;
  /** 0..1 anchor the gradient to progress (the swarm's tone moves along the palette as work advances) */
  anchor?: number;
  /** spike count / 2 (default 6 = 12 spikes); fewer reads better at small sizes. Constant per instance. */
  spikes?: number;
}
export type SwarmInputFx = SwarmInput & FxInput;
export interface FxParams {
  spike: number; sp1: number; sp2: number; live: number; ph: number; ring: number;
  loose: number; flat: number; wave: number; bias: number; fin: number; hand: number; finish: FinishId; fxAlpha: number;
}
export type SwarmParamsFx = SwarmParams & FxParams;

// ---- palettes ----------------------------------------------------------------------------------------------------------------------------
const L4 = (p: string[]): Lab[] => p.map((h) => rgbToLab(hexToRgb(h)));
const RED_HOT = L4(['#ff5a4a', '#ff8a5c', '#ff4f6a', '#ffd0c0']);
const RED_MUTED = L4(['#b0525a', '#c0645e', '#a4546a', '#d49c9c']);
const AMBER = L4(['#d9a24a', '#e8b860', '#c98a4a', '#f0d9a8']);
const GREY = L4(['#7f8aa0', '#93a0b4', '#6f7a92', '#c4ccd8']);
/** fixed semantic stage palettes: resolve, search, grab, import, verify, ready. Chosen to stay apart under deutan/protan (blue, sky, amber, pink, teal, green differ in lightness or in the blue-yellow axis) */
export const STAGE_PALETTES = [
  ['#9aa4ff', '#b4bcff', '#8590f0', '#e0e4ff'],
  ['#4fc3f7', '#7fd8ff', '#3aa6e0', '#d4f1ff'],
  ['#ffc24d', '#ffd985', '#f0a030', '#fff0cc'],
  ['#e88fd0', '#f5b0e3', '#d070b8', '#fbdcf2'],
  ['#5fd6c4', '#8ff0e0', '#3bbfae', '#d6fff8'],
  ['#6fd49a', '#9af0c0', '#d4ffe6', '#ffffff'],
];
const STAGE_LAB = STAGE_PALETTES.map(L4);
/** swarm stage float (0..4) of each palette: ready comes at 4, verify between import and ready */
const STAGE_POS = [0, 1, 2, 3, 3.7, 4];

/** OKLab <-> polar (L, C, hue radians). Stage colours are mixed in polar form: a straight OKLab mix between complementary hues (blue -> amber) passes through grey, polar mixing keeps the chroma. */
const toLch = (c: Lab): Lab => [c[0], Math.hypot(c[1], c[2]), Math.atan2(c[2], c[1])];
const fromLch = (c: Lab): Lab => [c[0], c[1] * Math.cos(c[2]), c[1] * Math.sin(c[2])];
const wrap = (d: number) => Math.atan2(Math.sin(d), Math.cos(d)); // (-pi, pi]

function stagePal(stage: number, art: Lab[], mode: StageColor): string[] {
  let i = 0;
  while (i < 4 && stage > STAGE_POS[i + 1]!) i++;
  const q = sm((stage - STAGE_POS[i]!) / (STAGE_POS[i + 1]! - STAGE_POS[i]!));
  const out: string[] = [];
  for (let k = 0; k < 4; k++) {
    // between two fixed stage colours: constant pair inside a segment, so the hue arc has a fixed direction (continuous)
    const a = toLch(STAGE_LAB[i]![k]!), b = toLch(STAGE_LAB[i + 1]![k]!);
    let c: Lab = [lerp(a[0], b[0], q), lerp(a[1], b[1], q), a[2] + wrap(b[2] - a[2]) * q];
    if (mode === 'hybrid') {
      // the art keeps its lightness and most of its chroma; its hue leans toward the stage hue by up to ~60 degrees (sin(delta): no cut when the two are opposite, where nothing shifts)
      const w = k < 2 ? 1 : 0.5;
      const A = toLch(art[k]!);
      c = [lerp(A[0], c[0], 0.3 * w), lerp(A[1], c[1], 0.25 * w), A[2] + ((Math.PI / 3) * Math.sin(c[2] - A[2])) * w];
    }
    const rgb = labToRgb(fromLch(c));
    out.push('#' + rgb.map((v) => v.toString(16).padStart(2, '0')).join(''));
  }
  return out;
}

// ---- error kinds: [spike, red, amber, grey, loose, flat, dim, slow] ---------------------------------------------------------------------
const KIND: Record<ErrKind, number[]> = {
  source: [1, 0.8, 0, 0, 0, 0, 0.08, 0],
  fatal: [1, 0.95, 0, 0, 0.08, 0, 0.3, 0.25],
  nofound: [0, 0, 0.75, 0.2, 0.55, 0, 0.1, 0.1],
  offline: [0, 0, 0, 0.85, 0.3, 0, 0.35, 0.5],
  disk: [0, 0, 0.8, 0, 0, 1, 0.1, 0.2],
  timeout: [0, 0, 0.55, 0.35, 0, 0.55, 0.25, 0.65],
  cancelled: [0, 0, 0, 0.65, 0.85, 0, 0.45, 0.4],
  warn: [0, 0, 0.8, 0, 0, 0, 0, 0],
};
const NK = 8;

// ---- finish shapes -------------------------------------------------------------------------------------------------------------------------
const pts = (poly: [number, number][], n: number): [number, number][] => {
  const seg: number[] = [];
  let tot = 0;
  for (let i = 0; i < poly.length - 1; i++) {
    const l = Math.hypot(poly[i + 1]![0] - poly[i]![0], poly[i + 1]![1] - poly[i]![1]);
    seg.push(l);
    tot += l;
  }
  const out: [number, number][] = [];
  for (let k = 0; k < n; k++) {
    let d = (n === 1 ? 0 : k / (n - 1)) * tot;
    let i = 0;
    while (i < seg.length - 1 && d > seg[i]!) d -= seg[i++]!;
    const u = seg[i]! > 0 ? d / seg[i]! : 0;
    out.push([lerp(poly[i]![0], poly[i + 1]![0], u), lerp(poly[i]![1], poly[i + 1]![1], u)]);
  }
  return out;
};
const CHECK: [number, number][] = [[-0.2, 0.0], [-0.07, 0.14], [0.22, -0.17]];
/** how long each finish takes after the merge (seconds), and how long it holds before the hand-off */
export const FINISH_T: Record<FinishId, [number, number]> = { drop: [0, 0], check: [0.9, 0.9], checkin: [0.8, 1.0], smile: [0.9, 0.9], play: [0.9, 0.8], splitplay: [1.3, 0.7], iris: [1.7, 0.0], ring: [1.6, 0.0], ripple: [1.4, 0.3], splash: [1.0, 0.3], pulse: [1.2, 0.3] };
const HAND_T = 0.8;

const padTo = (balls: Ball[], n: number): Ball[] => {
  const out = balls.slice(0, n);
  while (out.length < n) out.push({ x: 0, y: 0, r: 0, c: 0 });
  return out;
};

function shapeTargets(id: FinishId, n: number): { x: number; y: number; r: number; u: number }[] | null {
  if (id === 'check') return pts(CHECK, n).map(([x, y], i) => ({ x, y, r: 0.034, u: i / (n - 1) }));
  if (id === 'smile') {
    const out: { x: number; y: number; r: number; u: number }[] = [{ x: -0.12, y: -0.11, r: 0.052, u: 0 }, { x: 0.12, y: -0.11, r: 0.052, u: 0.1 }];
    for (let k = 0; k < n - 2; k++) {
      const a = lerp(0.35, Math.PI - 0.35, k / (n - 3));
      out.push({ x: Math.cos(a) * 0.19, y: 0.0 + Math.sin(a) * 0.17, r: 0.04, u: 0.2 + 0.8 * (k / (n - 3)) });
    }
    return out;
  }
  if (id === 'play' || id === 'splitplay') {
    const V: [number, number][] = [[-0.1, -0.18], [-0.1, 0.18], [0.19, 0]];
    const out: { x: number; y: number; r: number; u: number }[] = V.map(([x, y], i) => ({ x, y, r: 0.062, u: i * 0.1 }));
    for (let e = 0; e < 3; e++) for (const t of [1 / 3, 2 / 3]) out.push({ x: lerp(V[e]![0], V[(e + 1) % 3]![0], t), y: lerp(V[e]![1], V[(e + 1) % 3]![1], t), r: 0.06, u: 0.3 });
    const cx = (V[0]![0] + V[1]![0] + V[2]![0]) / 3;
    for (let k = out.length; k < n; k++) out.push({ x: lerp(cx, V[k % 3]![0], 0.3), y: lerp(0, V[k % 3]![1], 0.3), r: 0.06, u: 0.3 });
    return out.slice(0, n);
  }
  return null;
}

/** the balls for a variant plus the fx layers (scale-down for spikes, loose / flat, finish shapes, hand-off). Always MAX_BALLS long. */
export function composeBallsFx(v: SwarmVariant, P: SwarmParamsFx, low = false): Ball[] {
  let balls = padTo(composeBalls(v, P, low), MAX_BALLS);
  // loose: the swarm opens out and drifts; flat: it squashes toward the floor like a full container; spike headroom: shrinks a little so spikes stay inside the canvas
  if (P.loose > 0 || P.flat > 0 || P.spike > 0) {
    const k = 1 - 0.14 * P.spike;
    balls = balls.map((b) => {
      const sx = (1 + 0.5 * P.loose) * k, sy = (1 + 0.5 * P.loose - 0.45 * P.flat) * k;
      const dy = 0.06 * P.flat;
      return { x: b.x * sx, y: b.y * sy + dy, r: b.r * k * (1 - 0.1 * P.loose + 0.12 * P.flat), c: b.c, x2: b.x2 == null ? undefined : b.x2 * sx, y2: b.y2 == null ? undefined : b.y2! * sy + dy };
    });
  }
  if (P.wave > 0.001) balls = balls.map((b, i) => (i < 12 && b.x2 == null ? { ...b, c: Math.max(0, Math.min(3, b.c + 1.1 * P.wave * Math.sin(Math.atan2(b.y, b.x) * 1 - P.ph * 1.6))) } : b));
  const F = P.fin;
  if (P.finish !== 'drop' && P.ready > 0.999 && (F > 0 || P.hand > 0)) {
    const id = P.finish;
    // 12 scene balls (9 + 3 shed): the 8 spare slots are for extra marks (check-in, ripple, splash)
    const tg = shapeTargets(id, 12);
    if (tg) {
      const mid = id === 'splitplay' ? sm(F * 2) : 0;
      const fin = id === 'splitplay' ? sm(F * 2 - 1) : sm(F);
      balls = balls.map((b, i) => {
        if (i >= 12) return b;
        const T = tg[i]!;
        const q = id === 'check' ? sm((F - 0.5 * T.u) / 0.5) : id === 'smile' ? sm((F - 0.5 * T.u) / 0.5) : fin;
        let x = lerp(b.x, T.x, q), y = lerp(b.y, T.y, q);
        if (id === 'splitplay') {
          const V: [number, number][] = [[-0.1, -0.18], [-0.1, 0.18], [0.19, 0]];
          const cx = lerp(b.x, V[i % 3]![0] * 0.9, mid), cy = lerp(b.y, V[i % 3]![1] * 0.9, mid);
          x = lerp(cx, T.x, fin);
          y = lerp(cy, T.y, fin);
        }
        const r0 = id === 'splitplay' ? lerp(b.r, 0.07, mid) : b.r;
        return { x, y, r: lerp(r0, T.r, id === 'splitplay' ? fin : q), c: lerp(b.c, 0, q), x2: undefined, y2: undefined };
      });
    } else if (id === 'checkin') {
      const T = pts(CHECK, 8);
      for (let k = 0; k < 8; k++) {
        const q = sm((F - 0.45 * (k / 7)) / 0.55);
        balls[12 + k] = { x: T[k]![0] * 0.9, y: T[k]![1] * 0.9, r: 0.058 * q, c: 3 };
      }
      balls = balls.map((b, i) => (i < 12 ? { ...b, r: b.r * (1 + 0.1 * sm(F)) } : b));
    } else if (id === 'iris' || id === 'ring') {
      // iris: the blob grows into a disc; ring: it opens into an expanding ring (the hole is the reveal). 20 balls = 20 chords of the ring.
      const n = MAX_BALLS;
      const e = sm(F);
      const R = lerp(0.0, 0.78, e);
      if (id === 'iris') {
        balls = balls.map((b, i) => ({ x: b.x * (1 - e), y: b.y * (1 - e), r: i === 0 ? lerp(b.r, 0.8, e) : b.r * (1 - e), c: b.c }));
      } else {
        const a0 = P.a * 0.3;
        const ringPt = (i: number): [number, number] => [Math.cos(a0 + (i * Math.PI * 2) / n) * R, Math.sin(a0 + (i * Math.PI * 2) / n) * R];
        balls = balls.map((b, i) => {
          const [x, y] = ringPt(i), [x2, y2] = ringPt(i + 1);
          const rr = lerp(b.r, 0.034, sm(F * 1.6));
          return { x: lerp(b.x, x, e), y: lerp(b.y, y, e), r: rr, c: b.c, x2: e > 0.001 ? lerp(b.x, x2, e) : undefined, y2: e > 0.001 ? lerp(b.y, y2, e) : undefined };
        });
      }
    } else if (id === 'ripple' || id === 'splash') {
      const u = clamp01(F);
      for (let k = 0; k < 8; k++) {
        const a = (k * Math.PI * 2) / 8 + 0.4;
        const e = Math.sin(Math.PI * u);
        const d = id === 'ripple' ? lerp(0.22, 0.47, u) : 0.1 + 0.34 * Math.sin(Math.PI * 0.5 * u);
        const r = id === 'ripple' ? 0.03 * e : 0.05 * e * (1 - 0.5 * u);
        balls[12 + k] = { x: Math.cos(a) * d, y: Math.sin(a) * d + (id === 'splash' ? 0.25 * u * u * u : 0), r, c: 0 };
      }
    } else if (id === 'pulse') {
      const bump = Math.sin(Math.PI * clamp01(F * 2)) * 0.18 + Math.sin(Math.PI * clamp01(F * 2 - 0.9)) * 0.1;
      balls = balls.map((b) => ({ ...b, r: b.r * (1 + bump) }));
    }
    if (P.hand > 0 && id !== 'iris') {
      const h = P.hand;
      balls = balls.map((b) => ({ x: b.x * (1 + 0.7 * h), y: b.y * (1 + 0.7 * h), r: b.r * (1 + 0.7 * h), c: b.c, x2: b.x2 == null ? undefined : b.x2 * (1 + 0.7 * h), y2: b.y2 == null ? undefined : b.y2 * (1 + 0.7 * h) }));
    }
  }
  return balls;
}

// ---- the engine ----------------------------------------------------------------------------------------------------------------------------

export class SwarmEngineFx extends SwarmEngine {
  private kv = new Array<number>(NK).fill(0);
  private fl = 0;
  private flT = 0;
  private wear = 0;
  private seq = 0;
  private seqInit = false;
  private ph = 0;
  private sph1 = 0;
  private sph2 = 0;
  private live = 0;
  private drift = 0;
  private wv = 0;
  private anc = 0;
  private spk = 0;
  private ring = 0;
  private lastStage = 0;
  private fAge = 0;
  private lastArt: Lab[] | null = null;
  private artKey = '';

  step(dtIn: number, inp0: SwarmInputFx): SwarmParamsFx {
    const dt = Math.min(0.1, Math.max(0, dtIn));
    const k1 = (tau: number) => 1 - Math.exp(-dt / tau);
    let inp: SwarmInputFx = inp0;
    // stage colour: the palette the engine glides to is the stage's palette (the engine itself eases it in OKLab)
    if (inp0.stageColor) {
      const key = inp0.palette.join();
      if (key !== this.artKey) {
        this.artKey = key;
        this.lastArt = L4(inp0.palette);
      }
      const art = this.lastArt!;
      inp = { ...inp0, palette: stagePal(this.lastStage, art, inp0.stageColor) };
    }
    // error state
    const kind = inp.errKind ?? 'source';
    const tgt = KIND[kind];
    const lvl = clamp01(inp.err ?? 0);
    const still = inp.motion === 'still';
    for (let i = 0; i < NK; i++) this.kv[i]! += (tgt[i]! * lvl - this.kv[i]!) * k1(this.kv[i]! < tgt[i]! * lvl ? 0.7 : 1.0);
    if (!this.seqInit) {
      this.seq = inp.errSeq ?? 0;
      this.seqInit = true;
    }
    if ((inp.errSeq ?? 0) !== this.seq) {
      this.seq = inp.errSeq ?? 0;
      this.flT = 1;
      this.wear = Math.min(1, this.wear + 0.2);
    }
    this.flT *= Math.exp(-dt / (0.55 + 0.5 * this.wear));
    this.wear *= Math.exp(-dt / 25);
    this.fl += (this.flT - this.fl) * k1(0.36);
    const slow = this.kv[7]!;
    const P = super.step(dt * (1 - 0.55 * slow), inp) as SwarmParamsFx;
    // gradient phases and spike phases are integrated (rates change, positions never jump)
    this.live += ((inp.lively ?? 0) - this.live) * k1(0.8);
    this.drift += ((inp.hueDrift ?? 0) - this.drift) * k1(0.8);
    this.wv += ((inp.wave ?? 0) - this.wv) * k1(0.8);
    this.anc += ((inp.anchor ?? 0) - this.anc) * k1(0.8);
    const mo = still ? 0 : 1;
    this.ph += 0.55 * dt * mo;
    this.sph1 += (0.9 + 0.5 * this.fl) * dt * mo;
    this.sph2 -= 0.6 * dt * mo;
    // spikes: persistent + flash, none under reduced motion (a static outline ring takes over)
    const want = clamp01(this.kv[0]! + this.fl * (0.9 + 0.1 * this.wear));
    this.spk += ((still ? 0 : want) - this.spk) * k1(0.2);
    this.ring += ((still ? clamp01(this.kv[0]! + this.fl * 0.8) : 0) - this.ring) * k1(0.4);
    // colour: flush toward red (hot for a flash, muted when it persists), amber, grey
    const hot = Math.min(0.88, this.fl * (0.95 + 0.3 * this.wear));
    const colors: RGB[] = P.colors.map((c, i) => {
      let L = rgbToLab(c);
      const mix = (T: Lab, a: number) => {
        if (a > 0) L = [lerp(L[0], T[0], a), lerp(L[1], T[1], a), lerp(L[2], T[2], a)];
      };
      mix(RED_MUTED[i]!, this.kv[1]! * 0.95);
      mix(RED_HOT[i]!, hot);
      mix(AMBER[i]!, this.kv[2]! * 0.75);
      mix(GREY[i]!, this.kv[3]! * 0.8);
      if (this.drift > 0.01) {
        const th = ((this.drift * Math.PI) / 180) * Math.sin(this.ph * 0.45);
        L = [L[0], L[1] * Math.cos(th) - L[2] * Math.sin(th), L[1] * Math.sin(th) + L[2] * Math.cos(th)];
      }
      return labToRgb(L);
    });
    // finish
    const fid: FinishId = inp.finish ?? 'drop';
    const [dur, hold] = FINISH_T[fid];
    const rAge = this.fAge;
    this.fAge = P.ready > 0 && inp.state === 'ready' ? this.fAge + dt : 0;
    const fin = fid === 'drop' ? 0 : sm((rAge - 1.0) / Math.max(0.01, dur));
    const hand = fid === 'drop' ? 0 : sm((rAge - 1.0 - dur - hold) / HAND_T);
    const handIris = fid === 'iris' || fid === 'ring' ? sm((rAge - 1.0 - dur * 0.85) / 0.5) : hand;
    const done = fid === 'drop' ? P.done : rAge > 1.0 + dur + hold + HAND_T + 0.1;
    const fxAlpha = fid === 'iris' || fid === 'ring' ? 1 - handIris : 1 - hand;
    const alphaDim = 1 - 0.25 * this.kv[6]!;
    this.lastStage = P.stage;
    return Object.assign(P, {
      colors, alpha: P.alpha * alphaDim, done,
      spike: this.spk, sp1: this.sph1, sp2: this.sph2, live: this.live, ph: this.ph, ring: this.ring, loose: this.kv[4]!, flat: this.kv[5]!, wave: this.wv * (1 - P.ready), bias: (clamp01(P.p) - 0.5) * 2 * this.anc,
      fin, hand: fid === 'iris' || fid === 'ring' ? handIris : hand, finish: fid, fxAlpha,
    });
  }
}

/** shader uniforms for a frame */
export function fxUniforms(P: SwarmParamsFx, spikes = 6): FxUniforms {
  return { live: P.live, ph: P.ph, spike: P.spike, n: spikes, s1: P.sp1, s2: P.sp2, ring: P.ring, bias: P.bias };
}

// ---- the fragment shader with the fx layers (WebGL1). The default shader in swarmRender.ts is NOT changed. ---------------------------------
export const FS_FX = `#ifdef GL_FRAGMENT_PRECISION_HIGH
precision highp float;
#else
precision mediump float;
#endif
#define N ${MAX_BALLS}
uniform vec4 uA[N];
uniform vec4 uB[N];
uniform vec3 uP0;uniform vec3 uP1;uniform vec3 uP2;uniform vec3 uP3;
uniform float uAlpha;
uniform float uPx;
uniform vec4 uL;
uniform vec4 uS;
uniform vec4 uM;
varying vec2 vUv;
vec3 pal(float c){return uP0*max(0.0,1.0-abs(c))+uP1*max(0.0,1.0-abs(c-1.0))+uP2*max(0.0,1.0-abs(c-2.0))+uP3*max(0.0,1.0-abs(c-3.0));}
void main(){
  float s=0.0;vec3 col=vec3(0.0);vec2 g=vec2(0.0);
  for(int i=0;i<N;i++){
    vec4 a=uA[i];
    if(a.z<=0.0005)continue;
    vec2 p=vUv-a.xy;
    vec2 sg=uB[i].xy-a.xy;
    float L=dot(sg,sg);
    if(L>0.00000001){float u=clamp(dot(p,sg)/L,0.0,1.0);p-=u*sg;}
    float d2=dot(p,p)+0.0001;
    float v=a.z*a.z/d2;
    s+=v;
    g+=(-2.0*v/d2)*p;
    col+=pal(a.w)*v;
  }
  if(s<0.001){gl_FragColor=vec4(0.0);return;}
  float rr=length(vUv);
  float s0=s;
  if(uL.z>0.001){
    float th=atan(-g.y,-g.x);
    float tri=1.0-abs(sin(uL.w*th+uS.x));
    float hgt=0.62+0.38*sin((uL.w-1.0)*th+uS.y);
    float sp=pow(tri,4.0)*hgt;
    float fall=(1.0-smoothstep(1.3,3.0,s))*(1.0-smoothstep(0.36,0.47,rr))*smoothstep(4.0,9.0,length(g));
    s*=1.0+uL.z*2.6*sp*fall;
  }
  float gl=length(g)+0.0001;
  float aa=clamp(((s-1.0)/gl)/uPx*0.9+0.5,0.0,1.0)*uAlpha;
  vec3 base=col/s0;
  vec3 oc=base;
  if(uL.x>0.001){
    float ph=uL.y;
    vec2 d1=vec2(cos(ph*0.21),sin(ph*0.21));
    float f=1.5+1.5*sin(dot(vUv,d1)*6.0+ph*0.9+0.7*sin(dot(vUv,vec2(-d1.y,d1.x))*5.0-ph*0.6));
    float depth=clamp(0.5*log(s0),0.0,1.0);
    float rim=exp(-max(s-1.0,0.0)*2.5);
    vec2 n=-g/gl;
    vec3 irid=pal(1.5+1.5*sin(atan(n.y,n.x)+ph*0.5));
    float spec=pow(max(dot(n,vec2(-0.55,-0.83)),0.0),10.0);
    oc=mix(base,pal(clamp(f+uS.w*1.5,0.0,3.0)),0.5*uL.x*uM.x);
    oc=mix(oc,irid,0.35*rim*uL.x*uM.y);
    oc+=uL.x*(0.12*depth*uM.z*(vec3(1.0)-oc)+0.35*spec*rim*uM.w);
  }
  float ra=0.0;
  if(uS.z>0.001){ra=clamp(1.5-abs((s-0.46)/gl)/uPx,0.0,1.0)*uS.z*0.8*uAlpha;}
  float A=max(aa,ra);
  gl_FragColor=vec4(oc*A,A);
}`;

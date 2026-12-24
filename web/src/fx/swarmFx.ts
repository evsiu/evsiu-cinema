// OPT-IN effects for the swarm loader (docs/notes/swarm-fx-2026-11-05.md): error suite, stage colour, finish effects, livelier gradient.
// Nothing here runs unless a loader asks for it: the default SwarmEngine / composeBalls / shader are untouched, and SwarmEngineFx with no fx
// input returns exactly the base engine's output (tests/unit/swarm-fx.test.ts). Same rules as the engine: every extra output is a smooth
// function of time (targets move, state eases), the number of balls is fixed per instance (20 when fx is on, padded with r = 0).
import { clamp01, labToRgb, lerp, rgbToLab, hexToRgb, sm, SwarmEngine, type RGB, type SwarmInput, type SwarmParams } from './swarm';
import { composeBalls, MAX_BALLS, type Ball, type SwarmVariant } from './swarmScenes';
import type { FxUniforms } from './swarmRender';

type Lab = [number, number, number];
export type ErrKind = 'source' | 'nofound' | 'offline' | 'disk' | 'timeout' | 'cancelled' | 'fatal' | 'warn';
/** 'drop' (or undefined) = today's merge. Any other id is a form in FORMS (production: check, play, window; the lab registers more via swarmForms.ts) */
export type FinishId = string;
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
  /** id of a glyph from FORMS the whole swarm flows into (an icon, a code): the orbit speeds up, the blobs stream into it, and back out when it is cleared */
  glyph?: string;
}
export type SwarmInputFx = SwarmInput & FxInput;
export interface FxParams {
  live: number; ph: number; ring: number;
  loose: number; flat: number; wave: number; bias: number; fin: number; hand: number; finish: FinishId; fxAlpha: number;
  /** seconds since ready began (the form timeline) */
  fage: number;
  glyph: string;
  gl: number;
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

// ---- error kinds: [ring (reduced motion), red, amber, grey, loose, flat, dim, slow] ---------------------------------------------------------------------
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

// ---- forms: the swarm becomes the shape DIRECTLY (no intermediate circle) ------------------------------------------------------------------
// When the work is done the orbit speeds up (engine, below) and every blob glides from its own orbit position to a target element of the
// form: ball_i = lerp(orbit_i, element_i, q_i) with q_i staggered along the form so the shape streams in. The generic "merge to one drop"
// of the base composeBalls is bypassed for forms (ready = 0 is passed down), the colours still glide to the ready palette by themselves.
export interface El { x: number; y: number; r: number; x2?: number; y2?: number; c?: number; u?: number }
export interface Form {
  /** seconds the shape takes to form, how long it holds, how long the hand-off takes */
  dur: number; hold: number; handT: number;
  /** 1: the loader fades out during the hand-off; 0: the form leaves by itself (window, curtain) */
  fade: number;
  /** scale-up during the hand-off */
  grow: number;
  /** targets for 1..20 balls at formed amount F (0..1) and hand-off amount H (0..1). Balls beyond the list shrink into it. */
  fn: (F: number, H: number, P: SwarmParamsFx) => El[];
}
export const FORMS: Record<string, Form> = {};
/** the whole finish runs this much faster than its forms are written (3.65 s): the title is ready, nobody should wait for the tick. About 1.6 s, while the
 *  player's own start already runs (Player.tsx `early`) */
export const FINISH_SPEED = 2.25;
export const FORM_LEAD = 0.35; // the orbit speeds up for this long before the first blob leaves it
const TAU = Math.PI * 2;
/** n points evenly spaced along a polyline */
export const polyPts = (poly: [number, number][], n: number): [number, number][] => {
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
FORMS.check = {
  dur: 1.5, hold: 0.9, handT: 0.8, fade: 1, grow: 0.7,
  fn: (_F, _H, P) => {
    const els: El[] = polyPts(CHECK, 12).map(([x, y], i) => ({ x, y, r: 0.034, u: i / 11 }));
    // a glint runs once along the finished tick
    const g = sm((P.fage - FORM_LEAD - 1.5 - 0.1) / 0.8);
    const [gx, gy] = polyPts(CHECK, 41)[Math.round(g * 40)]!;
    els.push({ x: gx, y: gy, r: 0.05 * Math.sin(Math.PI * g), c: 3, u: 1 });
    return els;
  },
};
/** the slim outline triangle ('play-sharp' of the lab): three capsules, each shortened at both ends so the corners stay sharp */
const TRI: [number, number][] = [[-0.12, -0.2], [-0.12, 0.2], [0.2, 0]];
FORMS.play = {
  dur: 1.5, hold: 0.8, handT: 0.8, fade: 1, grow: 0.7,
  fn: () =>
    TRI.map((a, i): El => {
      const b = TRI[(i + 1) % 3]!, dx = b[0] - a[0], dy = b[1] - a[1], L = Math.hypot(dx, dy), cut = 0.03;
      return { x: a[0] + (dx / L) * cut, y: a[1] + (dy / L) * cut, x2: b[0] - (dx / L) * cut, y2: b[1] - (dy / L) * cut, r: 0.026, u: i * 0.1 };
    }),
};
/** ring that opens to a window: 20 capsules on a rounded rectangle that grows past the frame (the reveal) */
FORMS.window = {
  dur: 1.5, hold: 0.0, handT: 0.9, fade: 0, grow: 0,
  fn: (F, H) => {
    const a = lerp(0.12, 0.34, sm(F)) + 0.9 * H, b = lerp(0.12, 0.19, sm(F)) + 0.55 * H;
    const pt = (i: number): [number, number] => {
      const t = (i * TAU) / 20 + 0.0;
      const c = Math.cos(t), s = Math.sin(t);
      return [a * Math.sign(c) * Math.pow(Math.abs(c), 0.35), b * Math.sign(s) * Math.pow(Math.abs(s), 0.35)];
    };
    const out: El[] = [];
    for (let i = 0; i < 20; i++) {
      const [x, y] = pt(i), [x2, y2] = pt(i + 1);
      out.push({ x, y, x2, y2, r: 0.026, u: i / 20 });
    }
    return out;
  },
};

function assign(balls: Ball[], els: El[], F: number, form: Form, H: number): Ball[] {
  const n = els.length;
  const out: Ball[] = [];
  for (let i = 0; i < balls.length; i++) {
    const b = balls[i]!;
    const T = i < n ? els[i]! : els[i % n]!;
    const u = i < n ? (T.u ?? i / 19) : i / 19;
    const q = sm((F * 1.3 - 0.5 * u) / 0.55);
    const own = i < n;
    const x = lerp(b.x, T.x, q), y = lerp(b.y, T.y, q);
    const r = lerp(b.r, own ? T.r : 0, q);
    const c = lerp(b.c, own ? T.c ?? 0 : 0, q);
    const sx = form.grow ? 1 + form.grow * H : 1;
    const ball: Ball = { x: x * sx, y: y * sx, r: r * sx, c };
    if (own && T.x2 != null) {
      ball.x2 = lerp(b.x, T.x2, q) * sx;
      ball.y2 = lerp(b.y, T.y2!, q) * sx;
    }
    out.push(ball);
  }
  return out;
}

const padTo = (balls: Ball[], n: number): Ball[] => {
  const out = balls.slice(0, n);
  while (out.length < n) out.push({ x: 0, y: 0, r: 0, c: 0 });
  return out;
};


/** the balls for a variant plus the fx layers (loose / flat, forms). Always MAX_BALLS long. */
export function composeBallsFx(v: SwarmVariant, P: SwarmParamsFx, low = false): Ball[] {
  const form = FORMS[P.finish];
  const forming = !!form && P.ready > 0;
  let balls = padTo(composeBalls(v, forming ? { ...P, ready: 0, pop: 0 } : P, low), MAX_BALLS);
  // loose: the swarm opens out; flat: squashes toward the floor
  if (P.loose > 0 || P.flat > 0) {
    const k = 1;
    balls = balls.map((b) => {
      const sx = (1 + 0.5 * P.loose) * k, sy = (1 + 0.5 * P.loose - 0.45 * P.flat) * k;
      const dy = 0.06 * P.flat;
      return { x: b.x * sx, y: b.y * sy + dy, r: b.r * (1 - 0.1 * P.loose + 0.12 * P.flat), c: b.c, x2: b.x2 == null ? undefined : b.x2 * sx, y2: b.y2 == null ? undefined : b.y2! * sy + dy };
    });
  }
  if (P.wave > 0.001) balls = balls.map((b, i) => (i < 12 && b.x2 == null ? { ...b, c: Math.max(0, Math.min(3, b.c + 1.1 * P.wave * Math.sin(Math.atan2(b.y, b.x) * 1 - P.ph * 1.6))) } : b));
  if (forming && (P.fin > 0 || P.hand > 0)) balls = assign(balls, form!.fn(P.fin, P.hand, P), P.fin, form!, P.hand);
  else if (!forming && P.glyph && P.gl > 0.0005 && FORMS[P.glyph]) balls = assign(balls, FORMS[P.glyph]!.fn(P.gl, 0, P), P.gl, FORMS[P.glyph]!, 0);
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
  private live = 0;
  private drift = 0;
  private wv = 0;
  private anc = 0;
  private ring = 0;
  private ax = 0;
  private g1 = 0;
  private g2 = 0;
  private gId = '';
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
    // gradient phases are integrated (rates change, positions never jump)
    this.live += ((inp.lively ?? 0) - this.live) * k1(0.8);
    this.drift += ((inp.hueDrift ?? 0) - this.drift) * k1(0.8);
    this.wv += ((inp.wave ?? 0) - this.wv) * k1(0.8);
    this.anc += ((inp.anchor ?? 0) - this.anc) * k1(0.8);
    const mo = still ? 0 : 1;
    this.ph += 0.55 * dt * mo;
    // a persistent error reads from the colour and the glyph the app asks for; under reduced motion an outline ring adds a motion-free cue
    this.ring += ((still ? clamp01(this.kv[0]! + this.fl * 0.8) : 0) - this.ring) * k1(0.4);
    // colour: flush toward red (hot for a flash, muted when it persists), amber, grey
    const hot = Math.min(0.88, this.fl * (0.95 + 0.3 * this.wear));
    const colors: RGB[] = P.colors.map((c, i) => {
      let L = rgbToLab(c);
      const mix = (T: Lab, a2: number) => {
        if (a2 > 0) L = [lerp(L[0], T[0], a2), lerp(L[1], T[1], a2), lerp(L[2], T[2], a2)];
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
    // glyph: latched id; a change glides out first, then in (no pop); two eased stages keep the speed of the blobs bounded
    const gw = inp.glyph && FORMS[inp.glyph] ? inp.glyph : '';
    if (gw !== this.gId && this.g2 < 0.002 && this.g1 < 0.004) this.gId = gw;
    const gt = gw && gw === this.gId ? 1 : 0;
    this.g1 += (gt - this.g1) * k1(0.4);
    this.g2 += (this.g1 - this.g2) * k1(0.3);
    // finish: a form. The orbit SPEEDS UP while the work completes (an extra integrated rate on top of the engine's own), then the blobs stream into the shape
    const fid: FinishId = inp.finish ?? 'drop';
    const form = FORMS[fid];
    const rAge = this.fAge;
    this.fAge = P.ready > 0 && inp.state === 'ready' ? this.fAge + dt * FINISH_SPEED : 0;
    let fin = 0, hand = 0, done = P.done, fxAlpha = 1, boost = 0;
    if (form) {
      boost = 4.2 * sm(rAge / 0.7);
      fin = sm((rAge - FORM_LEAD) / form.dur);
      hand = sm((rAge - FORM_LEAD - form.dur - form.hold) / form.handT);
      done = rAge > FORM_LEAD + form.dur + form.hold + form.handT + 0.1;
      fxAlpha = 1 - hand * form.fade;
    }
    this.ax += Math.max(boost, 3.2 * this.g2) * dt * mo;
    if (this.ax > 0) {
      P.a += this.ax;
      P.a2 -= 0.63 * this.ax;
    }
    const alphaDim = 1 - 0.25 * this.kv[6]!;
    this.lastStage = P.stage;
    return Object.assign(P, {
      colors, alpha: P.alpha * alphaDim, done,
      live: this.live, ph: this.ph, ring: this.ring, loose: this.kv[4]!, flat: this.kv[5]!, wave: this.wv * (1 - P.ready), bias: (clamp01(P.p) - 0.5) * 2 * this.anc,
      fin, hand, finish: fid, fxAlpha, fage: rAge, glyph: this.gId, gl: this.g2,
    });
  }
}

/** shader uniforms for a frame */
export function fxUniforms(P: SwarmParamsFx): FxUniforms {
  return { live: P.live, ph: P.ph, ring: P.ring, bias: P.bias };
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
uniform vec2 uL;
uniform vec2 uS;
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
  float gl=length(g)+0.0001;
  vec2 G=g;
  float aa=clamp(((s-1.0)/gl)/uPx*0.9+0.5,0.0,1.0)*uAlpha;
  vec3 base=col/s0;
  vec3 oc=base;
  if(uL.x>0.001){
    float ph=uL.y;
    vec2 d1=vec2(cos(ph*0.21),sin(ph*0.21));
    float f=1.5+1.5*sin(dot(vUv,d1)*6.0+ph*0.9+0.7*sin(dot(vUv,vec2(-d1.y,d1.x))*5.0-ph*0.6));
    float depth=clamp(0.5*log(s0),0.0,1.0);
    float rim=exp(-max(s-1.0,0.0)*2.5);
    vec2 n=-G/gl;
    vec3 irid=pal(1.5+1.5*sin(atan(n.y,n.x)+ph*0.5));
    float spec=pow(max(dot(n,vec2(-0.55,-0.83)),0.0),10.0);
    oc=mix(base,pal(clamp(f+uS.y*1.5,0.0,3.0)),0.5*uL.x*uM.x);
    oc=mix(oc,irid,0.35*rim*uL.x*uM.y);
    oc+=uL.x*(0.12*depth*uM.z*(vec3(1.0)-oc)+0.35*spec*rim*uM.w);
  }
  float ra=0.0;
  if(uS.x>0.001){ra=clamp(1.5-abs((s-0.46)/gl)/uPx,0.0,1.0)*uS.x*0.8*uAlpha;}
  float A=max(aa,ra);
  gl_FragColor=vec4(oc*A,A);
}`;

// ---- production forms and glyphs (the approved subset of the lab: docs/notes/swarm-fx-integration-2026-11-06.md) -------------------------------------
// check2 = the tick as two capsules; the glyph set is pause, hourglass, exclamation, question, cross, block, clock, drive (+ wifi-off for >= 200 px with a caption).
// Glyphs are tuned against the real field (sum of r^2/d^2, iso 1), not as plain strokes: chained capsules add up, so outlines need thin strokes and trimmed joints.
// No padlock (its body and shackle fuse into a bell) and no digit codes (support-style heroes only, not used by the app yet).
const cap = (x: number, y: number, x2: number, y2: number, r: number, u = 0, c = 0): El => ({ x, y, x2, y2, r, u, c });
const dot = (x: number, y: number, r: number, u = 0, c = 0): El => ({ x, y, r, u, c });
const reg = (id: string, fn: Form['fn']) => {
  FORMS[id] = { dur: 1.5, hold: 0.9, handT: 0.8, fade: 1, grow: 0.6, fn };
};
// The shader sums r^2/d^2 per element, so where two capsules share an end the field doubles and the stroke bulges into a bead.
// pathCaps pulls every joint apart by about 2r (TRIM r from each side): the two rounded ends then add up to the stroke's own width.
const TRIM = 0.9;
const pathCaps = (pts: [number, number][], r: number, u: number, closed = false, c = 0): El[] => {
  const out: El[] = [];
  const n = closed ? pts.length : pts.length - 1;
  for (let i = 0; i < n; i++) {
    const [x, y] = pts[i]!, [x2, y2] = pts[(i + 1) % pts.length]!;
    const k = (r * TRIM) / Math.hypot(x2 - x, y2 - y), a = closed || i > 0 ? k : 0, b = closed || i < n - 1 ? k : 0;
    out.push(cap(x + (x2 - x) * a, y + (y2 - y) * a, x2 - (x2 - x) * b, y2 - (y2 - y) * b, r, u + i * 0.04, c));
  }
  return out;
};
/** an arc (angles in radians, y down) as n trimmed chords; a full turn closes on itself */
const arcCaps = (cx: number, cy: number, R: number, a0: number, a1: number, n: number, r: number, u: number, c = 0): El[] => {
  const full = Math.abs(a1 - a0) >= Math.PI * 2 - 1e-9;
  const pts: [number, number][] = [];
  for (let k = 0; k <= n - (full ? 1 : 0); k++) {
    const t = lerp(a0, a1, k / n);
    pts.push([cx + Math.cos(t) * R, cy + Math.sin(t) * R]);
  }
  return pathCaps(pts, r, u, full, c);
};
reg('check2', () => [cap(-0.2, 0.0, -0.07, 0.14, 0.042, 0), cap(-0.07, 0.14, 0.22, -0.17, 0.042, 0.5)]);
reg('g:pause', () => [cap(-0.1, -0.16, -0.1, 0.16, 0.052, 0), cap(0.1, -0.16, 0.1, 0.16, 0.052, 0.1)]);
reg('g:exclaim', () => [cap(0, -0.2, 0, 0.06, 0.042, 0), dot(0, 0.2, 0.052, 0.3)]);
reg('g:cross', () => [cap(-0.18, -0.18, 0.18, 0.18, 0.04, 0), cap(0.18, -0.18, -0.18, 0.18, 0.04, 0.2)]);
const PI = Math.PI;
// stroke weights: the single-stroke glyphs above use r 0.04-0.052; the outline glyphs use thinner strokes because their parts add up in the field
reg('g:hourglass', () => [cap(-0.14, -0.21, 0.14, -0.21, 0.024, 0), cap(-0.14, 0.21, 0.14, 0.21, 0.024, 0), ...[-1, 1].flatMap((sy) => [-1, 1].map((sx) => cap(sx * 0.0925, sy * 0.194, 0, 0, 0.0195, sy > 0 ? 0.4 : 0.2)))]);
reg('g:question', () => [...arcCaps(0, -0.1, 0.12, -PI * 0.97, PI * 0.5, 10, 0.028, 0), cap(0, 0.05, 0, 0.08, 0.03, 0.5), dot(0, 0.205, 0.041, 0.7)]);
// the error set: exclaim (failed), question (nothing found), cross (cancelled), block (refused), clock (timed out), drive (disk), wifi-off (offline)
reg('g:block', () => [...arcCaps(0, 0, 0.21, 0, PI * 2, 16, 0.0225, 0), cap(-0.13, 0.13, 0.13, -0.13, 0.024, 0.5, 3)]);
reg('g:clock', () => [...arcCaps(0, 0, 0.21, 0, PI * 2, 16, 0.0225, 0), cap(0, 0, 0, -0.13, 0.0225, 0.5), cap(0, 0, 0.09, 0.05, 0.0225, 0.6)]);
reg('g:drive', () => [...pathCaps([[-0.23, -0.11], [0.23, -0.11], [0.23, 0.13], [-0.23, 0.13]], 0.0225, 0, true), dot(0.13, 0.01, 0.0255, 0.5), cap(-0.14, 0.01, -0.01, 0.01, 0.018, 0.4)]);
// wi-fi off: the arcs stop short of the slash on both sides (the slash would otherwise web into them)
reg('g:wifioff', () => [
  dot(0, 0.13, 0.03, 0.1),
  ...arcCaps(0, 0.13, 0.15, -PI * 0.75, -PI * 0.67, 1, 0.021, 0.2), ...arcCaps(0, 0.13, 0.15, -PI * 0.31, -PI * 0.25, 1, 0.021, 0.25),
  ...arcCaps(0, 0.13, 0.29, -PI * 0.75, -PI * 0.7, 1, 0.021, 0.3), ...arcCaps(0, 0.13, 0.29, -PI * 0.57, -PI * 0.25, 5, 0.021, 0.35),
  cap(-0.22, -0.24, 0.22, 0.24, 0.019, 0.6, 3),
]);

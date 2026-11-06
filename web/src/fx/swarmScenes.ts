// Swarm variants: pure functions of the engine's SwarmParams (fx/swarm.ts) -> a FIXED-length list of balls (x, y, r in -0.5..0.5, y down,
// c a fractional palette index 0..3 that the renderer blends). Rules every scene follows so nothing can pop:
//   - the number of balls never changes (a hidden ball has r = 0); `low` is fixed per loader instance, never toggled live
//   - no floor()/if on progress: everything is a smooth function of p / stage / known / phases
//   - a blob never blends between two phases (those drift apart): each blob has ONE phase and only its radius / offset is blended
//   - unknown progress (known = 0) is an idle swarm at its widest that breathes and orbits; it never implies an end
// generic layers applied to every variant (composeBalls): retry droplets, the ready merge + pop, the failed droop.
import { clamp01, lerp, sm, type SwarmParams } from './swarm';

export interface Ball {
  x: number;
  y: number;
  r: number;
  /** palette position 0..3 (fractional = blended) */
  c: number;
  /** capsule end */
  x2?: number;
  y2?: number;
}

export interface SwarmVariant {
  id: string;
  name: string;
  blurb: string;
  /** how progress, stage and "unknown" read in this variant (shown in the lab and the doc) */
  reads: { progress: string; stage: string; idle: string };
  scene(P: SwarmParams, low: boolean): Ball[];
}

const TAU = Math.PI * 2;
const B = (x: number, y: number, r: number, c = 0): Ball => ({ x, y, r, c });
const C = (x: number, y: number, x2: number, y2: number, r: number, c = 0): Ball => ({ x, y, r, c, x2, y2 });
const pol = (a: number, d: number, cx = 0, cy = 0): [number, number] => [cx + Math.cos(a) * d, cy + Math.sin(a) * d];
const S = Math.sin;
/** linear-ish progress curve: honest (the swarm is about as tight as the work is done), with a hair of ease at both ends */
const ez = (p: number) => 0.85 * clamp01(p) + 0.15 * sm(p);

/** the swarm's radius: idle = `hi` with a breath, known = hi -> lo with progress (both blend by `known`, so unknown -> known is a glide) */
function rho(P: SwarmParams, hi: number, lo: number, breath = 0.028): number {
  const idle = hi + breath * S(P.b);
  const tight = lerp(hi, lo, ez(P.p)) + 0.008 * S(P.b);
  return lerp(idle, tight, P.known);
}

/** the shipped variant, a standalone export so a bundle that only uses it can drop the other 13 (they stay for the lab and the tests) */
export const TIGHT: SwarmVariant = {
  id: 'tight',
  name: 'Tightening swarm',
  blurb: 'Eight small blobs orbit a core. The orbit radius shrinks and the core grows with progress; blobs light up (take the main colour) as stages pass.',
  reads: { progress: 'orbit radius + core size', stage: 'how many blobs have lit up (about 2 per stage)', idle: 'wide orbit, slow breath' },
  scene: (P, low) => {
    const n = low ? 6 : 8;
    const R = rho(P, 0.29, 0.15);
    const out: Ball[] = [B(0, 0, lerp(0.075 + 0.01 * S(P.b * 1.3), 0.04 + 0.075 * ez(P.p), P.known), 0)];
    for (let i = 0; i < n; i++) {
      const g = i % 3;
      const lit = sm(P.stage * (n / 4) + 0.5 - i) * P.known;
      const [x, y] = pol(P.a * (1 + g * 0.14) + (i * TAU) / n, R * (0.78 + 0.22 * (g / 2)));
      out.push(B(x, y, 0.042 + 0.012 * lit, lerp(1 + g * 0.5, 0, lit)));
    }
    return out;
  },
};

const VARIANTS_LIST: SwarmVariant[] = [
  TIGHT,
  {
    id: 'stages',
    name: 'Stage swarm',
    blurb: 'One blob per stage (resolve, search, grab, import) orbits a core. As a stage completes its blob glides into the core and fuses; the others keep tightening.',
    reads: { progress: 'blobs left + core size', stage: 'blobs left = stages left; the active one swells', idle: 'four equal blobs, wide' },
    scene: (P) => {
      const R = rho(P, 0.3, 0.19);
      let core2 = 0.06 * 0.06;
      const blobs: Ball[] = [];
      for (let j = 0; j < 4; j++) {
        const m = sm((P.stage - j - 0.2) / 0.8) * P.known;
        const act = clamp01(1 - Math.abs(P.stage - j - 0.5)) * P.known;
        const [x, y] = pol(P.a + (j * TAU) / 4, R * (1 - m));
        const r = (0.074 + 0.012 * act * (0.6 + 0.4 * S(P.b * 2))) * (1 - 0.35 * m);
        core2 += m * 0.0058;
        blobs.push(B(x, y, r, lerp(1 + (j % 2) * 0.8, 0, m)));
      }
      return [B(0, 0, Math.sqrt(core2) + 0.012 * S(P.b * 1.3) * (1 - P.known * 0.5), 0), ...blobs];
    },
  },
  {
    id: 'front',
    name: 'Convergence front',
    blurb: 'Twelve blobs start on the rim. A front sweeps them one by one into a tight inner cluster, so the share of blobs inside is the share of work done.',
    reads: { progress: 'blobs inside / blobs total', stage: 'inner cluster grows in 4 beats', idle: 'a full rim ring, breathing' },
    scene: (P, low) => {
      const n = low ? 9 : 12;
      const u = ez(P.p) * (n + 2) * P.known;
      const R = rho(P, 0.3, 0.3, 0.03);
      const out: Ball[] = [];
      for (let i = 0; i < n; i++) {
        const q = sm((u - i) / 2); // a front two blobs wide: the sweep is a glide, not a snap
        const rIn = 0.04 + 0.035 * (i % 3);
        const [x, y] = pol(P.a + (i * TAU) / n + 0.5 * (i % 2) * q, lerp(R, rIn, q));
        out.push(B(x, y, lerp(0.05, 0.058, q), lerp(1 + (i % 3) * 0.5, 0, q)));
      }
      return out;
    },
  },
  {
    id: 'breath',
    name: 'Breathing swarm',
    blurb: 'Idle: the whole swarm breathes slowly and wide. As progress arrives the breathing shortens and the orbit tightens into a calm, dense knot.',
    reads: { progress: 'radius + calm (breath amplitude falls)', stage: 'breath rate rises each stage', idle: 'big slow breath, a wave around the ring' },
    scene: (P, low) => {
      const n = low ? 5 : 7;
      const amp = lerp(0.055, lerp(0.05, 0.01, ez(P.p)), P.known);
      const R0 = lerp(0.285, lerp(0.285, 0.15, ez(P.p)), P.known);
      const out: Ball[] = [B(0, 0, lerp(0.085, 0.05 + 0.06 * ez(P.p), P.known) * (1 + 0.06 * S(P.b)), 0)];
      for (let i = 0; i < n; i++) {
        const ph = P.b - i * 0.5;
        const [x, y] = pol(P.a + (i * TAU) / n, R0 + amp * S(ph));
        out.push(B(x, y, 0.054 + 0.008 * S(ph + 1), 1 + (i % 3) * 0.5));
      }
      return out;
    },
  },
  {
    id: 'twin',
    name: 'Two-swarm convergence',
    blurb: 'Two small swarms orbit each other at a distance. As the work completes they draw together and fuse into one swarm.',
    reads: { progress: 'distance between the two swarms', stage: 'each swarm’s core swells per stage', idle: 'two swarms at arm’s length, circling' },
    scene: (P, low) => {
      const n = low ? 3 : 4;
      const d = lerp(0.19 + 0.02 * S(P.b), lerp(0.2, 0.0, ez(P.p)), P.known);
      const rc = lerp(0.1, 0.058, ez(P.p) * P.known);
      const out: Ball[] = [];
      for (let k = 0; k < 2; k++) {
        const s = k === 0 ? 1 : -1;
        const [cx, cy] = pol(P.a * 0.35, s * d);
        out.push(B(cx, cy, 0.05 + 0.04 * ez(P.p) * P.known, k));
        for (let j = 0; j < n; j++) {
          const [x, y] = pol(P.a * 1.5 * s + (j * TAU) / n + k, rc, cx, cy);
          out.push(B(x, y, 0.044, k + 1 + (j % 2) * 0.5));
        }
      }
      return out;
    },
  },
  {
    id: 'comet',
    name: 'Comet swarm',
    blurb: 'A comet with a liquid tail spirals inward, a smaller one trails opposite. The tail lengthens with each stage; the spiral tightens with progress.',
    reads: { progress: 'spiral radius + head size', stage: 'tail length (about 1.4 blobs per stage)', idle: 'steady comet on a wide orbit' },
    scene: (P, low) => {
      const tail = low ? 6 : 9;
      const L = lerp(4.5, 3 + 1.4 * P.stage, P.known);
      const Rh = rho(P, 0.29, 0.13);
      const out: Ball[] = [];
      const comet = (off: number, scale: number, nt: number, c0: number) => {
        const [hx, hy] = pol(P.a + off, Rh * scale);
        out.push(B(hx, hy, scale * lerp(0.088, 0.092 + 0.04 * ez(P.p), P.known), c0));
        for (let k = 1; k <= nt; k++) {
          const [x, y] = pol(P.a + off - k * 0.33, Rh * scale + k * 0.011);
          out.push(B(x, y, scale * (0.082 * Math.pow(Math.max(0, 1 - k / (tail + 2)), 1.2) + 0.008) * sm(L - k + 1), c0 + 1 + (k % 3 === 0 ? 0.5 : 0)));
        }
      };
      comet(0, 1, tail, 0);
      comet(Math.PI, 0.62, Math.round(tail / 2), 1);
      return out;
    },
  },
  {
    id: 'core',
    name: 'Growing core',
    blurb: 'A core fills like a drop (its area is the progress); the satellites hug it, so the swarm tightens as the core swells.',
    reads: { progress: 'core AREA = progress; satellites hug it', stage: 'none beyond the fill (caption names it)', idle: 'small core, loose ring' },
    scene: (P, low) => {
      const n = low ? 6 : 8;
      const area = lerp(0.085 * 0.085, lerp(0.06 * 0.06, 0.19 * 0.19, ez(P.p)), P.known);
      const cr = Math.sqrt(area) * (1 + 0.04 * S(P.b * 1.3));
      const out: Ball[] = [B(0, 0, cr, 0)];
      const gap = lerp(0.18, lerp(0.19, 0.075, ez(P.p)), P.known);
      for (let i = 0; i < n; i++) {
        const [x, y] = pol(P.a * (1 + (i % 2) * 0.12) + (i * TAU) / n, cr + 0.06 + gap * 0.72 + 0.012 * S(P.b + i));
        out.push(B(x, y, 0.046, 1 + (i % 3) * 0.5));
      }
      return out;
    },
  },
  {
    id: 'clock',
    name: 'Elapsed-time ring',
    blurb: 'A small tightening swarm inside a rim bead that circles once a minute with a fading tail: motion that is also an honest elapsed-time clock.',
    reads: { progress: 'inner swarm radius + core', stage: 'inner blobs light up per stage', idle: 'inner swarm wide, rim bead still ticking' },
    scene: (P, low) => {
      const n = low ? 4 : 5;
      const R = rho(P, 0.2, 0.11, 0.02);
      const out: Ball[] = [B(0, 0, lerp(0.06, 0.04 + 0.1 * ez(P.p), P.known), 0)];
      for (let i = 0; i < n; i++) {
        const lit = sm(P.stage * (n / 4) + 0.5 - i) * P.known;
        const [x, y] = pol(P.a + (i * TAU) / n, R);
        out.push(B(x, y, 0.045 + 0.008 * lit, lerp(1.4, 0, lit)));
      }
      const head = -Math.PI / 2 + TAU * (P.t / 60);
      const tails = low ? 3 : 4;
      out.push(B(...pol(head, 0.34), 0.03, 1));
      for (let k = 1; k <= tails; k++) out.push(B(...pol(head - k * 0.17, 0.34), 0.026 * (1 - k / (tails + 1)) + 0.004, 3));
      return out;
    },
  },
  {
    id: 'stations',
    name: 'Stage stations',
    blurb: 'Five small beads sit on a rim, one per stage (the last is Ready); each swells and takes the main colour as its stage completes. A tightening swarm sits inside.',
    reads: { progress: 'inner swarm radius', stage: 'rim beads: the done ones are big and bright', idle: 'five equal beads, swarm wide' },
    scene: (P, low) => {
      const n = low ? 4 : 5;
      const R = rho(P, 0.2, 0.11, 0.02);
      const out: Ball[] = [B(0, 0, lerp(0.06, 0.04 + 0.1 * ez(P.p), P.known), 0)];
      for (let i = 0; i < n; i++) {
        const [x, y] = pol(P.a + (i * TAU) / n, R);
        out.push(B(x, y, 0.045, 1 + (i % 3) * 0.4));
      }
      for (let k = 0; k < 5; k++) {
        const done = sm(P.stage - k) * P.known;
        const act = clamp01(1 - Math.abs(P.stage - k - 0.5)) * P.known;
        const [x, y] = pol(-Math.PI / 2 + (k * TAU) / 5, 0.325);
        out.push(B(x, y, 0.026 + 0.02 * done + 0.007 * act * S(P.b * 2), lerp(3, 0, done)));
      }
      return out;
    },
  },
  {
    id: 'inflow',
    name: 'Inflow swarm',
    blurb: 'Droplets stream from the rim into a core that fills with progress while a few blobs orbit it. It looks like work arriving.',
    reads: { progress: 'core area + orbit tightness', stage: 'inflow speeds up with the swarm’s spin', idle: 'droplets drift in, core small' },
    scene: (P, low) => {
      const nd = low ? 4 : 6;
      const area = lerp(0.1 * 0.1, lerp(0.05 * 0.05, 0.18 * 0.18, ez(P.p)), P.known);
      const cr = Math.sqrt(area);
      const out: Ball[] = [B(0, 0, cr * (1 + 0.04 * S(P.b * 1.3)), 0)];
      for (let j = 0; j < nd; j++) {
        const u = (((P.c + j / nd) % 1) + 1) % 1;
        const [x, y] = pol((j * TAU) / nd + P.c * 0.7, lerp(0.33, cr * 0.7, Math.pow(u, 1.3)));
        out.push(B(x, y, 0.046 * Math.pow(Math.sin(Math.PI * u), 0.6), 1 + (j % 3) * 0.5));
      }
      const R = rho(P, 0.29, 0.13);
      for (let i = 0; i < 4; i++) out.push(B(...pol(P.a * (1 - 0.1 * (i % 2)) + (i * TAU) / 4, R), 0.048, 2 + (i % 2) * 0.6));
      return out;
    },
  },
  {
    id: 'galaxy',
    name: 'Spiral arms',
    blurb: 'Two spiral arms of blobs turn around a core. As progress rises the arms wind in tighter, like a galaxy collapsing into a star.',
    reads: { progress: 'arm pitch (how wound up)', stage: 'arm blobs brighten outward per stage', idle: 'open spiral, slow turn' },
    scene: (P, low) => {
      const k = low ? 4 : 5;
      const gap = lerp(0.052 + 0.004 * S(P.b), lerp(0.052, 0.024, ez(P.p)), P.known);
      const out: Ball[] = [B(0, 0, lerp(0.07, 0.055 + 0.07 * ez(P.p), P.known), 0)];
      for (let m = 0; m < 2; m++) {
        for (let i = 0; i < k; i++) {
          const lit = sm(P.stage * (k / 4) + 0.5 - i) * P.known;
          const [x, y] = pol(P.a + m * Math.PI + i * 0.7, 0.075 + i * gap);
          out.push(B(x, y, 0.056 - 0.0055 * i, lerp(1 + m * 0.7, 0, lit)));
        }
      }
      return out;
    },
  },
  {
    id: 'pulse',
    name: 'Stage-ping swarm',
    blurb: 'A tightening swarm that sends a ring of droplets outward from the core each time the work moves to the next stage: you see the step land.',
    reads: { progress: 'orbit radius + core', stage: 'a ping ring leaves the core at each stage change', idle: 'wide swarm, no pings (nothing to report)' },
    scene: (P, low) => {
      const n = low ? 5 : 7;
      const R = rho(P, 0.29, 0.15);
      const out: Ball[] = [B(0, 0, lerp(0.075, 0.04 + 0.13 * ez(P.p), P.known), 0)];
      for (let i = 0; i < n; i++) out.push(B(...pol(P.a * (1 + (i % 2) * 0.1) + (i * TAU) / n, R * (0.8 + 0.1 * (i % 3))), 0.05, 1 + (i % 3) * 0.5));
      const u = clamp01(P.kickAge / 1.6);
      for (let i = 0; i < 6; i++) out.push(B(...pol(P.a * 0.3 + (i * TAU) / 6, 0.07 + 0.27 * u), 0.034 * Math.sin(Math.PI * u), 3));
      return out;
    },
  },
  {
    id: 'shells',
    name: 'Collapsing shells',
    blurb: 'Three orbits (three blobs each) around a core. Each orbit collapses into the core as the stages complete, outermost first, so the swarm shrinks in three clear steps.',
    reads: { progress: 'shells left + core size', stage: 'one shell collapses per stage from Searching on', idle: 'three counter-rotating shells' },
    scene: (P) => {
      const base = [0.31, 0.22, 0.135];
      let core2 = 0.06 * 0.06;
      const blobs: Ball[] = [];
      for (let h = 0; h < 3; h++) {
        const c = sm(P.stage - (h + 1)) * P.known;
        const ph = h === 0 ? P.a : h === 1 ? P.a2 * 1.5 : P.a * 1.9;
        const R = lerp(base[h]! + 0.012 * S(P.b + h), lerp(base[h]!, base[h]! * 0.86, ez(P.p)), P.known) * (1 - c) + 0.03 * c;
        core2 += c * 0.0066;
        for (let i = 0; i < 3; i++) blobs.push(B(...pol(ph + (i * TAU) / 3 + h, R), 0.05 * (1 - 0.55 * c), lerp(1 + h * 0.6, 0, c)));
      }
      return [B(0, 0, Math.sqrt(core2), 0), ...blobs];
    },
  },
  {
    id: 'tether',
    name: 'Tethered swarm',
    blurb: 'Six blobs on goo tethers around a core. The tethers are long and thin when the work is young and shorten and thicken as it completes: you see the strain ease.',
    reads: { progress: 'tether length + thickness', stage: 'blobs take the main colour per stage', idle: 'long thin tethers, slow sway' },
    scene: (P, low) => {
      const n = low ? 4 : 6;
      const R = rho(P, 0.29, 0.15);
      const strain = clamp01((R - 0.1) / 0.19);
      const out: Ball[] = [B(0, 0, lerp(0.075, 0.04 + 0.11 * ez(P.p), P.known), 0)];
      for (let i = 0; i < n; i++) {
        const lit = sm(P.stage * (n / 4) + 0.5 - i) * P.known;
        const [x, y] = pol(P.a * (1 + (i % 2) * 0.08) + (i * TAU) / n, R * (0.88 + 0.12 * S(P.b + i)));
        out.push(B(x, y, 0.05, lerp(1 + (i % 3) * 0.5, 0, lit)));
        out.push(C(0, 0, x, y, 0.014 + 0.024 * (1 - strain), lerp(1, 0, lit)));
      }
      return out;
    },
  },
];

export const MAX_BALLS = 20;

/** the retry droplets every variant gets (3 balls, radius 0 until a retry bumps shedSeq) */
function shed(P: SwarmParams): Ball[] {
  const u = clamp01(P.shedAge / 1.9);
  const e = Math.sin(Math.PI * u);
  const out: Ball[] = [];
  for (let k = 0; k < 3; k++) {
    const [x, y] = pol(P.a * 0.5 + (k * TAU) / 3 + 0.4, 0.14 + 0.2 * e);
    out.push(B(x, y, 0.05 * e, 2 + k * 0.4));
  }
  return out;
}

/** the final balls for a variant: its scene + retry droplets, then the generic ready merge and failed droop */
export function composeBalls(v: SwarmVariant, P: SwarmParams, low = false): Ball[] {
  let balls = [...v.scene(P, low), ...shed(P)];
  if (balls.length > MAX_BALLS) balls = balls.slice(0, MAX_BALLS);
  if (P.ready > 0) {
    const m = P.ready;
    const total = Math.sqrt(balls.reduce((s, b) => s + b.r * b.r, 0)) || 0.1;
    const k = lerp(1, 0.2 / total, m) * (1 + 0.24 * P.pop);
    balls = balls.map((b) => ({ x: b.x * (1 - m), y: b.y * (1 - m), r: b.r * k, c: b.c, x2: b.x2 == null ? undefined : b.x2 * (1 - m), y2: b.y2 == null ? undefined : b.y2 * (1 - m) }));
  }
  if (P.fail > 0) {
    const f = P.fail;
    const n = balls.length;
    balls = balls.map((b, i) => {
      const [sx, sy] = pol(-Math.PI / 2 + (i * TAU) / n + 0.3, 0.25);
      const sag = (0.03 + 0.02 * S(P.t * 1.1 + i * 1.7)) * f;
      const nx = lerp(b.x, sx, f);
      const ny = lerp(b.y, sy, f) + sag;
      return { x: nx, y: ny, r: lerp(b.r, Math.min(b.r, 0.058), f), c: b.c, x2: b.x2 == null ? undefined : lerp(b.x2, nx, f), y2: b.y2 == null ? undefined : lerp(b.y2 ?? b.y, ny, f) };
    });
  }
  return balls;
}

export const VARIANTS = VARIANTS_LIST;
export const variantById = (id: string): SwarmVariant => VARIANTS.find((v) => v.id === id) ?? VARIANTS[0]!;
export const DEFAULT_VARIANT = 'tight';

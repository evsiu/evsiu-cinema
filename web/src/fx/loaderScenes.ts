// Loader scenes: every metaball loader concept as a pure function of (time, progress) -> a list of balls, plus ONE field renderer
// that turns balls into pixels (the same threshold look as before: soft anti-aliased edge, sharp at the loader's real pixel size).
// Pure and deterministic on purpose: the lab page, the unit tests and MetaCanvas all call the same functions, and a frame at any
// time can be rendered for a filmstrip.
//
// Coordinates are centred: x, y in -0.5..0.5, y down. The loader is masked to a circle (radius ~0.43 of the canvas), so every
// scene keeps its balls inside radius ~0.38 (a test renders them and checks no pixel reaches the mask edge).
// progress `p` is 0..1 or null (unknown -> a calm loop that implies no end). Any scene at p = 1 is a "full" configuration; the
// generic finale (`finaleBalls`) merges, pops and settles it, the generic failure (`failBalls`) separates and dims it.

export interface Ball {
  x: number;
  y: number;
  r: number;
  /** palette index 0..3 (main, cyan, violet, pale) */
  c: number;
  /** a capsule: the ball is stretched from (x, y) to (x2, y2) */
  x2?: number;
  y2?: number;
}

export type LoaderState = 'run' | 'ready' | 'failed';

export interface SceneCtx {
  t: number;
  p: number | null;
  /** slow device: fewer balls */
  low: boolean;
}

export interface Concept {
  id: string;
  name: string;
  blurb: string;
  /** most balls (capsules count double) a scene at full cost draws: the Fire TV cost driver */
  balls: number;
  scene(c: SceneCtx): Ball[];
}

const TAU = Math.PI * 2;
const cl = (v: number, a = 0, b = 1) => (v < a ? a : v > b ? b : v);
const sm = (x: number) => {
  const t = cl(x);
  return t * t * (3 - 2 * t);
};
const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
const fract = (v: number) => v - Math.floor(v);
const ball = (x: number, y: number, r: number, c = 0): Ball => ({ x, y, r, c });
const cap = (x: number, y: number, x2: number, y2: number, r: number, c = 0): Ball => ({ x, y, r, c, x2, y2 });
const polar = (a: number, d: number, cx = 0, cy = 0): [number, number] => [cx + Math.cos(a) * d, cy + Math.sin(a) * d];

/** a stack of horizontal liquid rows inside a circle of radius 0.36, surface at `lvl` (0 empty .. 1 full), tilted by `slosh` */
function liquid(lvl: number, slosh: number, c = 0): Ball[] {
  const out: Ball[] = [];
  const bottom = 0.3;
  const surface = bottom - 0.6 * cl(lvl, 0.06, 1);
  for (let y = surface, k = 0; y <= bottom + 0.001; y += 0.085, k++) {
    const yy = Math.min(y, bottom);
    const hc = Math.sqrt(Math.max(0, 0.37 * 0.37 - yy * yy)) - 0.075;
    const tilt = k === 0 ? slosh : slosh * 0.4;
    const cc = k === 0 ? 1 : k === 1 ? 0 : c;
    out.push(hc < 0.01 ? ball(0, yy, 0.075, cc) : cap(-hc, yy - tilt, hc, yy + tilt, 0.075, cc));
  }
  return out;
}

const scenes: Concept[] = [
  {
    id: 'binary',
    name: 'Binary merge',
    blurb: 'Two big blobs orbit each other; the orbit tightens and spins up with progress until they fuse.',
    balls: 4,
    scene: ({ t, p }) => {
      const q = p ?? 0;
      const d = p == null ? 0.2 + 0.035 * Math.sin(t * 0.9) : lerp(0.235, 0.02, sm(q));
      const a = t * (p == null ? 1.7 : 1.5 + 2.4 * q);
      const r = 0.118 + 0.03 * q;
      const [x, y] = polar(a, d);
      const [sx, sy] = polar(-a * 0.7 + 1, 0.3 - 0.1 * q);
      const [ux, uy] = polar(-a * 0.7 + 1 + Math.PI, 0.3 - 0.1 * q);
      return [ball(x, y, r, 0), ball(-x, -y, r, 1), ball(sx, sy, 0.04, 2), ball(ux, uy, 0.04, 3)];
    },
  },
  {
    id: 'vessel',
    name: 'Rising liquid',
    blurb: 'Liquid fills a round vessel from below; the surface sloshes and a drop lands every beat.',
    balls: 10,
    scene: ({ t, p }) => {
      const lvl = p == null ? 0.42 + 0.1 * Math.sin(t * 0.8) : 0.08 + 0.92 * p;
      const out = liquid(lvl, 0.03 * Math.sin(t * 2.4) + 0.012 * Math.sin(t * 5.1));
      const ph = fract(t / 1.5);
      const surface = 0.3 - 0.6 * lvl;
      const y = lerp(-0.34, surface - 0.02, ph * ph);
      if (lvl < 0.93) out.push(ball(0.04 * Math.sin(t * 0.7), y, 0.038 + 0.02 * (1 - ph), 1));
      return out;
    },
  },
  {
    id: 'pour',
    name: 'Pour into pool',
    blurb: 'A beaded stream pours from a source blob into a pool whose level rises with progress.',
    balls: 9,
    scene: ({ t, p }) => {
      const lvl = p == null ? 0.3 : 0.08 + 0.62 * p;
      const out = liquid(lvl, 0.02 * Math.sin(t * 2.6));
      const surface = 0.3 - 0.6 * lvl;
      const sway = 0.012 * Math.sin(t * 1.3);
      out.push(ball(0, -0.31, 0.075 + 0.01 * Math.sin(t * 3), 0));
      out.push(cap(sway, -0.3, 0, surface, 0.03, 1));
      for (let k = 0; k < 3; k++) {
        const ph = fract(t * 0.9 + k / 3);
        out.push(ball(sway * (1 - ph), lerp(-0.28, surface - 0.03, ph), 0.05, 2));
      }
      return out;
    },
  },
  {
    id: 'baton',
    name: 'Baton relay',
    blurb: 'A bigger blob is passed along a chain, stretching goo between hands; the chain closes up as progress rises.',
    balls: 7,
    scene: ({ t, p }) => {
      const n = 5;
      const q = p ?? 0;
      const gap = p == null ? 0.16 : lerp(0.16, 0.02, sm((q - 0.55) / 0.45));
      const x0 = (-gap * (n - 1)) / 2;
      const lit = p == null ? 0 : Math.floor(q * n);
      const u = p == null ? fract(t / 2.2) * (n - 1 + 0.6) : fract(t / 2.2) * (n - 1 + 0.6);
      const out: Ball[] = [];
      for (let i = 0; i < n; i++) out.push(ball(x0 + i * gap, 0, i < lit ? 0.085 : 0.062, i < lit ? 1 : 0));
      const pos = Math.min(u, n - 1);
      const base = Math.min(n - 2, Math.floor(pos));
      const f = sm(pos - base);
      const bx = x0 + (base + f) * gap;
      const grow = u > n - 1 ? 1 - sm((u - (n - 1)) / 0.6) : 1;
      const bump = 0.032 * Math.sin(f * Math.PI);
      out.push(ball(bx, -bump, 0.1 * grow + 0.02, 2));
      out.push(cap(x0 + base * gap, 0, bx, 0, 0.04 * grow, 2));
      return out;
    },
  },
  {
    id: 'sweep',
    name: 'Clock sweep',
    blurb: 'A liquid hand sweeps a ring; the swept arc stays filled so the ring itself is the progress.',
    balls: 13,
    scene: ({ t, p, low }) => {
      const R = 0.28;
      const a0 = -Math.PI / 2;
      const head = p == null ? a0 + t * 3.1 : a0 + TAU * Math.max(0.03, p);
      const out: Ball[] = [];
      const tail = low ? 6 : 8;
      if (p != null) {
        const segs = 12;
        const span = head - a0;
        for (let k = 0; k < segs; k++) {
          const s0 = a0 + (span * k) / segs;
          const s1 = a0 + (span * (k + 1)) / segs;
          const [x, y] = polar(s0, R);
          const [x2, y2] = polar(s1, R);
          if (span > 0.15) out.push(cap(x, y, x2, y2, 0.05, 0));
        }
      } else {
        for (let k = 1; k <= tail; k++) {
          const [x, y] = polar(head - k * 0.2, R);
          out.push(ball(x, y, 0.09 * Math.pow(1 - k / (tail + 1), 1.2), k % 3));
        }
      }
      const [hx, hy] = polar(head, R);
      out.push(ball(hx, hy, 0.1 + 0.012 * Math.sin(t * 6), 1));
      if (p != null) for (let k = 0; k < 8; k++) if (a0 + (TAU * (k + 0.5)) / 8 > head) out.push(ball(...polar(a0 + (TAU * (k + 0.5)) / 8, R), 0.02, 3));
      return out;
    },
  },
  {
    id: 'swarm',
    name: 'Tightening swarm',
    blurb: 'Eight small blobs orbit a core; the orbit radius shrinks and the core grows as progress rises.',
    balls: 9,
    scene: ({ t, p, low }) => {
      const n = low ? 6 : 8;
      const q = p ?? 0;
      const rho = p == null ? 0.25 + 0.04 * Math.sin(t * 0.8) : lerp(0.3, 0.05, sm(q));
      const w = p == null ? 1.4 : 1.1 + 2.6 * q * q;
      const out: Ball[] = [ball(0, 0, p == null ? 0.07 + 0.01 * Math.sin(t * 2) : 0.04 + 0.12 * sm(q), 0)];
      for (let i = 0; i < n; i++) {
        const o = rho * (0.72 + 0.28 * ((i % 3) / 2));
        const [x, y] = polar(t * w * (1 + (i % 3) * 0.14) + i * (TAU / n), o);
        out.push(ball(x, y, 0.055, 1 + (i % 3)));
      }
      return out;
    },
  },
  {
    id: 'steps',
    name: 'Four steps fuse',
    blurb: 'One blob per real step (resolve, grab, import, ready) rides in from the rim and fuses into the core as its step completes.',
    balls: 5,
    scene: ({ t, p }) => {
      const q = p == null ? 0 : p * 4;
      const done = Math.min(4, Math.floor(q));
      const f = q - Math.floor(q);
      const act = p == null ? Math.floor(t / 0.9) % 4 : Math.min(3, done);
      const out: Ball[] = [];
      const coreR = p == null ? 0.075 + 0.008 * Math.sin(t * 2.2) : 0.05 + 0.034 * (done + sm(f));
      out.push(ball(0, 0, coreR, 0));
      for (let k = 0; k < 4; k++) {
        const a = -Math.PI / 2 + k * (TAU / 4);
        if (p != null && k < done) continue;
        if (k === act) {
          const reach = p == null ? 0.07 * Math.sin(((t / 0.9) % 1) * Math.PI) : sm(f) * 0.17;
          const [x, y] = polar(a, 0.27 - reach);
          out.push(ball(x, y, 0.085, 1));
        } else {
          const [x, y] = polar(a, 0.27);
          out.push(ball(x, y, 0.04 + 0.006 * Math.sin(t * 2 + k), 3));
        }
      }
      return out;
    },
  },
  {
    id: 'core',
    name: 'Breathing core',
    blurb: 'A core breathes and sheds satellites that stretch away on a goo neck and are reabsorbed; they thin out as it nears done.',
    balls: 5,
    scene: ({ t, p }) => {
      const q = p ?? 0;
      const core = p == null ? 0.13 : 0.11 + 0.1 * sm(q);
      const out: Ball[] = [ball(0, 0, core * (1 + 0.07 * Math.sin(t * 2.1)), 0)];
      const reach = p == null ? 0.29 : lerp(0.3, 0.14, sm(q));
      for (let i = 0; i < 4; i++) {
        const ph = fract(t / 3.4 + i / 4);
        const out01 = Math.sin(Math.PI * ph);
        const d = core * 0.6 + (reach - core * 0.6) * sm(out01 * 1.2);
        const [x, y] = polar(t * 0.35 + i * (TAU / 4), d);
        out.push(ball(x, y, 0.062 * (0.6 + 0.4 * out01), 1 + (i % 2) * 1));
      }
      return out;
    },
  },
  {
    id: 'beads',
    name: 'Bead ring',
    blurb: 'Twelve beads on a circular track; lit beads bridge into an arc, the leading bead is biggest.',
    balls: 13,
    scene: ({ t, p, low }) => {
      const n = low ? 10 : 12;
      const R = 0.29;
      const out: Ball[] = [];
      const lit = p == null ? 0 : cl(p) * n;
      for (let i = 0; i < n; i++) {
        const a = -Math.PI / 2 + (i * TAU) / n;
        let w: number;
        let lead = false;
        if (p == null) {
          const head = (t * 2.2) % n;
          const dd = (head - i + n) % n;
          w = cl(1 - dd / 4.5);
          lead = dd < 1;
        } else {
          w = cl(lit - i);
          lead = i === Math.floor(lit) && lit < n;
        }
        const r = lerp(0.032, 0.078, sm(w)) * (lead ? 1.3 : 1);
        out.push(ball(...polar(a, R), r, lead ? 1 : w > 0.5 ? 0 : 3));
      }
      return out;
    },
  },
  {
    id: 'bar',
    name: 'Gooey bar',
    blurb: 'A horizontal liquid bar: the fill capsule grows with a bulb at its head; unknown progress slides and stretches.',
    balls: 9,
    scene: ({ t, p }) => {
      const L = 0.3;
      const out: Ball[] = [];
      const wob = (x: number) => 0.016 * Math.sin(x * 14 - t * 4);
      if (p == null) {
        const c = Math.sin(t * 1.6) * 0.17;
        const len = 0.07 + 0.07 * Math.abs(Math.cos(t * 1.6));
        out.push(cap(c - len, wob(c - len), c + len, wob(c + len), 0.065, 0));
        out.push(ball(c + len * Math.sign(Math.cos(t * 1.6)), 0, 0.085, 1));
      } else {
        const hx = -L + 2 * L * Math.max(0.02, p);
        out.push(cap(-L, 0, hx, wob(hx), 0.058, 0));
        out.push(ball(hx, wob(hx), 0.086 + 0.01 * Math.sin(t * 5), 1));
        if (p < 0.97) out.push(ball(Math.min(L, hx + 0.1 + 0.025 * Math.sin(t * 3)), 0, 0.034, 2));
        for (let k = 0; k <= 6; k++) {
          const x = -L + (2 * L * k) / 6;
          if (x > hx + 0.13) out.push(ball(x, 0, 0.02, 3));
        }
      }
      return out;
    },
  },
  {
    id: 'heart',
    name: 'Heartbeat',
    blurb: 'A core beats lub-dub and throws a ring of blobs outward each beat; the rhythm quickens as progress rises.',
    balls: 7,
    scene: ({ t, p }) => {
      const q = p ?? 0.25;
      const bpm = 50 + 50 * q;
      const u = fract((t * bpm) / 60);
      const g = (x: number, w: number) => Math.exp(-((x * x) / (w * w)));
      const pulse = g(u, 0.05) + 0.6 * g(u - 0.2, 0.05);
      const core = (0.1 + 0.07 * (p ?? 0.2)) * (1 + 0.3 * pulse);
      const out: Ball[] = [ball(0, 0, core, 0)];
      const k = sm(cl(u / 0.55)) * (1 - sm(cl((u - 0.5) / 0.5)));
      for (let i = 0; i < 6; i++) {
        const d = core * 0.9 + k * (0.3 - core * 0.9);
        out.push(ball(...polar(i * (TAU / 6) + 0.5, d), 0.05 * (0.5 + 0.5 * k) + 0.012, 1 + (i % 2)));
      }
      return out;
    },
  },
  {
    id: 'comet',
    name: 'Infinity comet',
    blurb: 'A comet with a liquid tail traces a figure-eight; the tail lengthens and the head swells as progress rises.',
    balls: 12,
    scene: ({ t, p, low }) => {
      const tau = t * 2.3;
      const q = p ?? 0.5;
      const at = (s: number): [number, number] => [0.29 * Math.sin(s), 0.17 * Math.sin(2 * s)];
      const n = Math.round((low ? 6 : 8) + (low ? 2 : 3) * q);
      const out: Ball[] = [];
      for (let k = n; k >= 1; k--) {
        const [x, y] = at(tau - k * 0.17);
        out.push(ball(x, y, 0.09 * Math.pow(1 - k / (n + 1), 1.4) + 0.012, 1 + (k % 3 === 0 ? 1 : 0)));
      }
      const [hx, hy] = at(tau);
      out.push(ball(hx, hy, 0.085 + 0.03 * q, 0));
      return out;
    },
  },
  {
    id: 'hourglass',
    name: 'Sand timer',
    blurb: 'Two chambers of liquid; the top one drains through a thin neck into the bottom one, then the timer flips.',
    balls: 6,
    scene: ({ t, p }) => {
      const cyc = 5.2;
      const u = fract(t / cyc);
      const q = p == null ? cl(u / 0.82) : p;
      const flip = p == null ? sm((u - 0.84) / 0.16) : 0;
      const rot = (x: number, y: number): [number, number] => {
        const a = Math.PI * flip;
        return [x * Math.cos(a) - y * Math.sin(a), x * Math.sin(a) + y * Math.cos(a)];
      };
      const rt = 0.19 * Math.sqrt(Math.max(0.03, 1 - q));
      const rb = 0.19 * Math.sqrt(Math.max(0.03, q));
      const out: Ball[] = [];
      const [tx, ty] = rot(0, -0.2);
      const [bx, by] = rot(0, 0.2);
      out.push(ball(tx, ty, rt, 0), ball(bx, by, rb, 1));
      if (q > 0.02 && q < 0.98 && flip === 0) {
        out.push(cap(0, -0.12, 0, 0.12, 0.022, 2));
        for (let k = 0; k < 2; k++) out.push(ball(0, lerp(-0.1, 0.12, fract(t * 1.3 + k / 2)), 0.03, 2));
      }
      return out;
    },
  },
  {
    id: 'drip',
    name: 'Drip counter',
    blurb: 'Drops form at the top and fall into four slots, one per real step; filled slots swell and bridge.',
    balls: 6,
    scene: ({ t, p }) => {
      const xs = [-0.195, -0.065, 0.065, 0.195];
      const q = p == null ? 0 : p * 4;
      const done = Math.min(4, Math.floor(q));
      const f = q - Math.floor(q);
      const cycle = 1.5;
      const ph = fract(t / cycle);
      const rr = Math.floor(t / cycle);
      const act = p == null ? rr % 4 : Math.min(3, done);
      const out: Ball[] = [];
      for (let k = 0; k < 4; k++) {
        const filled = p != null && k < done;
        const hit = k === act && ph > 0.82 ? Math.sin(((ph - 0.82) / 0.18) * Math.PI) * 0.012 : 0;
        const r = filled ? 0.064 : k === act && p != null ? 0.036 + 0.026 * f : 0.036;
        out.push(ball(xs[k]!, 0.24, r + hit, filled ? 0 : k === act ? 1 : 3));
      }
      const fall = sm(cl((ph - 0.2) / 0.62));
      const tx = xs[act]!;
      const dx = tx * fall * fall;
      if (ph < 0.82) {
        const grow = sm(ph / 0.2);
        out.push(ball(dx, lerp(-0.3, 0.2, fall * fall), 0.04 + 0.03 * grow * (1 - fall), 2));
        out.push(cap(0, -0.34, dx * (ph < 0.25 ? 0.2 : 1), lerp(-0.3, 0.2, fall * fall), 0.012 + 0.02 * (1 - sm(ph / 0.3)), 2));
      }
      return out;
    },
  },
  {
    id: 'cradle',
    name: 'Newton cradle',
    blurb: 'Five hanging blobs; the end blobs swing alternately and goo bridges them on impact. Lit blobs count progress.',
    balls: 5,
    scene: ({ t, p }) => {
      const L = 0.26;
      const A = 0.5;
      const s = Math.sin(t * 3);
      const out: Ball[] = [];
      const lit = p == null ? 0 : Math.round(p * 5);
      for (let i = 0; i < 5; i++) {
        const px = (i - 2) * 0.1;
        let a = 0;
        if (i === 0 && s > 0) a = -A * s;
        if (i === 4 && s < 0) a = -A * s;
        const x = px + L * Math.sin(a);
        const y = -0.2 + L * Math.cos(a) + 0.03;
        out.push(ball(x, y, 0.06, i < lit ? 1 : 0));
      }
      return out;
    },
  },
  {
    id: 'zipper',
    name: 'Zipper strands',
    blurb: 'Two woven strands of beads; progress zips them together into one thick line, left to right.',
    balls: 14,
    scene: ({ t, p, low }) => {
      const n = low ? 6 : 8;
      const out: Ball[] = [];
      const zip = p == null ? -1 : p;
      for (let i = 0; i < n; i++) {
        const xn = i / (n - 1);
        const x = -0.31 + 0.62 * xn;
        const open = p == null ? 1 : 1 - sm((zip - xn) / 0.12 + 0.5);
        const amp = 0.15 * open * (0.8 + 0.2 * Math.sin(t * 0.9));
        const ph = xn * 7 - t * 3;
        out.push(ball(x, Math.sin(ph) * amp, 0.05 + 0.02 * (1 - open), 0));
        out.push(ball(x, -Math.sin(ph) * amp, 0.05 + 0.02 * (1 - open), 1));
      }
      return out;
    },
  },
];

// Scenes drawn a little too wide for the mask are scaled about the centre (metaballs are scale-invariant, so the look is unchanged).
const FIT: Record<string, number> = { vessel: 0.9, pour: 0.94, baton: 0.9, sweep: 0.9, comet: 0.86, zipper: 0.94 };
const fitted = (c: Concept): Concept => {
  const k = FIT[c.id];
  if (!k) return c;
  return {
    ...c,
    scene: (ctx) =>
      c.scene(ctx).map((b) => ({ ...b, x: b.x * k, y: b.y * k, r: b.r * k, x2: b.x2 == null ? undefined : b.x2 * k, y2: b.y2 == null ? undefined : b.y2 * k })),
  };
};
export const CONCEPTS: Concept[] = scenes.map(fitted);
export const conceptById = (id: string): Concept => CONCEPTS.find((c) => c.id === id) ?? CONCEPTS[0]!;

// ---- generic finish / failure ---------------------------------------------------------------------------------------

/** merge to one blob (0..0.45 s), pop with an overshoot and shed 4 droplets that return (0.4..1.2 s), then hold still */
export function finaleBalls(run: Ball[], ts: number, low = false): Ball[] {
  const e = sm(ts / 0.45);
  const total = Math.sqrt(run.reduce((s, b) => s + b.r * b.r, 0)) || 0.1;
  const R = 0.2;
  const pop = 1 + 0.26 * Math.sin(Math.PI * cl((ts - 0.38) / 0.6)) * (1 - 0.35 * cl((ts - 0.38) / 0.6));
  const out = run.map((b): Ball => {
    const r = lerp(b.r, (R * b.r) / total, e) * pop;
    const o: Ball = { x: lerp(b.x, 0, e), y: lerp(b.y, 0, e), r, c: b.c };
    if (b.x2 != null && b.y2 != null) {
      o.x2 = lerp(b.x2, 0, e);
      o.y2 = lerp(b.y2, 0, e);
    }
    return o;
  });
  if (!low && ts > 0.4 && ts < 1.3) {
    const k = Math.sin(Math.PI * cl((ts - 0.4) / 0.9));
    for (let i = 0; i < 4; i++) out.push(ball(...polar(i * (TAU / 4) + 0.785, R * 0.9 + 0.16 * k), 0.04 * k + 0.004, 1 + (i % 3)));
  }
  return out;
}

/** separate into dim, slowly drooping blobs on a ring (5 slots) */
export function failBalls(run: Ball[], ts: number, t: number): Ball[] {
  const e = sm(ts / 0.6);
  const padded = run.slice(0, 5);
  while (padded.length < 5) padded.push(ball(0, 0, 0.0, 0));
  return padded.map((b, i): Ball => {
    const [sx, sy] = polar(-Math.PI / 2 + (i * TAU) / 5 + 0.3, 0.26);
    const sag = 0.02 * Math.sin(t * 1.1 + i * 1.7) * e + 0.03 * e;
    return { x: lerp(b.x, sx, e), y: lerp(b.y, sy, e) + sag, r: lerp(b.r, 0.066, e), c: b.c };
  });
}

/** the balls to draw for a state: run = the concept; ready = its finale; failed = the separated, dimmed set */
export function sceneBalls(con: Concept, ctx: SceneCtx & { st?: LoaderState; ts?: number }): Ball[] {
  const st = ctx.st ?? 'run';
  const ts = ctx.ts ?? 0;
  if (st === 'run') return con.scene(ctx);
  // frozen at the moment of the state change, so the finale/failure grows out of the exact pose the viewer last saw
  const frozen = con.scene({ t: ctx.t - ts, p: st === 'ready' ? 1 : ctx.p, low: ctx.low });
  return st === 'ready' ? finaleBalls(frozen, ts, ctx.low) : failBalls(frozen, ts, ctx.t);
}

// ---- the one field renderer -------------------------------------------------------------------------------------------

/** metaball field into RGBA (F x F): colour is the strength-weighted mix, alpha a soft ramp past the threshold (sharp + anti-aliased) */
export function renderField(d: Uint8ClampedArray, F: number, balls: Ball[], cols: Array<[number, number, number]>, alpha = 1): void {
  const n = balls.length;
  const bx = new Float32Array(n), by = new Float32Array(n), bx2 = new Float32Array(n), by2 = new Float32Array(n);
  const r2 = new Float32Array(n), seg = new Float32Array(n), cr = new Uint8Array(n), cg = new Uint8Array(n), cb = new Uint8Array(n);
  for (let i = 0; i < n; i++) {
    const b = balls[i]!;
    bx[i] = (0.5 + b.x) * F;
    by[i] = (0.5 + b.y) * F;
    bx2[i] = b.x2 == null ? bx[i]! : (0.5 + b.x2) * F;
    by2[i] = b.y2 == null ? by[i]! : (0.5 + (b.y2 ?? b.y)) * F;
    r2[i] = b.r * F * (b.r * F);
    const sx = bx2[i]! - bx[i]!, sy = by2[i]! - by[i]!;
    seg[i] = sx * sx + sy * sy;
    const c = cols[b.c % cols.length]!;
    cr[i] = c[0];
    cg[i] = c[1];
    cb[i] = c[2];
  }
  for (let y = 0; y < F; y++) {
    for (let x = 0; x < F; x++) {
      let s = 0, sr = 0, sg = 0, sb = 0;
      for (let i = 0; i < n; i++) {
        let dx = x - bx[i]!, dy = y - by[i]!;
        const L = seg[i]!;
        if (L > 0) {
          const u = cl((dx * (bx2[i]! - bx[i]!) + dy * (by2[i]! - by[i]!)) / L);
          dx -= u * (bx2[i]! - bx[i]!);
          dy -= u * (by2[i]! - by[i]!);
        }
        const v = r2[i]! / (dx * dx + dy * dy + 0.01);
        s += v;
        sr += cr[i]! * v;
        sg += cg[i]! * v;
        sb += cb[i]! * v;
      }
      const k = (y * F + x) * 4;
      if (s < 0.01) {
        d[k + 3] = 0;
        continue;
      }
      d[k] = sr / s;
      d[k + 1] = sg / s;
      d[k + 2] = sb / s;
      d[k + 3] = cl((s - 1.0) * 3.2) * 255 * alpha;
    }
  }
}

// ---- sizes and mood colours (shared by MetaCanvas and the lab) ------------------------------------------------------

export const rgb = (h: string): [number, number, number] => [parseInt(h.slice(1, 3), 16), parseInt(h.slice(3, 5), 16), parseInt(h.slice(5, 7), 16)];

/** field side in pixels: half the device pixels (sharp once smoothed, a quarter of the work), 56 max on a slow device */
export function fieldSize(cssPx: number, dpr: number, lowCost: boolean): number {
  const want = Math.round(cssPx * Math.min(2, Math.max(1, dpr)) * 0.5);
  return Math.max(40, Math.min(lowCost ? 56 : 104, want));
}

const mixRgb = (a: [number, number, number], b: [number, number, number], t: number): [number, number, number] => [lerp(a[0], b[0], t), lerp(a[1], b[1], t), lerp(a[2], b[2], t)];
export const READY_RGB = ['#6fd49a', '#9af0c0', '#d4ffe6', '#ffffff'].map(rgb);
export const FAIL_RGB = ['#8d8296', '#a98c98', '#7a8296', '#c4b8be'].map(rgb);

/** palette for a state: run = the art palette; ready fades to green over 0.5 s; failed fades to dim rose-grey */
export function moodColors(base: Array<[number, number, number]>, st: LoaderState, ts: number): Array<[number, number, number]> {
  if (st === 'run') return base;
  const t = sm(ts / (st === 'ready' ? 0.5 : 0.6));
  const to = st === 'ready' ? READY_RGB : FAIL_RGB;
  return base.map((c, i) => mixRgb(c, to[i % to.length]!, t));
}
export const moodAlpha = (st: LoaderState, ts: number) => (st === 'failed' ? 1 - 0.38 * sm(ts / 0.6) : 1);

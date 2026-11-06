// LAB-ONLY completion forms (the experiments behind the Swarm FX Lab). Not imported by the app: importing this module registers them in FORMS.
import { FORMS, polyPts, type El, type Form } from './swarmFx';

const TAU = Math.PI * 2;
const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
const sm = (x: number) => (x <= 0 ? 0 : x >= 1 ? 1 : x * x * (3 - 2 * x));
const cap = (x: number, y: number, x2: number, y2: number, r: number, u = 0, c = 0): El => ({ x, y, x2, y2, r, u, c });
const dot = (x: number, y: number, r: number, u = 0, c = 0): El => ({ x, y, r, u, c });
const reg = (id: string, f: Partial<Form> & Pick<Form, 'fn'>) => {
  FORMS[id] = { dur: 1.5, hold: 0.8, handT: 0.8, fade: 1, grow: 0.6, ...f };
};
/** bar y (the player's scrub bar, in canvas units) */
export const BAR_Y = 0.4;

reg('check2', {
  fn: () => [cap(-0.2, 0.0, -0.07, 0.14, 0.042, 0), cap(-0.07, 0.14, 0.22, -0.17, 0.042, 0.5)],
});

const GLYPH: Record<string, [number, number, number, number][]> = {
  E: [[-0.1, -0.17, -0.1, 0.17], [-0.1, -0.17, 0.12, -0.17], [-0.1, 0, 0.08, 0], [-0.1, 0.17, 0.12, 0.17]],
  H: [[-0.12, -0.17, -0.12, 0.17], [0.12, -0.17, 0.12, 0.17], [-0.12, 0, 0.12, 0]],
};
for (const ch of ['E', 'H']) reg('letter' + ch, { fn: () => GLYPH[ch]!.map(([a, b, c, d], i) => cap(a, b, c, d, 0.036, i * 0.25)) });

reg('heart', {
  fn: () => {
    const pts: [number, number][] = [];
    for (let i = 0; i < 16; i++) {
      const t = (i / 16) * TAU;
      pts.push([(16 * Math.pow(Math.sin(t), 3)) / 16 * 0.3, (-(13 * Math.cos(t) - 5 * Math.cos(2 * t) - 2 * Math.cos(3 * t) - Math.cos(4 * t)) / 16) * 0.3 - 0.02]);
    }
    return pts.map(([x, y], i) => dot(x, y, 0.03, i / 16));
  },
});

reg('eye', {
  dur: 1.7, fade: 1,
  fn: (F) => {
    const open = sm((F - 0.35) / 0.65);
    const els: El[] = [];
    const n = 8;
    for (let k = 0; k < n; k++) {
      const t = k / (n - 1);
      const x = lerp(-0.26, 0.26, t);
      const h = Math.sin(Math.PI * t) * 0.2 * (0.1 + 0.9 * open);
      els.push(dot(x, -h, 0.026, t * 0.4), dot(x, h, 0.026, t * 0.4));
    }
    els.push(dot(0, 0, 0.06 * open + 0.001, 0.6, 3));
    return els;
  },
});

reg('sun', {
  fn: (_F, _H, P) => {
    const els: El[] = [dot(0, 0, 0.1, 0)];
    const rot = P.ph * 0.4;
    for (let k = 0; k < 8; k++) {
      const a = (k / 8) * TAU + rot;
      els.push(cap(Math.cos(a) * 0.17, Math.sin(a) * 0.17, Math.cos(a) * 0.27, Math.sin(a) * 0.27, 0.026, 0.3 + k * 0.04, 2));
    }
    return els;
  },
});

reg('sparkle', {
  fn: () => [cap(0, -0.26, 0, 0.26, 0.03, 0.2, 2), cap(-0.26, 0, 0.26, 0, 0.03, 0.2, 2), dot(0, 0, 0.07, 0), cap(-0.1, -0.1, 0.1, 0.1, 0.018, 0.5, 1), cap(0.1, -0.1, -0.1, 0.1, 0.018, 0.5, 1)],
});

reg('star', {
  fn: () => {
    const v: [number, number][] = [];
    for (let k = 0; k < 10; k++) {
      const a = -Math.PI / 2 + (k / 10) * TAU, r = k % 2 ? 0.1 : 0.25;
      v.push([Math.cos(a) * r, Math.sin(a) * r]);
    }
    return v.map(([x, y], k) => cap(x, y, v[(k + 1) % 10]![0], v[(k + 1) % 10]![1], 0.026, k / 10));
  },
});

reg('curtain', {
  hold: 0.4, handT: 1.0, fade: 0, grow: 0,
  fn: (_F, H) => {
    const x = 0.075 + 0.55 * H;
    return [cap(-x, -0.28, -x, 0.28, 0.075, 0), cap(x, -0.28, x, 0.28, 0.075, 0), cap(-x * 1.9, -0.2, -x * 1.9, 0.2, 0.05, 0.4), cap(x * 1.9, -0.2, x * 1.9, 0.2, 0.05, 0.4)];
  },
});

reg('ripple', {
  // NOTE: a drop is a circle; it breaks the "no intermediate circle" rule on purpose, to be judged in the lab
  dur: 1.6,
  fn: (F, H) => {
    const fall = sm(F / 0.5);
    const els: El[] = [dot(0, lerp(-0.3, 0.05, fall), 0.05 * (1 - sm((F - 0.5) / 0.2)) + 0.002, 0)];
    const rg = sm((F - 0.5) / 0.5);
    for (let k = 0; k < 14; k++) {
      const a = (k / 14) * TAU, R = 0.04 + 0.2 * rg + 0.5 * H;
      els.push(dot(Math.cos(a) * R, 0.05 + Math.sin(a) * R * 0.45, 0.026 * rg, 0.5));
    }
    return els;
  },
  fade: 0, grow: 0,
});

reg('thumb', {
  fn: () => [cap(-0.1, 0.1, 0.12, 0.1, 0.085, 0.1), cap(-0.04, -0.02, 0.0, -0.22, 0.04, 0.4), cap(-0.24, 0.04, -0.24, 0.22, 0.04, 0.0)],
});

reg('clapper', {
  fn: (F) => {
    const ang = -0.34 * (1 - sm((F - 0.6) / 0.35));
    const ex = -0.2 + 0.4 * Math.cos(ang), ey = -0.06 + 0.4 * Math.sin(ang);
    return [cap(-0.2, 0.12, 0.2, 0.12, 0.09, 0.0), cap(-0.2, -0.06, ex, ey, 0.04, 0.3), dot(-0.1, 0.12, 0.02, 0.8, 2), dot(0.0, 0.12, 0.02, 0.8, 2), dot(0.1, 0.12, 0.02, 0.8, 2)];
  },
});

reg('popcorn', {
  grow: 0,
  fn: (_F, H) => {
    const els: El[] = [];
    for (let k = 0; k < 16; k++) {
      const a = k * 2.399963, R = 0.2 * Math.sqrt((k + 1) / 16) + 0.3 * H * (0.6 + 0.4 * Math.sin(k * 3.1));
      els.push(dot(Math.cos(a) * R, Math.sin(a) * R + 0.35 * H * H, 0.032 * (1 - 0.6 * H) + 0.008, k / 16, 0));
    }
    return els;
  },
});

reg('ringbar', {
  dur: 1.6, fade: 0, grow: 0,
  fn: (_F, H) => {
    const els: El[] = [];
    const n = 16;
    for (let k = 0; k < n; k++) {
      const a = (k / n) * TAU - Math.PI / 2;
      const rx = Math.cos(a) * 0.19, ry = Math.sin(a) * 0.19;
      const tx = lerp(-0.4, 0.4, k / (n - 1));
      els.push(dot(lerp(rx, tx, sm(H)), lerp(ry, BAR_Y, sm(H)), lerp(0.034, 0.016, sm(H)), k / n));
    }
    return els;
  },
});

reg('scrub', {
  dur: 1.4, fade: 0, grow: 0,
  fn: (_F, H) => {
    // everything converges into the scrub head, which then travels to the left end of the bar and shrinks to the head size
    const x = lerp(0, -0.4, sm(H)), y = lerp(0, BAR_Y, sm(H));
    return [dot(x, y, lerp(0.1, 0.022, sm(H)), 0, 3), dot(x * 0.5, y * 0.5, 0.0, 0.5)];
  },
});

reg('logo', {
  // stand-in for the app's mark: a rounded frame with a play wedge inside (the real logo would go here)
  fn: () => {
    const els: El[] = [cap(-0.2, -0.17, 0.2, -0.17, 0.028, 0), cap(0.2, -0.17, 0.2, 0.17, 0.028, 0.1), cap(0.2, 0.17, -0.2, 0.17, 0.028, 0.2), cap(-0.2, 0.17, -0.2, -0.17, 0.028, 0.3)];
    els.push(cap(-0.05, -0.08, -0.05, 0.08, 0.03, 0.5, 2), cap(-0.05, -0.08, 0.09, 0, 0.03, 0.5, 2), cap(-0.05, 0.08, 0.09, 0, 0.03, 0.5, 2));
    return els;
  },
});

reg('flyplay', {
  grow: 0, fade: 0, handT: 1.5,
  fn: (_F, H) => {
    const els: El[] = [];
    const pts = polyPts([[-0.12, 0], [0.12, 0]], 8);
    for (let k = 0; k < 8; k++) {
      const lag = k * 0.03;
      const h = sm((H - lag) / (1 - 8 * 0.03));
      els.push(dot(lerp(pts[k]![0], -0.4, h), lerp(pts[k]![1], BAR_Y, h), lerp(0.034, 0.02, h), k / 8));
    }
    return els;
  },
});

reg('smile', {
  fn: () => {
    const els: El[] = [dot(-0.12, -0.1, 0.04, 0.5), dot(0.12, -0.1, 0.04, 0.5)];
    for (const [x, y] of polyPts([[-0.2, 0.05], [-0.1, 0.15], [0, 0.18], [0.1, 0.15], [0.2, 0.05]], 8)) els.push(dot(x, y, 0.03, 0));
    return els;
  },
});

// ---- glyph library (lab): icons and codes the whole swarm can flow into through the `glyph` input (ids start with g:) ----
const arcCaps = (cx: number, cy: number, R: number, a0: number, a1: number, n: number, r: number, u: number, c = 0): El[] => {
  const out: El[] = [];
  for (let k = 0; k < n; k++) {
    const t0 = lerp(a0, a1, k / n), t1 = lerp(a0, a1, (k + 1) / n);
    out.push(cap(cx + Math.cos(t0) * R, cy + Math.sin(t0) * R, cx + Math.cos(t1) * R, cy + Math.sin(t1) * R, r, u + k * 0.04, c));
  }
  return out;
};
const gly = (id: string, fn: Form['fn']) => reg('g:' + id, { fn });
gly('exclaim', () => [cap(0, -0.2, 0, 0.06, 0.042, 0), dot(0, 0.2, 0.052, 0.3)]);
gly('cross', () => [cap(-0.18, -0.18, 0.18, 0.18, 0.04, 0), cap(0.18, -0.18, -0.18, 0.18, 0.04, 0.2)]);
gly('wifioff', () => {
  const els: El[] = [dot(0, 0.22, 0.036, 0.1)];
  for (const [R, u] of [[0.13, 0.2], [0.25, 0.3], [0.37, 0.4]] as [number, number][]) els.push(...arcCaps(0, 0.22, R, -2.3, -0.84, 2, 0.02, u));
  els.push(cap(-0.28, -0.2, 0.28, 0.28, 0.02, 0.6, 3));
  return els;
});
// a drive: an outline box with a slot and an LED
gly('disk', () => [cap(-0.24, -0.13, 0.24, -0.13, 0.026, 0), cap(0.24, -0.13, 0.24, 0.13, 0.026, 0.1), cap(0.24, 0.13, -0.24, 0.13, 0.026, 0.2), cap(-0.24, 0.13, -0.24, -0.13, 0.026, 0.3), cap(-0.15, 0, 0.03, 0, 0.02, 0.5), dot(0.15, 0, 0.032, 0.6, 2)]);
gly('lock', () => [cap(-0.1, 0.17, 0.1, 0.17, 0.07, 0), cap(-0.11, 0.06, -0.11, -0.12, 0.024, 0.4), cap(-0.11, -0.12, 0, -0.24, 0.024, 0.5), cap(0, -0.24, 0.11, -0.12, 0.024, 0.5), cap(0.11, -0.12, 0.11, 0.06, 0.024, 0.4)]);
gly('clock', (_F, _H, P) => {
  const els: El[] = [];
  for (let k = 0; k < 12; k++) {
    const a = (k / 12) * TAU - Math.PI / 2;
    els.push(dot(Math.cos(a) * 0.27, Math.sin(a) * 0.27, 0.022, k / 12));
  }
  const m = P.ph * 0.5, h = 1.05 + P.ph * 0.04;
  els.push(cap(0, 0, Math.sin(m) * 0.19, -Math.cos(m) * 0.19, 0.02, 0.9, 3), cap(0, 0, Math.sin(h) * 0.12, -Math.cos(h) * 0.12, 0.024, 0.9, 3));
  return els;
});
gly('pause', () => [cap(-0.09, -0.17, -0.09, 0.17, 0.036, 0), cap(0.09, -0.17, 0.09, 0.17, 0.036, 0.1)]);
gly('download', (_F, _H, P) => {
  const b = 0.025 * Math.sin(P.ph * 3);
  return [cap(0, -0.2 + b, 0, 0.06 + b, 0.04, 0), cap(-0.15, -0.07 + b, 0, 0.1 + b, 0.04, 0.2), cap(0.15, -0.07 + b, 0, 0.1 + b, 0.04, 0.2), cap(-0.21, 0.22, 0.21, 0.22, 0.034, 0.5)];
});
gly('search', () => [...Array.from({ length: 10 }, (_, k) => dot(-0.06 + Math.cos((k / 10) * TAU) * 0.15, -0.06 + Math.sin((k / 10) * TAU) * 0.15, 0.028, k / 12)), cap(0.06, 0.06, 0.23, 0.23, 0.044, 0.9)]);
gly('hourglass', () => [cap(-0.13, -0.21, 0.13, -0.21, 0.03, 0), cap(-0.13, 0.21, 0.13, 0.21, 0.03, 0), cap(-0.11, -0.19, 0, 0, 0.026, 0.2), cap(0.11, -0.19, 0, 0, 0.026, 0.2), cap(0, 0, -0.11, 0.19, 0.026, 0.4), cap(0, 0, 0.11, 0.19, 0.026, 0.4)]);
gly('question', () => [...arcCaps(0, -0.08, 0.13, -Math.PI * 0.95, Math.PI * 0.35, 5, 0.034, 0), cap(0.09, 0.03, 0, 0.08, 0.034, 0.4), cap(0, 0.08, 0, 0.1, 0.034, 0.4), dot(0, 0.23, 0.046, 0.7)]);
// a 7-segment font of capsules for codes ("404", "503", "E07"): up to 20 balls
const SEG: Record<string, string> = { '0': 'abcdef', '1': 'bc', '2': 'abged', '3': 'abgcd', '4': 'fgbc', '5': 'afgcd', '6': 'afgedc', '7': 'abc', '8': 'abcdefg', '9': 'abcdfg', E: 'adefg', F: 'aefg', A: 'abcefg', H: 'bcefg', '-': 'g' };
export const codeEls = (txt: string, h = 0.42, r = 0.022): El[] => {
  const n = txt.length, w = Math.min(0.19, 0.74 / n - 0.1), gap = 0.12;
  const tot = n * w + (n - 1) * gap;
  const els: El[] = [];
  const hh = h / 2;
  const S: Record<string, [number, number, number, number]> = { a: [-1, -1, 1, -1], b: [1, -1, 1, 0], c: [1, 0, 1, 1], d: [-1, 1, 1, 1], e: [-1, 0, -1, 1], f: [-1, -1, -1, 0], g: [-1, 0, 1, 0] };
  for (let i = 0; i < n; i++) {
    const cx = -tot / 2 + w / 2 + i * (w + gap);
    for (const ch of SEG[txt[i]!] ?? '') {
      const [x0, y0, x1, y1] = S[ch]!;
      els.push(cap(cx + (x0 * w) / 2, y0 * hh, cx + (x1 * w) / 2, y1 * hh, r, i * 0.2 + els.length * 0.01));
    }
  }
  return els.slice(0, 20);
};
for (const code of ['404', '500', '503', '408', 'E07', 'E-07']) gly(code, () => codeEls(code));

// ---- player symbols (lab): what the swarm forms over a playing video ----
const mv = (els: El[], dx: number, dy: number, s = 1, flip = 1): El[] =>
  els.map((e) => ({ ...e, x: e.x * s * flip + dx, y: e.y * s + dy, r: e.r * s, x2: e.x2 == null ? undefined : e.x2 * s * flip + dx, y2: e.y2 == null ? undefined : e.y2 * s + dy }));
// play triangle variants (round 3 feedback: the loader triangle is too puffy; these are thinner and crisper)
const PA = -0.12, PB = 0.2, PH = 0.2; // left edge x, apex x, half height
const triOutline = (r: number, u = 0): El[] => [cap(PA, -PH, PA, PH, r, u), cap(PA, PH, PB, 0, r, u + 0.1), cap(PB, 0, PA, -PH, r, u + 0.2)];
const triScan = (n: number, r: number, inset: number): El[] => {
  const out: El[] = [];
  for (let k = 0; k < n; k++) {
    const y = lerp(-PH + inset, PH - inset, k / (n - 1)), xr = PB - (Math.abs(y) / PH) * (PB - PA) - inset * 1.1;
    out.push(cap(PA + inset * 0.6, y, Math.max(PA + inset * 0.6, xr), y, r, k / n));
  }
  return out;
};
gly('play-old', (F, H, P) => FORMS.play!.fn(F, H, P));
gly('play-outline', () => triOutline(0.03));
gly('play-hair', () => [...triOutline(0.021), dot(PA, -PH, 0.034, 0.5), dot(PA, PH, 0.034, 0.5), dot(PB, 0, 0.034, 0.5)]);
const triShort = (r: number, cut: number): El[] => {
  const V: [number, number][] = [[PA, -PH], [PA, PH], [PB, 0]];
  return V.map((a, i) => {
    const b = V[(i + 1) % 3]!, dx = b[0] - a[0], dy = b[1] - a[1], L = Math.hypot(dx, dy);
    return cap(a[0] + (dx / L) * cut, a[1] + (dy / L) * cut, b[0] - (dx / L) * cut, b[1] - (dy / L) * cut, r, i * 0.1);
  });
};
gly('play-sharp', () => triShort(0.026, 0.03));
gly('play-wedge', () => triScan(9, 0.026, 0.03));
gly('play-core', () => [...triOutline(0.028), ...triScan(3, 0.024, 0.09).map((e) => ({ ...e, u: 0.5 }))]);
gly('play', () => triShort(0.026, 0.03));
const playMini = (): El[] => mv(triShort(0.026, 0.02), -0.1, 0, 0.8);
gly('tick', (F, H, P) => FORMS.check2!.fn(F, H, P));
const skip = (flip: number): Form['fn'] => () => [
  cap(0.24 * -flip + 0.1 * flip, -0.12, 0.27 * -flip, 0, 0.028, 0), cap(0.27 * -flip, 0, 0.24 * -flip + 0.1 * flip, 0.12, 0.028, 0),
  ...mv(codeEls('10', 0.3, 0.02), 0.09 * flip, 0, 1),
];
gly('rew10', skip(1));
gly('ff10', skip(-1));
const speaker = (): El[] => [cap(-0.22, -0.06, -0.17, 0.06, 0.05, 0), cap(-0.1, -0.17, -0.1, 0.17, 0.045, 0.1), cap(-0.17, 0, -0.1, -0.1, 0.03, 0.05), cap(-0.17, 0, -0.1, 0.1, 0.03, 0.05)];
gly('vol', () => [...speaker(), ...arcCaps(-0.04, 0, 0.12, -0.8, 0.8, 2, 0.02, 0.4), ...arcCaps(-0.04, 0, 0.25, -0.8, 0.8, 2, 0.02, 0.5)]);
gly('mute', () => [...speaker(), cap(0.04, -0.12, 0.26, 0.12, 0.026, 0.4, 3), cap(0.26, -0.12, 0.04, 0.12, 0.026, 0.4, 3)]);
gly('next', () => [...playMini(), cap(0.2, -0.17, 0.2, 0.17, 0.026, 0.8)]);
gly('cc', () => [cap(-0.25, -0.15, 0.25, -0.15, 0.022, 0), cap(0.25, -0.15, 0.25, 0.15, 0.022, 0.1), cap(0.25, 0.15, -0.25, 0.15, 0.022, 0.2), cap(-0.25, 0.15, -0.25, -0.15, 0.022, 0.3), ...arcCaps(-0.09, 0, 0.06, 0.8, 5.5, 3, 0.018, 0.5), ...arcCaps(0.1, 0, 0.06, 0.8, 5.5, 3, 0.018, 0.6)]);
gly('cast', () => [cap(-0.27, -0.17, 0.27, -0.17, 0.024, 0), cap(0.27, -0.17, 0.27, 0.17, 0.024, 0.1), cap(0.27, 0.17, 0.02, 0.17, 0.024, 0.2), cap(-0.27, -0.17, -0.27, -0.06, 0.024, 0.1), dot(-0.27, 0.17, 0.034, 0.5), ...arcCaps(-0.27, 0.17, 0.11, -Math.PI / 2, 0, 2, 0.02, 0.6), ...arcCaps(-0.27, 0.17, 0.22, -Math.PI / 2, 0, 2, 0.02, 0.7)]);
// up-next countdown: a ring of 12 beads that shrink away one by one as glyphArg runs 0 to 1, and a small triangle inside
gly('ring', (_F, _H, P) => {
  const els: El[] = [];
  for (let k = 0; k < 12; k++) {
    const a = (k / 12) * TAU - Math.PI / 2;
    const left = 1 - Math.max(0, Math.min(1, P.garg * 12 - k));
    els.push(dot(Math.cos(a) * 0.26, Math.sin(a) * 0.26, 0.03 * left + 0.0005, k / 12));
  }
  els.push(cap(-0.05, -0.08, -0.05, 0.08, 0.024, 0.8), cap(-0.05, -0.08, 0.08, 0, 0.024, 0.8), cap(-0.05, 0.08, 0.08, 0, 0.024, 0.8));
  return els;
});
// remote focus: a pulsing ring of beads around the focused control
gly('focus', (_F, _H, P) => Array.from({ length: 14 }, (_, k) => dot(Math.cos((k / 14) * TAU) * (0.24 + 0.02 * Math.sin(P.ph * 4)), Math.sin((k / 14) * TAU) * (0.24 + 0.02 * Math.sin(P.ph * 4)), 0.022, k / 14)));
for (const ch of ['7', '12', '24', '105']) gly('ch' + ch, () => codeEls(ch, 0.4, 0.024));
// double chevrons for seek with a count shown as text (digits cannot count without a glyph switch)
const chev = (x: number, flip: number): El[] => [cap(x + 0.075 * flip, -0.13, x - 0.045 * flip, 0, 0.028, 0), cap(x - 0.045 * flip, 0, x + 0.075 * flip, 0.13, 0.028, 0)];
gly('ff', () => [...chev(-0.05, -1), ...chev(0.17, -1)].map((e) => ({ ...e, x: e.x - 0.08, x2: e.x2 == null ? undefined : e.x2 - 0.08 })));
gly('rew', () => [...chev(0.05, 1), ...chev(-0.17, 1)].map((e) => ({ ...e, x: e.x + 0.08, x2: e.x2 == null ? undefined : e.x2 + 0.08 })));

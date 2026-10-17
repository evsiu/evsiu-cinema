// The default profile avatars: an original set of 28 art-glass tiles in the Taliesin / Prairie-window idiom —
// leaded lines (came), flat glass panes with a soft gradient and sheen, a squircle frame, Cherokee red / ochre / sage /
// teal glass. Night palette (smoked-glass ground) and day palette (limestone ground). Pure strings, no DOM: the web
// app inlines them, the BFF renders them to PNG for the Jellyfin user image (sharp), the tests check every one.
// Nothing here depicts a real character, mascot or brand.

export type AvatarTheme = 'night' | 'day';

const GLASS = {
  red: '#b4442f',
  ochre: '#d29a2e',
  gold: '#e6bc52',
  sage: '#8d9b62',
  olive: '#62703d',
  jade: '#4f9a7a',
  teal: '#3c8a8c',
  blue: '#2f5c8c',
  sky: '#83b5c9',
  plum: '#6f4b80',
  copper: '#b86f3c',
  coral: '#d97a5c',
  cream: '#efe2c2',
  clear: '#d6e1dc',
  slate: '#7c8a93',
  rose: '#c9707a',
} as const;
type G = keyof typeof GLASS;

interface Ctx {
  uid: string;
  theme: AvatarTheme;
  used: Set<G>;
}

const LEAD = { night: '#07090b', day: '#3b2f27' };
const GROUND = { night: ['#2a3c46', '#141d23'], day: ['#f3ebda', '#e1d2b3'] };
const GRID = { night: 'rgba(0,0,0,0.55)', day: 'rgba(59,47,39,0.28)' };

function hex(c: string): [number, number, number] {
  const n = parseInt(c.slice(1), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}
function mix(c: string, to: string, t: number): string {
  const a = hex(c);
  const b = hex(to);
  return `#${a.map((x, i) => Math.round(x + (b[i] - x) * t).toString(16).padStart(2, '0')).join('')}`;
}

// ---------- drawing vocabulary (96×96 box; every pane is outlined by lead) ----------
const f = (c: Ctx, g: G) => {
  c.used.add(g);
  return `url(#${c.uid}-${g})`;
};
const sw = 1.7;
const P = (c: Ctx, pts: string, g: G) => `<polygon points="${pts}" fill="${f(c, g)}"/>`;
const D = (c: Ctx, d: string, g: G) => `<path d="${d}" fill="${f(c, g)}"/>`;
const C = (c: Ctx, cx: number, cy: number, r: number, g: G) => `<circle cx="${cx}" cy="${cy}" r="${r}" fill="${f(c, g)}"/>`;
const R = (c: Ctx, x: number, y: number, w: number, h: number, g: G, rx = 0) => `<rect x="${x}" y="${y}" width="${w}" height="${h}"${rx ? ` rx="${rx}"` : ''} fill="${f(c, g)}"/>`;
/** a lead line only (no pane) */
const L = (d: string, w = sw) => `<path d="${d}" fill="none" stroke-width="${w}"/>`;
const mirror = (pts: string) =>
  pts
    .trim()
    .split(/\s+/)
    .map((p) => {
      const [x, y] = p.split(',').map(Number);
      return `${96 - x},${y}`;
    })
    .join(' ');
const star = (cx: number, cy: number, r: number) => `${cx},${cy - r} ${cx + r * 0.28},${cy - r * 0.28} ${cx + r},${cy} ${cx + r * 0.28},${cy + r * 0.28} ${cx},${cy + r} ${cx - r * 0.28},${cy + r * 0.28} ${cx - r},${cy} ${cx - r * 0.28},${cy - r * 0.28}`;
const arc = (cx: number, cy: number, r: number) => `M${cx - r},${cy} A${r},${r} 0 0 1 ${cx + r},${cy} Z`;
function fan(c: Ctx, cx: number, cy: number, r0: number, r1: number, a0: number, a1: number, n: number, colors: G[], width = 0.5): string {
  let s = '';
  for (let i = 0; i < n; i++) {
    const a = ((a0 + ((a1 - a0) * (i + 0.5)) / n) * Math.PI) / 180;
    const w = ((((a1 - a0) / n) * width) * Math.PI) / 180;
    const p = (rr: number, aa: number) => `${(cx + rr * Math.cos(aa)).toFixed(1)},${(cy - rr * Math.sin(aa)).toFixed(1)}`;
    s += P(c, `${p(r0, a - w * 0.35)} ${p(r1, a)} ${p(r0, a + w * 0.35)}`, colors[i % colors.length]);
  }
  return s;
}

interface Motif {
  id: string;
  name: string;
  /** the dominant glass, for the picker's focus glow */
  accent: G;
  draw: (c: Ctx) => string;
}

// ---------- the 28 motifs ----------
const MOTIFS: Motif[] = [
  {
    id: 'crane', name: 'Crane', accent: 'red',
    draw: (c) =>
      R(c, 18, 74, 60, 6, 'teal') + L('M30,77 H66', 1) +
      P(c, '30,52 56,44 66,53 52,62 36,61', 'clear') +
      P(c, '38,50 56,44 50,30', 'blue') + P(c, '44,48 50,30 58,44', 'sky') +
      P(c, '30,52 18,60 34,61', 'plum') +
      P(c, '56,46 60,46 65,26 61,25', 'clear') +
      P(c, '60,21 66,19 76,24 66,26 61,26', 'clear') + C(c, 63.5, 21.5, 2.6, 'red') +
      R(c, 44, 62, 3, 13, 'gold') + R(c, 51, 62, 3, 13, 'gold'),
  },
  {
    id: 'owl', name: 'Owl', accent: 'ochre',
    draw: (c) =>
      R(c, 18, 76, 60, 5, 'olive') +
      P(c, '28,36 30,18 42,28', 'copper') + P(c, '68,36 66,18 54,28', 'copper') +
      D(c, 'M28,36 Q28,24 48,24 Q68,24 68,36 L68,64 Q68,77 48,77 Q28,77 28,64 Z', 'ochre') +
      P(c, '34,58 48,65 62,58 62,66 48,73 34,66', 'gold') +
      C(c, 39, 40, 9.5, 'cream') + C(c, 57, 40, 9.5, 'cream') + C(c, 39, 40, 4.5, 'teal') + C(c, 57, 40, 4.5, 'teal') +
      P(c, '45,47 51,47 48,54', 'red'),
  },
  {
    id: 'fox', name: 'Fox', accent: 'copper',
    draw: (c) =>
      P(c, '20,32 28,14 42,30', 'copper') + P(c, '76,32 68,14 54,30', 'copper') + P(c, '25,29 29,20 36,29', 'cream') + P(c, '71,29 67,20 60,29', 'cream') +
      P(c, '20,32 76,32 48,76', 'copper') +
      P(c, '20,32 38,44 48,76', 'cream') + P(c, '76,32 58,44 48,76', 'cream') +
      P(c, '34,40 44,44 37,47', 'teal') + P(c, '62,40 52,44 59,47', 'teal') + C(c, 48, 71, 3, 'plum'),
  },
  {
    id: 'koi', name: 'Koi', accent: 'coral',
    draw: (c) =>
      C(c, 68, 66, 13, 'jade') + L('M68,66 L81,66', 1.2) +
      `<g transform="rotate(-28 48 46)">` +
      P(c, '26,46 12,34 16,46 12,58', 'coral') +
      D(c, 'M26,46 C34,30 60,30 74,46 C60,62 34,62 26,46 Z', 'coral') +
      C(c, 44, 42, 4.5, 'cream') + C(c, 56, 49, 3.5, 'cream') + P(c, '46,56 52,66 56,55', 'gold') + C(c, 66, 43, 2, 'plum') +
      `</g>` + L('M16,74 Q24,70 32,74 Q40,78 48,74', 1.1),
  },
  {
    id: 'saguaro', name: 'Saguaro', accent: 'jade',
    draw: (c) =>
      C(c, 66, 30, 12, 'gold') +
      P(c, '12,78 84,78 84,86 12,86', 'ochre') + P(c, '12,78 30,70 46,78', 'copper') +
      D(c, 'M42,30 Q42,22 48,22 Q54,22 54,30 L54,78 L42,78 Z', 'jade') +
      D(c, 'M42,58 L34,58 Q29,58 29,53 L29,40 Q29,35 33.5,35 Q38,35 38,40 L38,51 L42,51 Z', 'jade') +
      D(c, 'M54,50 L61,50 Q66,50 66,45 L66,36 Q66,31 62,31 Q58,31 58,36 L58,44 L54,44 Z', 'jade') + L('M48,26 V76', 1),
  },
  {
    id: 'mesa', name: 'Mesa', accent: 'red',
    draw: (c) =>
      C(c, 64, 30, 8, 'red') +
      P(c, '14,66 30,38 40,38 50,54 60,46 70,46 82,66', 'copper') + P(c, '30,38 40,38 36,44', 'gold') +
      P(c, '12,76 30,60 46,70 62,58 84,76', 'sage') +
      R(c, 12, 76, 72, 8, 'teal'),
  },
  {
    id: 'sunrise', name: 'Sunrise', accent: 'gold',
    draw: (c) =>
      fan(c, 48, 62, 26, 40, 0, 180, 9, ['red', 'ochre'], 0.62) +
      D(c, arc(48, 62, 23), 'gold') + D(c, arc(48, 62, 13), 'ochre') +
      R(c, 14, 62, 68, 5, 'red') + R(c, 20, 67, 56, 5, 'copper') + R(c, 28, 72, 40, 5, 'plum'),
  },
  {
    id: 'wave', name: 'Wave', accent: 'blue',
    draw: (c) => {
      let s = '';
      const rows: [number, number[], G[]][] = [
        [78, [18, 40, 62, 84], ['blue', 'teal', 'blue', 'teal']],
        [66, [29, 51, 73], ['teal', 'sky', 'teal']],
        [54, [40, 62], ['sky', 'blue']],
        [42, [51], ['clear']],
      ];
      for (const [y, xs, gs] of rows)
        xs.forEach((x, i) => {
          s += D(c, arc(x, y, 11.5), gs[i]) + L(`M${x - 7},${y} A7,7 0 0 1 ${x + 7},${y}`, 1) + L(`M${x - 3},${y} A3,3 0 0 1 ${x + 3},${y}`, 1);
        });
      return s + R(c, 12, 78, 72, 8, 'blue');
    },
  },
  {
    id: 'tree', name: 'Tree of Life', accent: 'sage',
    draw: (c) => {
      let s = R(c, 46, 28, 4, 50, 'olive') + P(c, '48,14 57,25 48,35 39,25', 'gold');
      const ys: [number, G][] = [[38, 'sage'], [50, 'jade'], [62, 'sage']];
      for (const [y, g] of ys) s += P(c, `46,${y} 26,${y - 9} 26,${y} 46,${y + 9}`, g) + P(c, mirror(`46,${y} 26,${y - 9} 26,${y} 46,${y + 9}`), g);
      return s + R(c, 34, 78, 28, 5, 'copper') + R(c, 22, 30, 4, 4, 'red') + R(c, 70, 30, 4, 4, 'red');
    },
  },
  {
    id: 'prairie', name: 'Prairie Flower', accent: 'red',
    draw: (c) =>
      R(c, 47, 40, 2.5, 38, 'olive') + P(c, '48,60 32,52 36,64', 'sage') + P(c, mirror('48,60 32,52 36,64'), 'sage') + P(c, '48,70 36,66 40,74', 'jade') + P(c, mirror('48,70 36,66 40,74'), 'jade') +
      P(c, '48,14 55,25 48,32 41,25', 'red') + P(c, '48,46 55,39 48,32 41,39', 'red') + P(c, '32,32 41,25 48,32 41,39', 'red') + P(c, '64,32 55,25 48,32 55,39', 'red') +
      P(c, '36,20 44,22 41,25 38,27', 'ochre') + P(c, mirror('36,20 44,22 41,25 38,27'), 'ochre') + C(c, 48, 32, 4, 'gold'),
  },
  {
    id: 'rings', name: 'Coonley Rings', accent: 'blue',
    draw: (c) =>
      L('M38,12 V84 M12,52 H84 M64,12 V40', 1) +
      C(c, 38, 44, 15, 'red') + C(c, 38, 44, 8, 'gold') + C(c, 64, 30, 9, 'blue') + C(c, 60, 64, 11, 'gold') + C(c, 60, 64, 5, 'red') + C(c, 24, 70, 5, 'blue') +
      R(c, 72, 48, 8, 8, 'teal') + R(c, 18, 22, 6, 6, 'sky'),
  },
  {
    id: 'hummingbird', name: 'Hummingbird', accent: 'jade',
    draw: (c) =>
      P(c, '70,62 80,52 84,58 76,68', 'red') + P(c, '70,62 76,68 68,74', 'sage') +
      P(c, '46,44 38,20 54,40', 'sky') + P(c, '50,42 60,20 58,40', 'blue') +
      P(c, '38,48 56,40 63,46 55,55 42,55', 'jade') + C(c, 60, 40, 6.5, 'jade') + P(c, '65,38 82,31 66,41', 'ochre') +
      C(c, 62, 45.5, 2.5, 'red') + P(c, '40,51 26,60 31,49', 'teal') + C(c, 61.5, 38.5, 1.3, 'clear'),
  },
  {
    id: 'quail', name: 'Quail', accent: 'slate',
    draw: (c) =>
      R(c, 16, 74, 64, 6, 'olive') +
      D(c, 'M24,58 C24,44 40,38 56,42 C68,46 70,60 62,68 C54,74 34,74 24,58 Z', 'slate') +
      D(c, 'M40,64 C46,72 58,70 62,64 C56,60 46,60 40,64 Z', 'gold') +
      C(c, 60, 34, 8.5, 'slate') + D(c, 'M53,31 Q58,24 66,28 L60,31 Z', 'copper') + P(c, '61,30 62,13 67,14 64,29', 'plum') + P(c, '67,35 74,37 67,39', 'ochre') +
      L('M34,52 Q38,48 42,52 M44,50 Q48,46 52,50', 1),
  },
  {
    id: 'butterfly', name: 'Butterfly', accent: 'ochre',
    draw: (c) =>
      P(c, '46,44 22,20 14,42 32,52', 'ochre') + P(c, mirror('46,44 22,20 14,42 32,52'), 'ochre') +
      P(c, '46,50 28,56 26,74 42,66', 'red') + P(c, mirror('46,50 28,56 26,74 42,66'), 'red') +
      C(c, 26, 36, 4, 'cream') + C(c, 70, 36, 4, 'cream') + R(c, 45, 34, 6, 38, 'plum', 3) + L('M46,34 L40,22 M50,34 L56,22', 1.2),
  },
  {
    id: 'jackrabbit', name: 'Jackrabbit', accent: 'ochre',
    draw: (c) =>
      R(c, 14, 78, 68, 5, 'sage') +
      D(c, 'M43,40 L38,12 Q41,8 44,12 L48,38 Z', 'ochre') + D(c, 'M50,38 L57,12 Q60,9 62,13 L55,41 Z', 'ochre') + P(c, '42,30 40.5,16 44,28', 'rose') + P(c, '53,30 58,15 55,31', 'rose') +
      D(c, 'M38,54 C28,58 24,74 32,78 L66,78 C72,68 64,56 54,52 Z', 'copper') + C(c, 48, 46, 9.5, 'ochre') + C(c, 51, 44, 1.8, 'plum') + C(c, 28, 72, 4.5, 'cream'),
  },
  {
    id: 'moon', name: 'Moon & Stars', accent: 'gold',
    draw: (c) =>
      L('M24,30 L46,36 L30,58 M46,36 L70,24', 0.9) +
      D(c, 'M58,22 A24,24 0 1 0 74,64 A19,19 0 1 1 58,22 Z', 'gold') +
      P(c, star(24, 30, 6), 'clear') + P(c, star(46, 36, 4.5), 'gold') + P(c, star(30, 58, 4.5), 'clear') + P(c, star(70, 24, 5), 'clear') + P(c, star(66, 78, 3.5), 'sky'),
  },
  {
    id: 'lily', name: 'Water Lily', accent: 'rose',
    draw: (c) =>
      D(c, 'M48,62 L76,60 A28,12 0 1 1 48,50 Z', 'jade') +
      P(c, '48,24 54,42 48,52 42,42', 'cream') + P(c, '34,30 46,44 46,54 34,44', 'rose') + P(c, mirror('34,30 46,44 46,54 34,44'), 'rose') +
      P(c, '24,42 40,48 44,56 30,54', 'coral') + P(c, mirror('24,42 40,48 44,56 30,54'), 'coral') + C(c, 48, 50, 3, 'gold') +
      L('M14,80 H36 M54,82 H82', 1.2),
  },
  {
    id: 'ginkgo', name: 'Ginkgo', accent: 'gold',
    draw: (c) =>
      R(c, 46.5, 56, 3, 24, 'olive') +
      D(c, 'M48,58 C28,54 20,36 24,24 C34,28 42,28 46,22 L48,30 L50,22 C54,28 62,28 72,24 C76,36 68,54 48,58 Z', 'gold') +
      L('M48,58 L30,30 M48,58 L38,26 M48,58 L58,26 M48,58 L66,30', 1),
  },
  {
    id: 'pines', name: 'Pines', accent: 'teal',
    draw: (c) =>
      C(c, 70, 24, 5, 'clear') +
      P(c, '30,26 44,66 16,66', 'olive') + P(c, '52,14 70,64 34,64', 'jade') + P(c, '72,36 84,68 60,68', 'teal') +
      R(c, 28, 66, 4, 8, 'copper') + R(c, 50, 64, 4, 10, 'copper') + R(c, 70, 68, 4, 6, 'copper') + R(c, 12, 74, 72, 8, 'sage'),
  },
  {
    id: 'prairie-window', name: 'Prairie Window', accent: 'red',
    draw: (c) =>
      L('M30,12 V84 M66,12 V84 M12,30 H84 M12,66 H84', 1) +
      R(c, 30, 30, 22, 22, 'red') + R(c, 52, 44, 14, 22, 'ochre') + R(c, 38, 52, 14, 14, 'teal') + R(c, 18, 18, 8, 8, 'gold') + R(c, 70, 70, 8, 8, 'gold') +
      R(c, 70, 18, 8, 8, 'sky') + R(c, 18, 70, 8, 8, 'sky'),
  },
  {
    id: 'turtle', name: 'Turtle', accent: 'jade',
    draw: (c) =>
      C(c, 74, 48, 6, 'sage') + P(c, '24,36 30,30 34,38', 'sage') + P(c, '24,60 30,66 34,58', 'sage') + P(c, '62,34 68,28 70,38', 'sage') + P(c, '62,62 68,68 70,58', 'sage') +
      D(c, 'M22,48 C22,30 70,30 70,48 C70,66 22,66 22,48 Z', 'olive') +
      P(c, '40,40 52,40 56,48 52,56 40,56 36,48', 'jade') + P(c, '28,44 36,40 36,56 28,52', 'teal') + P(c, '64,44 56,40 56,56 64,52', 'teal') + P(c, '40,40 52,40 54,34 38,34', 'sage') + P(c, '40,56 52,56 54,62 38,62', 'sage'),
  },
  {
    id: 'hawk', name: 'Hawk', accent: 'copper',
    draw: (c) =>
      P(c, '48,34 12,44 20,50 46,44', 'copper') + P(c, mirror('48,34 12,44 20,50 46,44'), 'copper') +
      P(c, '46,44 20,50 26,56 46,50', 'ochre') + P(c, mirror('46,44 20,50 26,56 46,50'), 'ochre') +
      P(c, '44,48 52,48 56,72 48,78 40,72', 'cream') + P(c, '44,60 52,60 54,70 42,70', 'copper') + C(c, 48, 32, 5, 'ochre') + P(c, '46,27 50,27 48,22', 'gold'),
  },
  {
    id: 'agave', name: 'Agave', accent: 'teal',
    draw: (c) => {
      // broad leaves from the crown, each a pointed blade rotated about the base
      const blade = (deg: number, len: number, g: G) => `<g transform="rotate(${deg} 48 74)">${P(c, `44,74 47,${74 - len * 0.55} 48,${74 - len} 49,${74 - len * 0.55} 52,74`, g)}</g>`;
      const leaves: [number, number, G][] = [[-66, 40, 'sage'], [66, 40, 'sage'], [-46, 50, 'jade'], [46, 50, 'jade'], [-24, 56, 'teal'], [24, 56, 'teal'], [-10, 60, 'jade'], [10, 60, 'jade'], [0, 62, 'sage']];
      return leaves.map(([d, l, g]) => blade(d, l, g)).join('') + P(c, '48,12 50,8 52,12', 'red') + R(c, 18, 74, 60, 7, 'ochre');
    },
  },
  {
    id: 'lantern', name: 'Lantern', accent: 'red',
    draw: (c) =>
      L('M48,8 V18', 1.2) + R(c, 40, 18, 16, 6, 'plum', 1) + R(c, 40, 72, 16, 6, 'plum', 1) +
      D(c, 'M48,24 C22,26 22,70 48,72 C74,70 74,26 48,24 Z', 'red') +
      D(c, 'M48,24 C38,30 38,66 48,72 C58,66 58,30 48,24 Z', 'gold') + L('M34,36 Q48,40 62,36 M31,48 H65 M34,60 Q48,56 62,60', 1) + R(c, 46.5, 78, 3, 8, 'ochre'),
  },
  {
    id: 'dragonfly', name: 'Dragonfly', accent: 'sky',
    draw: (c) =>
      D(c, 'M46,36 C30,22 12,24 14,32 C16,40 34,40 46,38 Z', 'sky') + D(c, 'M50,36 C66,22 84,24 82,32 C80,40 62,40 50,38 Z', 'sky') +
      D(c, 'M46,42 C32,48 18,56 22,62 C26,66 40,52 46,44 Z', 'clear') + D(c, 'M50,42 C64,48 78,56 74,62 C70,66 56,52 50,44 Z', 'clear') +
      R(c, 45.5, 30, 5, 52, 'teal', 2.5) + C(c, 48, 28, 5, 'jade') + L('M20,30 H44 M76,30 H52', 0.9),
  },
  {
    id: 'rain', name: 'Monsoon', accent: 'sky',
    draw: (c) =>
      C(c, 66, 26, 10, 'gold') +
      R(c, 26, 58, 3, 12, 'blue') + R(c, 38, 62, 3, 14, 'teal') + R(c, 50, 58, 3, 12, 'blue') + R(c, 62, 62, 3, 14, 'teal') + R(c, 32, 76, 3, 8, 'sky') + R(c, 56, 76, 3, 8, 'sky') +
      C(c, 34, 46, 11, 'clear') + C(c, 50, 38, 14, 'clear') + C(c, 66, 48, 9, 'cream') + R(c, 22, 46, 52, 10, 'clear', 5),
  },
  {
    id: 'cat', name: 'Cat', accent: 'plum',
    draw: (c) =>
      D(c, 'M60,76 Q78,76 76,62 Q74,54 66,58', 'plum') +
      P(c, '30,78 36,46 60,46 66,78', 'plum') +
      P(c, '32,40 34,18 44,28 52,28 62,18 64,40 48,52', 'slate') + P(c, '36,24 41,29 37,32', 'rose') + P(c, '60,24 55,29 59,32', 'rose') +
      P(c, '38,34 45,36 40,38', 'gold') + P(c, '58,34 51,36 56,38', 'gold') + P(c, '46,42 50,42 48,45', 'rose'),
  },
  {
    id: 'elk', name: 'Elk', accent: 'copper',
    draw: (c) =>
      L('M38,36 L28,14 M32,22 L20,18 M30,18 L30,8 M58,36 L68,14 M64,22 L76,18 M66,18 L66,8', 3.2) +
      P(c, '36,38 60,38 54,72 48,78 42,72', 'copper') + P(c, '30,40 38,38 38,46', 'ochre') + P(c, '66,40 58,38 58,46', 'ochre') +
      P(c, '42,56 54,56 52,70 44,70', 'cream') + C(c, 43, 47, 2, 'plum') + C(c, 53, 47, 2, 'plum') + C(c, 48, 74, 2.5, 'plum'),
  },
];

/** stable ids: "<motif>" — the theme follows the app (night/day) unless an explicit "-day"/"-night" suffix is stored */
export const AVATARS: { id: string; name: string }[] = MOTIFS.map((m) => ({ id: m.id, name: m.name }));
export const AVATAR_COUNT = MOTIFS.length;

export function avatarById(id: string | undefined): Motif | undefined {
  // round 9: library avatars ("<style>:<seed>") are valid ids; server-side renders (the Jellyfin user picture) draw a
  // stand-in motif for them, the app draws the library art (web/src/art/libraryAvatars.ts)
  if (isLibraryAvatar(id)) return MOTIFS[fnv(id!) % MOTIFS.length];
  const base = (id ?? '').replace(/-(night|day)$/, '');
  return MOTIFS.find((m) => m.id === base);
}

// ---------- round 9: avatars from existing open-source art (bundled, rendered locally, no network) ----------
// DiceBear styles "notionists" (Zoish), "lorelei" (Lisa Wischofsky), "glass" and "shapes" (DiceBear) — all CC0 1.0;
// Boring Avatars "bauhaus" and "marble" (MIT) in the Taliesin palette. Stored as "<style>:<seed>".
export const AVATAR_STYLES = ['dicebear-notionists', 'dicebear-lorelei', 'dicebear-glass', 'dicebear-shapes', 'boring-bauhaus', 'boring-marble'] as const;
export type AvatarStyle = (typeof AVATAR_STYLES)[number];
export const AVATAR_STYLE_NAMES: Record<AvatarStyle, string> = {
  'dicebear-notionists': 'Sketches',
  'dicebear-lorelei': 'Portraits',
  'dicebear-glass': 'Glass',
  'dicebear-shapes': 'Shapes',
  'boring-bauhaus': 'Bauhaus',
  'boring-marble': 'Marble',
};
const LIB_RE = /^(dicebear-(notionists|lorelei|glass|shapes)|boring-(bauhaus|marble)):[a-z0-9-]{1,40}$/;
export function isLibraryAvatar(id: string | undefined): boolean {
  return !!id && LIB_RE.test(id);
}
const SEEDS = ['taliesin', 'robie', 'fallingwater', 'hollyhock', 'usonia', 'prairie', 'coonley', 'unity', 'ennis', 'darwin', 'martin', 'dana', 'imperial', 'storer', 'millard', 'freeman', 'larkin', 'midway', 'johnson', 'wingspread', 'kentuck', 'pope', 'zimmerman', 'gordon', 'jacobs', 'westcott', 'heurtley', 'winslow', 'cheney', 'thomas', 'hanna', 'walker', 'price', 'beth', 'marin', 'annunciation'];
/** the 36 avatars the picker offers: six per style */
export const CURATED_AVATARS: string[] = AVATAR_STYLES.flatMap((st, i) => SEEDS.slice(i * 6, i * 6 + 6).map((seed) => `${st}:${seed}`));

function fnv(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return h >>> 0;
}

/** what to draw for a profile: its library avatar, or (a legacy art-glass id / none) a stable curated default */
export function libraryAvatarFor(id: string | undefined, name: string): string {
  if (isLibraryAvatar(id)) return id!;
  // defaults are characters (Sketches / Portraits), not the abstract styles
  return CURATED_AVATARS[fnv(id ? `legacy:${id.replace(/-(night|day)$/, '')}` : `name:${name}`) % 12];
}

/** A deterministic default for profiles that never picked one (by name). */
export function defaultAvatarFor(seed: string): string {
  let h = 2166136261;
  for (let i = 0; i < seed.length; i++) h = Math.imul(h ^ seed.charCodeAt(i), 16777619);
  return MOTIFS[(h >>> 0) % MOTIFS.length].id;
}

export function avatarAccent(id: string, theme: AvatarTheme = 'night'): string {
  const m = avatarById(id) ?? MOTIFS[0];
  return theme === 'night' ? mix(GLASS[m.accent], '#ffffff', 0.12) : GLASS[m.accent];
}

const SQUIRCLE = 'M48,0 C9,0 0,9 0,48 C0,87 9,96 48,96 C87,96 96,87 96,48 C96,9 87,0 48,0 Z';

/**
 * The SVG for an avatar. `uid` must be unique per instance on a page (gradient ids). `size` is only the width/height
 * attributes; the drawing is a 96×96 viewBox.
 */
export function avatarSvg(id: string, o: { theme?: AvatarTheme; uid?: string; size?: number; title?: string } = {}): string {
  const m = avatarById(id) ?? MOTIFS[0];
  const theme: AvatarTheme = o.theme ?? (/-day$/.test(id) ? 'day' : 'night');
  const uid = (o.uid ?? `av-${m.id}-${theme}`).replace(/[^\w-]/g, '');
  const ctx: Ctx = { uid, theme, used: new Set() };
  const body = m.draw(ctx);
  const lead = LEAD[theme];
  const lift = theme === 'night' ? 0.14 : 0;
  const grads = [...ctx.used]
    .map((g) => {
      const base = mix(GLASS[g], '#ffffff', lift);
      return `<linearGradient id="${uid}-${g}" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="${mix(base, '#ffffff', 0.32)}"/><stop offset="0.55" stop-color="${base}"/><stop offset="1" stop-color="${mix(base, '#000000', 0.26)}"/></linearGradient>`;
    })
    .join('');
  const [g0, g1] = GROUND[theme];
  const size = o.size ? ` width="${o.size}" height="${o.size}"` : '';
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 96 96"${size} role="img" aria-label="${(o.title ?? m.name).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;')}">` +
    `<defs><clipPath id="${uid}-clip"><path d="${SQUIRCLE}"/></clipPath>` +
    `<linearGradient id="${uid}-ground" x1="0" y1="0" x2="0.3" y2="1"><stop offset="0" stop-color="${g0}"/><stop offset="1" stop-color="${g1}"/></linearGradient>` +
    `<linearGradient id="${uid}-sheen" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#fff" stop-opacity="${theme === 'night' ? 0.16 : 0.34}"/><stop offset="0.42" stop-color="#fff" stop-opacity="0"/><stop offset="0.8" stop-color="#fff" stop-opacity="0"/><stop offset="1" stop-color="#fff" stop-opacity="${theme === 'night' ? 0.06 : 0.12}"/></linearGradient>` +
    grads +
    `</defs><g clip-path="url(#${uid}-clip)">` +
    `<rect width="96" height="96" fill="url(#${uid}-ground)"/>` +
    // the Prairie window behind every motif: a border band and two quiet verticals
    `<g fill="none" stroke="${GRID[theme]}" stroke-width="1"><rect x="6.5" y="6.5" width="83" height="83" rx="14"/><path d="M6.5,20 H89.5 M6.5,76 H89.5"/></g>` +
    `<g stroke="${lead}" stroke-width="${sw}" stroke-linejoin="round" stroke-linecap="round">${body}</g>` +
    `<rect width="96" height="96" fill="url(#${uid}-sheen)"/>` +
    `</g><path d="${SQUIRCLE}" fill="none" stroke="${lead}" stroke-width="3"/>` +
    `<path d="M48,2.2 C11,2.2 2.2,11 2.2,48" fill="none" stroke="#fff" stroke-opacity="${theme === 'night' ? 0.18 : 0.5}" stroke-width="1"/>` +
    `</svg>`
  );
}

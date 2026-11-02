// The art behind every studio / service tile on the Home shelf: one original SVG scene per brand, drawn in that house's
// own visual language (Disney's night-blue sparkle sky, Pixar's cloud sky, Star Wars' hyperspace, Lionsgate's gold bars …)
// — never a frame from one of its films. The brand's real logo sits on top (TMDB), the liquid-glass rim and sheen over it
// (brands.css). Drawn in SVG: nothing to download, nothing stored, crisp at any size, one paint on a TV.
import type { ReactNode } from 'react';

const W = 320;
const H = 180;

/** deterministic scatter (no Math.random: the same tile paints the same every time, in tests too) */
function scatter(n: number, seed: number, x0 = 0, x1 = W, y0 = 0, y1 = H): [number, number, number][] {
  let s = seed;
  const r = () => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296);
  return Array.from({ length: n }, () => [x0 + r() * (x1 - x0), y0 + r() * (y1 - y0), 0.4 + r() * 1.3]);
}

const Stars = ({ n = 40, seed = 7, fill = '#fff', o = 0.85, y1 = H, big = 1 }: { n?: number; seed?: number; fill?: string; o?: number; y1?: number; big?: number }) => (
  <>
    {scatter(n, seed, 0, W, 0, y1).map(([x, y, r], i) => (
      <circle key={i} cx={x} cy={y} r={r * big} fill={fill} opacity={o * (0.4 + (r % 1) * 0.6)} />
    ))}
  </>
);

const Spark = ({ x, y, r, fill = '#fff', o = 0.95 }: { x: number; y: number; r: number; fill?: string; o?: number }) => (
  <path d={`M${x} ${y - r}L${x + r * 0.22} ${y - r * 0.22}L${x + r} ${y}L${x + r * 0.22} ${y + r * 0.22}L${x} ${y + r}L${x - r * 0.22} ${y + r * 0.22}L${x - r} ${y}L${x - r * 0.22} ${y - r * 0.22}Z`} fill={fill} opacity={o} />
);

const Cloud = ({ x, y, s = 1, fill = '#fff', o = 1 }: { x: number; y: number; s?: number; fill?: string; o?: number }) => (
  <g transform={`translate(${x} ${y}) scale(${s})`} fill={fill} opacity={o}>
    <circle cx="0" cy="0" r="16" />
    <circle cx="20" cy="-8" r="21" />
    <circle cx="46" cy="-2" r="17" />
    <circle cx="64" cy="4" r="12" />
    <rect x="-14" y="2" width="90" height="14" rx="7" />
  </g>
);

const Grad = ({ id, stops, x2 = 0, y2 = 1 }: { id: string; stops: [number, string][]; x2?: number; y2?: number }) => (
  <linearGradient id={id} x1="0" y1="0" x2={x2} y2={y2}>
    {stops.map(([o, c], i) => (
      <stop key={i} offset={o} stopColor={c} />
    ))}
  </linearGradient>
);

const Radial = ({ id, cx = 0.5, cy = 0.5, r = 0.7, stops }: { id: string; cx?: number; cy?: number; r?: number; stops: [number, string, number?][] }) => (
  <radialGradient id={id} cx={cx} cy={cy} r={r}>
    {stops.map(([o, c, a], i) => (
      <stop key={i} offset={o} stopColor={c} stopOpacity={a ?? 1} />
    ))}
  </radialGradient>
);

const fan = (cx: number, cy: number, n: number, from: number, to: number, len: number) =>
  Array.from({ length: n }, (_, i) => {
    const a = ((from + ((to - from) * i) / Math.max(1, n - 1)) * Math.PI) / 180;
    return [cx, cy, cx + Math.cos(a) * len, cy + Math.sin(a) * len] as const;
  });

function Scene({ id, look }: { id: string; look?: { accent: string; deep: string } }): ReactNode {
  const u = (s: string) => `bsc-${id}-${s}`;
  switch (id) {
    case 'disney':
      return (
        <>
          <defs>
            <Radial id={u('g')} cx={0.5} cy={0.95} r={0.95} stops={[[0, '#3b6bff'], [0.45, '#17308f'], [1, '#050b2b']]} />
          </defs>
          <rect width={W} height={H} fill={`url(#${u('g')})`} />
          <Stars n={46} seed={11} fill="#cfe0ff" />
          <path d="M-10 128C60 40 190 10 330 56" stroke="#fff" strokeWidth="1.4" fill="none" opacity="0.55" strokeDasharray="1 7" strokeLinecap="round" />
          <path d="M-10 134C70 52 200 22 330 70" stroke="#ffe9a8" strokeWidth="2.2" fill="none" opacity="0.5" strokeDasharray="1 11" strokeLinecap="round" />
          {[[52, 88, 7], [118, 52, 9], [196, 32, 6], [270, 52, 8], [236, 20, 4]].map(([x, y, r], i) => (
            <Spark key={i} x={x!} y={y!} r={r!} fill={i % 2 ? '#ffe9a8' : '#fff'} />
          ))}
          <path d="M96 180v-44l6-8v-16l5-8 5 8v16l6 8v-30l6-10 6 10v30l8-14 8 14v14l6-10 6 10 6 6v48z" fill="#070d33" opacity="0.92" />
          <path d="M150 180v-60l10-22 10 22v60z" fill="#0b1342" />
        </>
      );
    case 'marvel':
      return (
        <>
          <defs>
            <Grad id={u('g')} stops={[[0, '#e62429'], [1, '#6b0a10']]} x2={1} y2={1} />
            <pattern id={u('p')} width="9" height="9" patternUnits="userSpaceOnUse" patternTransform="rotate(30)">
              <circle cx="4.5" cy="4.5" r="2" fill="#000" opacity="0.28" />
            </pattern>
          </defs>
          <rect width={W} height={H} fill={`url(#${u('g')})`} />
          <rect width={W} height={H} fill={`url(#${u('p')})`} />
          <path d="M-10 150L110 -10h60L40 190z" fill="#000" opacity="0.18" />
          <path d="M190 190L330 30v70L250 190z" fill="#000" opacity="0.22" />
          <path d="M210 -10h50L120 190H70z" fill="#fff" opacity="0.07" />
        </>
      );
    case 'pixar':
      return (
        <>
          <defs>
            <Grad id={u('g')} stops={[[0, '#2b8cf0'], [0.7, '#8fd3ff'], [1, '#d8f1ff']]} />
          </defs>
          <rect width={W} height={H} fill={`url(#${u('g')})`} />
          <Cloud x={20} y={52} s={1.1} o={0.95} />
          <Cloud x={186} y={36} s={0.9} o={0.9} />
          <Cloud x={120} y={118} s={1.25} o={0.98} />
          <Cloud x={250} y={134} s={0.85} o={0.95} />
          <Cloud x={-20} y={150} s={0.9} o={0.9} />
        </>
      );
    case 'starwars':
      return (
        <>
          <rect width={W} height={H} fill="#03040a" />
          <Stars n={70} seed={3} fill="#fff" o={0.9} />
          {fan(160, 90, 44, 0, 359, 220).map(([x1, y1, x2, y2], i) => (
            <line key={i} x1={x1 + (x2 - x1) * 0.18} y1={y1 + (y2 - y1) * 0.18} x2={x1 + (x2 - x1) * (0.32 + ((i * 37) % 10) / 40)} y2={y1 + (y2 - y1) * (0.32 + ((i * 37) % 10) / 40)} stroke={i % 5 === 0 ? '#ffd84a' : '#bcd4ff'} strokeWidth={i % 3 ? 0.7 : 1.4} opacity="0.7" strokeLinecap="round" />
          ))}
          <circle cx="160" cy="90" r="46" fill="#9fc0ff" opacity="0.07" />
        </>
      );
    case 'natgeo':
      return (
        <>
          <defs>
            <Grad id={u('g')} stops={[[0, '#caa24a'], [0.55, '#7a5a1c'], [1, '#1b1500']]} />
          </defs>
          <rect width={W} height={H} fill={`url(#${u('g')})`} />
          <circle cx="226" cy="54" r="22" fill="#ffe7a0" opacity="0.8" />
          <path d="M0 126L58 70l34 34 52-52 54 62 40-30 82 62v34H0z" fill="#2c2008" opacity="0.88" />
          <path d="M0 150l70-34 46 22 70-40 70 40 64-14v56H0z" fill="#120d03" />
          <rect x="9" y="9" width={W - 18} height={H - 18} rx="3" fill="none" stroke="#ffcc00" strokeWidth="5" />
        </>
      );
    case 'netflix':
      return (
        <>
          <defs>
            <Radial id={u('g')} cx={0.5} cy={0.55} r={0.8} stops={[[0, '#4a0a10'], [0.6, '#16070a'], [1, '#050505']]} />
            <linearGradient id={u('s')} x1="0" y1="0" x2="1" y2="0">
              <stop offset="0" stopColor="#e50914" stopOpacity="0" />
              <stop offset="0.5" stopColor="#ff4d57" stopOpacity="0.95" />
              <stop offset="1" stopColor="#e50914" stopOpacity="0" />
            </linearGradient>
          </defs>
          <rect width={W} height={H} fill={`url(#${u('g')})`} />
          {[44, 70, 96, 122, 148].map((y, i) => (
            <rect key={y} x="-10" y={y} width={W + 20} height={i % 2 ? 2 : 3.5} fill={`url(#${u('s')})`} opacity={0.32 + (i % 3) * 0.14} />
          ))}
          <ellipse cx="160" cy="96" rx="130" ry="34" fill="#e50914" opacity="0.18" />
        </>
      );
    case 'max':
      return (
        <>
          <defs>
            <Grad id={u('g')} stops={[[0, '#3a1a8a'], [1, '#0b0420']]} x2={1} y2={1} />
            <pattern id={u('p')} width="4" height="4" patternUnits="userSpaceOnUse">
              <rect width="2" height="2" fill="#fff" opacity="0.07" />
              <rect x="2" y="2" width="2" height="2" fill="#fff" opacity="0.05" />
            </pattern>
          </defs>
          <rect width={W} height={H} fill={`url(#${u('g')})`} />
          <rect width={W} height={H} fill={`url(#${u('p')})`} />
          <circle cx="250" cy="40" r="80" fill="#9b6bff" opacity="0.28" />
          <circle cx="40" cy="170" r="70" fill="#5a2bff" opacity="0.25" />
        </>
      );
    case 'appletv':
      return (
        <>
          <rect width={W} height={H} fill="#0a0a0c" />
          <defs>
            <Radial id={u('a')} stops={[[0, '#6b8cff', 0.55], [1, '#6b8cff', 0]]} />
            <Radial id={u('b')} stops={[[0, '#ff6bb0', 0.45], [1, '#ff6bb0', 0]]} />
            <Radial id={u('c')} stops={[[0, '#5de0c4', 0.4], [1, '#5de0c4', 0]]} />
          </defs>
          <circle cx="70" cy="50" r="110" fill={`url(#${u('a')})`} />
          <circle cx="250" cy="70" r="100" fill={`url(#${u('b')})`} />
          <circle cx="160" cy="170" r="110" fill={`url(#${u('c')})`} />
        </>
      );
    case 'prime':
      return (
        <>
          <defs>
            <Grad id={u('g')} stops={[[0, '#0a4d73'], [1, '#021019']]} />
          </defs>
          <rect width={W} height={H} fill={`url(#${u('g')})`} />
          <path d="M20 104Q160 188 300 90" stroke="#00a8e1" strokeWidth="7" fill="none" strokeLinecap="round" opacity="0.9" />
          <path d="M20 104Q160 188 300 90" stroke="#9be6ff" strokeWidth="1.6" fill="none" strokeLinecap="round" opacity="0.8" />
          <circle cx="290" cy="40" r="60" fill="#00a8e1" opacity="0.14" />
        </>
      );
    case 'hulu':
      return (
        <>
          <defs>
            <Grad id={u('g')} stops={[[0, '#1ce783'], [1, '#04301d']]} x2={1} y2={1} />
          </defs>
          <rect width={W} height={H} fill={`url(#${u('g')})`} />
          {[0, 1, 2, 3, 4].map((i) => (
            <path key={i} d={`M${-40 + i * 80} 190L${60 + i * 80} -10h34L${-6 + i * 80} 190z`} fill="#000" opacity={0.1 + (i % 2) * 0.1} />
          ))}
        </>
      );
    case 'paramount':
      return (
        <>
          <defs>
            <Grad id={u('g')} stops={[[0, '#1e4fd6'], [1, '#06143a']]} />
          </defs>
          <rect width={W} height={H} fill={`url(#${u('g')})`} />
          <Stars n={26} seed={21} y1={90} />
          <path d="M-10 180L90 70l40 46 54-84 70 106 40-34 80 76z" fill="#0a2468" opacity="0.9" />
          <path d="M-10 190l80-60 50 30 70-70 60 80 50-30 70 50v10z" fill="#050f2e" />
        </>
      );
    case 'peacock':
      return (
        <>
          <rect width={W} height={H} fill="#0e0818" />
          {fan(160, 200, 11, 200, 340, 190).map(([x1, y1, x2, y2], i) => (
            <path key={i} d={`M${x1} ${y1}L${x2 - 12} ${y2}Q${x2} ${y2 - 18} ${x2 + 12} ${y2}z`} fill={['#ffb000', '#ff5a3c', '#e83e8c', '#8b5cf6', '#2f7bff', '#12c4a6', '#8bd450'][i % 7]} opacity="0.88" />
          ))}
          <circle cx="160" cy="200" r="34" fill="#0e0818" />
        </>
      );
    case 'dc':
      return (
        <>
          <defs>
            <Grad id={u('g')} stops={[[0, '#1b3a8a'], [1, '#050a1c']]} />
          </defs>
          <rect width={W} height={H} fill={`url(#${u('g')})`} />
          <path d="M120 180L240 -10h30L140 180z" fill="#fff" opacity="0.13" />
          <circle cx="252" cy="26" r="20" fill="#fff" opacity="0.2" />
          <Stars n={20} seed={5} y1={70} />
          <path d="M0 180v-70h22v-18h18v30h16v-44l10-12 10 12v60h18v-38h20v20h16v-52h26v52h14v-26h20v40h18v-60h20v66h28v-40h16v72z" fill="#04060f" />
        </>
      );
    case 'ghibli':
      return (
        <>
          <defs>
            <Grad id={u('g')} stops={[[0, '#4a9ce0'], [0.65, '#a9dcf5'], [1, '#f2f2d8']]} />
          </defs>
          <rect width={W} height={H} fill={`url(#${u('g')})`} />
          <Cloud x={26} y={58} s={1.4} />
          <Cloud x={170} y={40} s={1.1} o={0.95} />
          <Cloud x={230} y={96} s={0.9} o={0.9} />
          <path d="M0 140C60 112 120 126 180 118S280 108 320 126V180H0z" fill="#5fae6a" />
          <path d="M0 160C70 140 140 156 210 148S290 142 320 154V180H0z" fill="#3d8a52" />
        </>
      );
    case 'dreamworks':
      return (
        <>
          <defs>
            <Grad id={u('g')} stops={[[0, '#0a2a6a'], [1, '#04102e']]} />
            <Radial id={u('m')} stops={[[0, '#fff', 0.9], [0.5, '#bfe4ff', 0.35], [1, '#bfe4ff', 0]]} />
          </defs>
          <rect width={W} height={H} fill={`url(#${u('g')})`} />
          <Stars n={34} seed={9} y1={110} />
          <circle cx="210" cy="64" r="64" fill={`url(#${u('m')})`} />
          <circle cx="210" cy="64" r="30" fill="#f4faff" />
          <path d="M0 128h320v52H0z" fill="#06194a" />
          {[0, 1, 2, 3].map((i) => (
            <path key={i} d={`M${60 + i * 30} ${138 + i * 9}Q${160} ${132 + i * 9} ${260 - i * 30} ${138 + i * 9}`} stroke="#8fd0ff" strokeWidth="1.4" fill="none" opacity={0.5 - i * 0.1} />
          ))}
        </>
      );
    case 'a24':
      return (
        <>
          <defs>
            <Grad id={u('g')} stops={[[0, '#2a2a28'], [1, '#0b0b0b']]} x2={1} y2={1} />
            <Radial id={u('l')} cx={0.9} cy={0.1} r={0.9} stops={[[0, '#ffe6b0', 0.4], [1, '#ffe6b0', 0]]} />
          </defs>
          <rect width={W} height={H} fill={`url(#${u('g')})`} />
          <rect width={W} height={H} fill={`url(#${u('l')})`} />
          <Stars n={140} seed={31} fill="#fff" o={0.22} big={0.8} />
          <rect x="14" y="14" width={W - 28} height={H - 28} fill="none" stroke="#f4f4f0" strokeWidth="0.8" opacity="0.4" />
        </>
      );
    case 'blumhouse':
      return (
        <>
          <defs>
            <Grad id={u('g')} stops={[[0, '#2a0508'], [1, '#050102']]} />
            <Grad id={u('d')} stops={[[0, '#ff4d4d'], [1, '#ff4d4d00']]} x2={1} y2={0} />
          </defs>
          <rect width={W} height={H} fill={`url(#${u('g')})`} />
          <path d="M150 0h26l36 180h-98z" fill={`url(#${u('d')})`} opacity="0.55" />
          <rect x="148" y="0" width="6" height="180" fill="#ffdada" opacity="0.8" />
          <Stars n={22} seed={2} fill="#ff6b6b" o={0.25} />
        </>
      );
    case 'warner':
      return (
        <>
          <defs>
            <Grad id={u('g')} stops={[[0, '#0a2a78'], [1, '#02081f']]} />
          </defs>
          <rect width={W} height={H} fill={`url(#${u('g')})`} />
          {[-40, 30, 100].map((o, i) => (
            <path key={i} d={`M${60 + o + i * 70} 190L${150 + o + i * 70} -10h22L${96 + o + i * 70} 190z`} fill="#ffd877" opacity={0.18 + i * 0.03} />
          ))}
          <Cloud x={-10} y={150} s={1.5} fill="#cfe0ff" o={0.35} />
          <Cloud x={200} y={160} s={1.4} fill="#cfe0ff" o={0.3} />
          <Stars n={20} seed={13} y1={80} />
        </>
      );
    case 'universal':
      return (
        <>
          <defs>
            <Radial id={u('g')} cx={0.5} cy={0.55} r={0.85} stops={[[0, '#2c6cff'], [0.5, '#10358f'], [1, '#030a26']]} />
          </defs>
          <rect width={W} height={H} fill={`url(#${u('g')})`} />
          <Stars n={44} seed={17} />
          <g fill="none" stroke="#cfe0ff" opacity="0.55">
            <circle cx="160" cy="94" r="62" strokeWidth="1.2" />
            <ellipse cx="160" cy="94" rx="62" ry="22" strokeWidth="1" />
            <ellipse cx="160" cy="94" rx="22" ry="62" strokeWidth="1" />
            <ellipse cx="160" cy="94" rx="120" ry="30" strokeWidth="1.4" transform="rotate(-18 160 94)" stroke="#ffe9a8" />
          </g>
        </>
      );
    case 'paramountpics':
      return (
        <>
          <defs>
            <Grad id={u('g')} stops={[[0, '#26276e'], [1, '#080a2a']]} />
          </defs>
          <rect width={W} height={H} fill={`url(#${u('g')})`} />
          {Array.from({ length: 22 }, (_, i) => {
            const a = Math.PI + (i / 21) * Math.PI;
            return <Spark key={i} x={160 + Math.cos(a) * 118} y={150 + Math.sin(a) * 104} r={i % 2 ? 4 : 6} fill="#ffe9a8" />;
          })}
          <path d="M70 180L160 52l90 128z" fill="#f2f6ff" opacity="0.92" />
          <path d="M160 52l90 128h-64z" fill="#aab8e8" opacity="0.8" />
          <path d="M122 100l38-48 38 48-20 -10-18 14-18-14z" fill="#fff" />
        </>
      );
    case 'sony':
      return (
        <>
          <defs>
            <Grad id={u('g')} stops={[[0, '#6a35d6'], [1, '#0d0a3a']]} x2={1} y2={1} />
          </defs>
          <rect width={W} height={H} fill={`url(#${u('g')})`} />
          <path d="M0 0L130 0 60 110z" fill="#fff" opacity="0.08" />
          <path d="M130 0L260 40 150 180 60 110z" fill="#000" opacity="0.18" />
          <path d="M260 40L320 0v180H150z" fill="#ff4fa8" opacity="0.18" />
          <path d="M0 180L60 110l90 70z" fill="#6ec6ff" opacity="0.16" />
        </>
      );
    case 'fox':
      return (
        <>
          <defs>
            <Grad id={u('g')} stops={[[0, '#10286a'], [1, '#030a22']]} />
          </defs>
          <rect width={W} height={H} fill={`url(#${u('g')})`} />
          {fan(160, 188, 9, 205, 335, 230).map(([x1, y1, x2, y2], i) => (
            <path key={i} d={`M${x1 - 3} ${y1}L${x2 - 6} ${y2}L${x2 + 6} ${y2}L${x1 + 3} ${y1}z`} fill="#ffd877" opacity="0.2" />
          ))}
          <path d="M96 188h128v-12h-14v-12h-16v-12h-16v-12h-16v12h-16v12h-16v12h-14z" fill="#d6a53a" opacity="0.9" />
        </>
      );
    case 'searchlight':
      return (
        <>
          <defs>
            <Grad id={u('g')} stops={[[0, '#1a1208'], [1, '#050403']]} />
            <Grad id={u('c')} stops={[[0, '#ffd27a'], [1, '#ffd27a00']]} />
          </defs>
          <rect width={W} height={H} fill={`url(#${u('g')})`} />
          <path d="M-20 190L120 -10h110L340 190z" fill={`url(#${u('c')})`} opacity="0.34" />
          <ellipse cx="160" cy="176" rx="130" ry="12" fill="#ffd27a" opacity="0.4" />
        </>
      );
    case 'lionsgate':
      return (
        <>
          <rect width={W} height={H} fill="#060505" />
          <defs>
            <Grad id={u('g')} stops={[[0, '#f5d78b'], [1, '#8a6420']]} />
          </defs>
          {Array.from({ length: 13 }, (_, i) => (
            <rect key={i} x={14 + i * 23.5} y={i % 2 ? 22 : 0} width="7" height={H} fill={`url(#${u('g')})`} opacity={0.35 + (i % 3) * 0.12} />
          ))}
          <rect x="0" y="146" width={W} height="6" fill={`url(#${u('g')})`} opacity="0.7" />
        </>
      );
    case 'mgm':
      return (
        <>
          <defs>
            <Radial id={u('g')} cx={0.5} cy={0.45} r={0.8} stops={[[0, '#33260a'], [0.6, '#120d04'], [1, '#050403']]} />
          </defs>
          <rect width={W} height={H} fill={`url(#${u('g')})`} />
          {fan(160, 200, 24, -150, -30, 260).map(([x1, y1, x2, y2], i) => (
            <line key={i} x1={x1} y1={y1} x2={x2} y2={y2} stroke="#f5d78b" strokeWidth="3" opacity={i % 2 ? 0.16 : 0.07} />
          ))}
          <rect x="8" y="8" width={W - 16} height={H - 16} rx="4" fill="none" stroke="#f5d78b" strokeWidth="1" opacity="0.35" />
        </>
      );
    case 'illumination':
      return (
        <>
          <defs>
            <Radial id={u('g')} cx={0.5} cy={0.5} r={0.75} stops={[[0, '#ffe93a'], [1, '#ff9a1f']]} />
          </defs>
          <rect width={W} height={H} fill={`url(#${u('g')})`} />
          {fan(160, 90, 24, 0, 345, 260).map(([x1, y1, x2, y2], i) => (
            <line key={i} x1={x1} y1={y1} x2={x2} y2={y2} stroke="#fff" strokeWidth="9" opacity={i % 2 ? 0.14 : 0.04} />
          ))}
          <Cloud x={-10} y={160} s={1.2} o={0.95} />
          <Cloud x={220} y={150} s={1.1} o={0.95} />
        </>
      );
    case 'neon':
      return (
        <>
          <rect width={W} height={H} fill="#07040d" />
          <g fill="none" strokeLinecap="round">
            <path d="M-10 130L90 40l70 70 80-90 90 110" stroke="#ff2e93" strokeWidth="9" opacity="0.28" />
            <path d="M-10 130L90 40l70 70 80-90 90 110" stroke="#ff7ac0" strokeWidth="2.4" />
            <path d="M-10 160L110 90l60 40 70-60 90 70" stroke="#2ee6ff" strokeWidth="9" opacity="0.22" />
            <path d="M-10 160L110 90l60 40 70-60 90 70" stroke="#9af3ff" strokeWidth="2.2" />
          </g>
        </>
      );
    case 'amblin':
      return (
        <>
          <defs>
            <Grad id={u('g')} stops={[[0, '#1d1450'], [0.55, '#c0476a'], [1, '#ffb066']]} />
          </defs>
          <rect width={W} height={H} fill={`url(#${u('g')})`} />
          <circle cx="206" cy="78" r="46" fill="#fff4d6" opacity="0.95" />
          <Stars n={22} seed={4} y1={60} />
          <path d="M0 180v-34l16-14 8 12 18-24 14 22 20-12 12 16 22-18 16 20 24-14 18 16 20-12 20 16 24-12 18 14 30-18 24 26v44z" fill="#0b0618" />
        </>
      );
    case 'laika':
      return (
        <>
          <defs>
            <Grad id={u('g')} stops={[[0, '#0f6f78'], [1, '#2a1432']]} x2={1} y2={1} />
            <pattern id={u('p')} width="6" height="6" patternUnits="userSpaceOnUse">
              <path d="M0 6L6 0" stroke="#fff" strokeWidth="0.6" opacity="0.1" />
            </pattern>
          </defs>
          <rect width={W} height={H} fill={`url(#${u('g')})`} />
          <rect width={W} height={H} fill={`url(#${u('p')})`} />
          <path d="M-10 70C80 40 160 110 330 60" stroke="#ff9a52" strokeWidth="2.4" fill="none" strokeDasharray="7 6" strokeLinecap="round" />
          <path d="M-10 126C100 96 190 150 330 112" stroke="#ffd2a0" strokeWidth="2" fill="none" strokeDasharray="5 6" strokeLinecap="round" />
          <circle cx="262" cy="40" r="24" fill="#ff9a52" opacity="0.5" />
        </>
      );
    case 'legendary':
      return (
        <>
          <defs>
            <Grad id={u('g')} stops={[[0, '#1a1409'], [1, '#050403']]} />
            <Radial id={u('f')} stops={[[0, '#ffe3a0', 0.9], [1, '#ffe3a0', 0]]} />
          </defs>
          <rect width={W} height={H} fill={`url(#${u('g')})`} />
          <ellipse cx="160" cy="92" rx="190" ry="10" fill={`url(#${u('f')})`} />
          <circle cx="160" cy="92" r="46" fill={`url(#${u('f')})`} opacity="0.5" />
          <path d="M-10 160L330 60" stroke="#ffd27a" strokeWidth="1" opacity="0.5" />
        </>
      );
    case 'focus':
      return (
        <>
          <defs>
            <Grad id={u('g')} stops={[[0, '#3b4a63'], [1, '#0e131c']]} x2={1} y2={1} />
          </defs>
          <rect width={W} height={H} fill={`url(#${u('g')})`} />
          {scatter(18, 41, 0, W, 0, H).map(([x, y, r], i) => (
            <circle key={i} cx={x} cy={y} r={8 + r * 14} fill={['#ffe3a8', '#a8c8ff', '#fff'][i % 3]} opacity={0.08 + (r % 1) * 0.14} />
          ))}
        </>
      );
    case 'fx':
      return (
        <>
          <rect width={W} height={H} fill="#0a0a0c" />
          <path d="M-10 190L120 -10h80L70 190z" fill="#fff" opacity="0.1" />
          <path d="M150 190L280 -10h50L200 190z" fill="#ff6a1a" opacity="0.55" />
          <path d="M210 190L330 6v60L250 190z" fill="#fff" opacity="0.06" />
        </>
      );
    case 'amc':
      return (
        <>
          <defs>
            <Grad id={u('g')} stops={[[0, '#7a0f1c'], [1, '#14040a']]} />
          </defs>
          <rect width={W} height={H} fill={`url(#${u('g')})`} />
          {[24, 142].map((y) => (
            <g key={y}>
              <rect x="0" y={y} width={W} height="14" fill="#000" opacity="0.6" />
              {Array.from({ length: 22 }, (_, i) => (
                <rect key={i} x={6 + i * 15} y={y + 4} width="8" height="6" rx="1" fill="#f6d3d6" opacity="0.7" />
              ))}
            </g>
          ))}
          <rect x="60" y="52" width="200" height="76" fill="#000" opacity="0.28" />
        </>
      );
    case 'bbc':
      return (
        <>
          <rect width={W} height={H} fill="#0b0b0d" />
          {[0, 1, 2].map((i) => (
            <rect key={i} x={54 + i * 76} y="40" width="66" height="100" rx="3" fill={['#2e2e33', '#d8d8de', '#2e2e33'][i]} opacity={i === 1 ? 0.16 : 0.9} />
          ))}
          <rect x="0" y="154" width={W} height="2" fill="#fff" opacity="0.4" />
        </>
      );
    case 'adultswim':
      return (
        <>
          <rect width={W} height={H} fill="#000" />
          {Array.from({ length: 12 }, (_, i) => (
            <rect key={i} x="0" y={i * 15 + 2} width={W} height={i % 3 === 0 ? 7 : 2} fill="#fff" opacity={i % 3 === 0 ? 0.18 : 0.08} />
          ))}
          <rect x="226" y="30" width="62" height="62" fill="#fff" opacity="0.12" />
          <rect x="30" y="110" width="40" height="40" fill="#fff" opacity="0.1" />
        </>
      );
    case 'nickelodeon':
      return (
        <>
          <defs>
            <Grad id={u('g')} stops={[[0, '#ff9a1a'], [1, '#e85d00']]} x2={1} y2={1} />
          </defs>
          <rect width={W} height={H} fill={`url(#${u('g')})`} />
          <path d="M44 40c24-18 60-6 62 16 22 2 34 26 14 40 8 22-24 36-44 22-22 14-56-2-48-26-18-18-4-44 16-52z" fill="#ffd35c" opacity="0.5" />
          <path d="M214 96c22-14 54-4 56 18 20 4 28 26 10 36-2 22-34 26-50 14-22 8-48-10-38-30-12-16-4-32 22-38z" fill="#fff" opacity="0.22" />
          <circle cx="262" cy="34" r="14" fill="#fff" opacity="0.35" />
        </>
      );
    case 'cartoonnetwork':
      return (
        <>
          <defs>
            <pattern id={u('c')} width="40" height="40" patternUnits="userSpaceOnUse">
              <rect width="20" height="20" fill="#fff" />
              <rect x="20" y="20" width="20" height="20" fill="#fff" />
              <rect x="20" width="20" height="20" fill="#000" />
              <rect y="20" width="20" height="20" fill="#000" />
            </pattern>
          </defs>
          <rect width={W} height={H} fill="#000" />
          <rect width={W} height={H} fill={`url(#${u('c')})`} opacity="0.22" />
          <rect y="70" width={W} height="40" fill="#ffe500" opacity="0.14" />
        </>
      );
    case 'showtime':
      return (
        <>
          <defs>
            <Grad id={u('g')} stops={[[0, '#a1081a'], [1, '#14020a']]} />
          </defs>
          <rect width={W} height={H} fill={`url(#${u('g')})`} />
          {Array.from({ length: 9 }, (_, i) => (
            <path key={i} d={`M${i * 40 - 20} -10h18L${i * 40 + 40} 190h-30z`} fill="#000" opacity={0.18 + (i % 2) * 0.12} />
          ))}
          <ellipse cx="160" cy="170" rx="120" ry="14" fill="#ff5468" opacity="0.4" />
        </>
      );
    case 'starz':
      return (
        <>
          <rect width={W} height={H} fill="#07070a" />
          {scatter(26, 77, 8, 312, 8, 172).map(([x, y, r], i) => (
            <Spark key={i} x={x} y={y} r={5 + r * 7} fill="#e8c35a" o={0.2 + (r % 1) * 0.5} />
          ))}
        </>
      );
    case 'anime':
      return (
        <>
          <defs>
            <Radial id={u('g')} stops={[[0, '#fff3c4'], [0.35, '#ff9a8a'], [1, '#6a1b6a']]} r={0.8} />
          </defs>
          <rect width={W} height={H} fill={`url(#${u('g')})`} />
          {fan(160, 90, 56, 0, 358, 260).map(([x1, y1, x2, y2], i) => (
            <line key={i} x1={x1 + (x2 - x1) * 0.35} y1={y1 + (y2 - y1) * 0.35} x2={x2} y2={y2} stroke="#fff" strokeWidth={i % 3 ? 0.8 : 2} opacity="0.35" />
          ))}
          <Spark x={46} y={44} r={10} />
          <Spark x={278} y={136} r={8} />
        </>
      );
    case 'disneyanim':
      return (
        <>
          <defs>
            <Grad id={u('g')} stops={[[0, '#17356b'], [1, '#050d24']]} />
          </defs>
          <rect width={W} height={H} fill={`url(#${u('g')})`} />
          <Stars n={34} seed={21} o={0.7} y1={120} />
          <path d="M-10 150C60 118 120 160 190 138S290 120 330 142V190H-10Z" fill="#0a1f4a" opacity="0.85" />
          <Spark x={250} y={44} r={11} />
          <Spark x={70} y={62} r={7} o={0.7} />
        </>
      );
    case 'newline':
      return (
        <>
          <defs>
            <Radial id={u('g')} cx={0.5} cy={0.2} r={0.9} stops={[[0, '#6b4a14'], [1, '#120c04']]} />
          </defs>
          <rect width={W} height={H} fill={`url(#${u('g')})`} />
          {Array.from({ length: 6 }, (_, i) => (
            <rect key={i} x={20 + i * 52} y="0" width="2" height={H} fill="#e8b84a" opacity="0.16" />
          ))}
          <rect y="128" width={W} height="2" fill="#e8b84a" opacity="0.4" />
        </>
      );
    case 'miramax':
      return (
        <>
          <defs>
            <Grad id={u('g')} stops={[[0, '#3a0a14'], [1, '#14060a']]} x2={1} y2={1} />
          </defs>
          <rect width={W} height={H} fill={`url(#${u('g')})`} />
          {Array.from({ length: 8 }, (_, i) => (
            <path key={i} d={`M${i * 46 - 30} ${H}L${i * 46 + 20} 0h14L${i * 46 - 16} ${H}Z`} fill="#ff5a5a" opacity={0.08 + (i % 3) * 0.04} />
          ))}
        </>
      );
    case 'castlerock':
      return (
        <>
          <defs>
            <Grad id={u('g')} stops={[[0, '#2a3a4c'], [1, '#070b10']]} />
          </defs>
          <rect width={W} height={H} fill={`url(#${u('g')})`} />
          <path d="M-10 160L60 96l40 36 50-70 52 62 38-34 80 70V190H-10Z" fill="#0b1118" opacity="0.9" />
          <Stars n={22} seed={5} o={0.5} y1={70} />
        </>
      );
    case 'bluesky':
      return (
        <>
          <defs>
            <Grad id={u('g')} stops={[[0, '#2aa6ee'], [1, '#04101c']]} />
          </defs>
          <rect width={W} height={H} fill={`url(#${u('g')})`} />
          <Cloud x={30} y={50} s={0.9} o={0.55} />
          <Cloud x={190} y={86} s={0.7} o={0.4} />
          <path d="M-10 160C60 140 120 168 200 150S300 140 330 156V190H-10Z" fill="#fff" opacity="0.8" />
        </>
      );
    case 'sonyanimation':
      return (
        <>
          <defs>
            <Grad id={u('g')} stops={[[0, '#4a1050'], [1, '#150614']]} x2={1} y2={1} />
          </defs>
          <rect width={W} height={H} fill={`url(#${u('g')})`} />
          {Array.from({ length: 5 }, (_, i) => (
            <circle key={i} cx={30 + i * 66} cy={40 + (i % 2) * 90} r={26 + (i % 3) * 8} fill="none" stroke="#ff4fa3" strokeWidth="2" strokeDasharray="3 6" opacity="0.4" />
          ))}
          <Spark x={262} y={40} r={9} fill="#4fc3ff" />
        </>
      );
    case 'aardman':
      return (
        <>
          <defs>
            <Grad id={u('g')} stops={[[0, '#d99a3a'], [1, '#6a3a0a']]} />
          </defs>
          <rect width={W} height={H} fill={`url(#${u('g')})`} />
          <ellipse cx="80" cy="150" rx="150" ry="40" fill="#8aa84a" opacity="0.7" />
          <ellipse cx="270" cy="160" rx="120" ry="34" fill="#6f8f3a" opacity="0.75" />
          <circle cx="248" cy="40" r="22" fill="#fff3b0" opacity="0.8" />
        </>
      );
    case 'toho':
      return (
        <>
          <defs>
            <Grad id={u('g')} stops={[[0, '#5a0d0d'], [1, '#140505']]} />
          </defs>
          <rect width={W} height={H} fill={`url(#${u('g')})`} />
          <circle cx="250" cy="60" r="34" fill="#e53935" opacity="0.5" />
          <path d="M-10 150L50 110l30 24 40-50 44 56 40-30 60 40 70-20V190H-10Z" fill="#0a0202" opacity="0.9" />
        </>
      );
    case 'crunchyroll':
      return (
        <>
          <defs>
            <Radial id={u('g')} cx={0.3} cy={0.3} r={0.9} stops={[[0, '#ff9a4a'], [0.5, '#f47521'], [1, '#3a1604']]} />
          </defs>
          <rect width={W} height={H} fill={`url(#${u('g')})`} />
          {fan(80, 50, 40, 0, 358, 300).map(([x1, y1, x2, y2], i) => (
            <line key={i} x1={x1 + (x2 - x1) * 0.2} y1={y1 + (y2 - y1) * 0.2} x2={x2} y2={y2} stroke="#fff" strokeWidth={i % 3 ? 0.8 : 1.8} opacity="0.22" />
          ))}
          <Spark x={270} y={130} r={9} />
        </>
      );
    default:
      // any brand without its own scene: its own two colours, a soft glow and a few stars — never a bare grey card
      return (
        <>
          <defs>
            <Grad id={u('g')} stops={[[0, look?.accent ? `${look.accent}66` : '#2a2f45'], [1, look?.deep ?? '#0a0c14']]} x2={1} y2={1} />
          </defs>
          <rect width={W} height={H} fill={look?.deep ?? '#0a0c14'} />
          <rect width={W} height={H} fill={`url(#${u('g')})`} />
          <Stars n={18} seed={id.length * 13} o={0.35} />
        </>
      );
  }
}

/** the tile's background art (fills the tile; the logo and the glass finish are layered over it) */
export function BrandScene({ id, className = '', look }: { id: string; className?: string; look?: { accent: string; deep: string } }) {
  return (
    <svg className={`brand-scene ${className}`} viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="xMidYMid slice" aria-hidden="true" focusable="false" data-scene={id}>
      <Scene id={id} look={look} />
    </svg>
  );
}

// A collection's own cover: a deterministic generative poster (one of eight motifs, tinted by the group's hue and the id's hash),
// so 150 collections read as a wall of distinct covers without loading a single image. Used by the hub shelves and, larger, by
// a collection's header, so the cover you chose is the one you land on.
import type { CSSProperties } from 'react';
import { hash32, type CollectionDef } from '../../../shared/catalog/collections';

const BASE: Record<string, number> = { seasonal: 32, genres: 190, moods: 14, occasions: 60, acclaim: 45, eras: 25, franchises: 210, studios: 150 };
export const hueOf = (def: Pick<CollectionDef, 'id' | 'group'>): number => ((BASE[def.group] ?? 200) + (hash32(def.id) % 60) - 30 + 360) % 360;

function motif(kind: number, h: number, r: (n: number) => number): JSX.Element {
  const a = `hsl(${h} 80% 62% / 0.55)`;
  const b = `hsl(${(h + 40) % 360} 85% 70% / 0.35)`;
  switch (kind) {
    case 0: // rings
      return <g fill="none" stroke={a} strokeWidth="2">{Array.from({ length: 9 }, (_, i) => <circle key={i} cx={60 + r(1) * 80} cy={110 + r(2) * 60} r={18 + i * 22} />)}</g>;
    case 1: // diagonal bands
      return <g>{Array.from({ length: 8 }, (_, i) => <rect key={i} x={-120 + i * 46} y="-40" width={14 + (i % 3) * 8} height="420" fill={i % 2 ? a : b} transform="rotate(24 100 150)" />)}</g>;
    case 2: // halftone
      return <g fill={a}>{Array.from({ length: 14 }, (_, y) => Array.from({ length: 9 }, (_, x) => <circle key={`${x}-${y}`} cx={12 + x * 22} cy={10 + y * 22} r={Math.max(0.5, 8 - Math.hypot(x - 7, y - 2) * 0.9)} />))}</g>;
    case 3: // sunburst
      return <g fill={a}>{Array.from({ length: 14 }, (_, i) => <path key={i} d={`M100 120 L${100 + Math.cos((i / 14) * 6.283) * 260} ${120 + Math.sin((i / 14) * 6.283) * 260} L${100 + Math.cos(((i + 0.5) / 14) * 6.283) * 260} ${120 + Math.sin(((i + 0.5) / 14) * 6.283) * 260}Z`} opacity={i % 2 ? 0.5 : 1} />)}</g>;
    case 4: // waves
      return <g fill="none" stroke={a} strokeWidth="2.5">{Array.from({ length: 11 }, (_, i) => <path key={i} d={`M-10 ${40 + i * 24} Q 50 ${10 + i * 24 + r(i) * 30} 100 ${40 + i * 24} T 210 ${40 + i * 24}`} />)}</g>;
    case 5: // blueprint grid + disc
      return <g><g stroke={b} strokeWidth="1">{Array.from({ length: 11 }, (_, i) => <path key={i} d={`M${i * 20} 0V300M0 ${i * 30}H200`} />)}</g><circle cx={110 + r(3) * 30} cy={110} r="54" fill={a} /></g>;
    case 6: // arches
      return <g fill="none" stroke={a} strokeWidth="3">{Array.from({ length: 7 }, (_, i) => <path key={i} d={`M${100 - 20 - i * 15} 250 V${150 - i * 12} A${20 + i * 15} ${20 + i * 15} 0 0 1 ${100 + 20 + i * 15} ${150 - i * 12} V250`} />)}</g>;
    default: // peaks
      return <g>{[0, 1, 2, 3].map((i) => <path key={i} d={`M-20 300 L${30 + i * 40 + r(i) * 30} ${130 + i * 28} L${90 + i * 40} 300Z`} fill={i % 2 ? a : b} />)}</g>;
  }
}

export function CollectionCover({ def, size = 'card', children }: { def: CollectionDef; size?: 'card' | 'lead' | 'banner'; children?: React.ReactNode }) {
  const h = hueOf(def);
  const seed = hash32(def.id);
  const r = (n: number) => (((seed >>> (n * 3)) & 255) / 255);
  return (
    <span className={`ccover ${size}`} style={{ '--ch': h } as CSSProperties} aria-hidden="true">
      <svg viewBox="0 0 200 300" preserveAspectRatio="xMidYMid slice" className="ccover-art">
        <defs>
          <linearGradient id={`cg-${def.id}`} x1="0" y1="0" x2="1" y2="1">
            <stop offset="0" stopColor={`hsl(${h} 55% 30%)`} />
            <stop offset="1" stopColor={`hsl(${(h + 45) % 360} 50% 10%)`} />
          </linearGradient>
        </defs>
        <rect width="200" height="300" fill={`url(#cg-${def.id})`} />
        {motif(seed % 8, h, r)}
        <rect width="200" height="300" fill="url(#cg-shade)" opacity="0" />
      </svg>
      <span className="ccover-shade" />
      {children}
    </span>
  );
}

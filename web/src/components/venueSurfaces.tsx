// Venue surfaces (rink, half court, baseball field) drawn as SVG in the feeds' own coordinate systems. Shared by the shot map and the live venue overlay.
import type { ShotMapData, ShotPoint } from '../../../shared/sports';

const RED = '#c8102e';
const BLUE = '#1f5fbf';
const LINE = 'rgba(255,255,255,.34)';

export function Rink() {
  return (
    <g fill="none" strokeWidth={0.5}>
      <rect x={-100} y={-42.5} width={200} height={85} rx={28} stroke={LINE} fill="rgba(255,255,255,.04)" />
      <line x1={0} y1={-42.5} x2={0} y2={42.5} stroke={RED} opacity={0.7} strokeWidth={0.9} />
      {[-25, 25].map((x) => <line key={x} x1={x} y1={-42.5} x2={x} y2={42.5} stroke={BLUE} opacity={0.75} strokeWidth={1.1} />)}
      {[-89, 89].map((x) => <line key={x} x1={x} y1={-40} x2={x} y2={40} stroke={RED} opacity={0.55} />)}
      <circle cx={0} cy={0} r={15} stroke={BLUE} opacity={0.5} />
      {[-69, 69].flatMap((x) => [-22, 22].map((y) => <circle key={`${x}${y}`} cx={x} cy={y} r={15} stroke={RED} opacity={0.4} />))}
      {[-1, 1].map((d) => <path key={d} d={`M ${d * 89} -4 a 4 4 0 0 ${d > 0 ? 0 : 1} 0 8`} stroke={BLUE} opacity={0.7} />)}
    </g>
  );
}

export function Court() {
  // origin at the basket centre; the baseline is 5.25 ft behind it
  const r3 = 23.75;
  const yc = Math.sqrt(r3 * r3 - 22 * 22);
  return (
    <g fill="none" strokeWidth={0.4} stroke={LINE}>
      <rect x={0} y={-5.25} width={50} height={47 + 5.25} fill="rgba(255,255,255,.04)" />
      <rect x={17} y={-5.25} width={16} height={19} />
      <circle cx={25} cy={13.75} r={6} />
      <path d={`M 3 -5.25 L 3 ${yc} A ${r3} ${r3} 0 0 0 47 ${yc} L 47 -5.25`} />
      <path d="M 21 4 a 4 4 0 0 0 8 0" />
      <line x1={22} y1={-1.25} x2={28} y2={-1.25} strokeWidth={0.7} />
      <circle cx={25} cy={0} r={0.75} stroke="#ff7a1a" />
      <path d="M 19 41.75 a 6 6 0 0 0 12 0" />
    </g>
  );
}

export function Diamond() {
  // Gameday field: home plate (125,203); first base right, third base left; 45° foul lines; fence about 160 out
  const hx = 125;
  const hy = 203;
  const d = (a: number, r: number) => `${(hx + Math.sin((a * Math.PI) / 180) * r).toFixed(1)} ${(hy - Math.cos((a * Math.PI) / 180) * r).toFixed(1)}`;
  const base = 63.6;
  return (
    <g fill="none" strokeWidth={0.9} stroke={LINE}>
      <path d={`M ${hx} ${hy} L ${d(-45, 210)} A 210 210 0 0 1 ${d(45, 210)} Z`} fill="rgba(255,255,255,.04)" />
      <path d={`M ${d(-45, 160)} A 160 160 0 0 1 ${d(45, 160)}`} strokeWidth={1.4} />
      <path d={`M ${hx} ${hy} L ${hx + base} ${hy - base} L ${hx} ${hy - base * 2} L ${hx - base} ${hy - base} Z`} />
      <circle cx={hx} cy={hy - 43} r={9} />
      {[[hx + base, hy - base], [hx, hy - base * 2], [hx - base, hy - base]].map(([x, y], i) => <rect key={i} x={x! - 3.5} y={y! - 3.5} width={7} height={7} fill={LINE} stroke="none" transform={`rotate(45 ${x} ${y})`} />)}
    </g>
  );
}

/** the SVG viewBox that frames each surface */
export const venueViewBox = (kind: ShotMapData['kind']): string => (kind === 'baseball' ? '10 25 230 192' : kind === 'hockey' ? '-102 -44.5 204 89' : '-1 -3 52 50.5');
/** a located event in SVG coordinates (basketball: y runs up from the basket line, the SVG's y runs down; hockey: y is mirrored) */
export const venuePos = (kind: ShotMapData['kind'], p: Pick<ShotPoint, 'x' | 'y'>): { x: number; y: number } => (kind === 'baseball' ? { x: p.x, y: p.y } : kind === 'hockey' ? { x: p.x, y: -p.y } : { x: p.x, y: 41.75 - p.y });
export const venueDot = (kind: ShotMapData['kind']): number => (kind === 'baseball' ? 3.4 : kind === 'hockey' ? 1.7 : 0.95);

// Shot map: where each shot was taken, from the play-by-play's measured coordinates (ESPN). Honest by construction: only located
// shots are drawn, and nothing implies where any other player stood. NHL: the rink with the away side attacking the right goal;
// NBA/WNBA: the half court (every shot at one basket, feet from the basket line).
import { useState } from 'react';
import type { ShotMapData, ShotPoint, SportSide } from '../../../shared/sports';
import { Focusable, FocusSection } from '../nav/spatial';

const RED = '#c8102e';
const BLUE = '#1f5fbf';
const LINE = 'rgba(255,255,255,.34)';

function Rink() {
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

function Court() {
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

function Diamond() {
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

export function ShotMap({ data, away, home }: { data: ShotMapData; away: SportSide; home: SportSide }) {
  const [who, setWho] = useState<'both' | 'away' | 'home'>('both');
  const [only, setOnly] = useState<'all' | 'made' | 'miss'>('all');
  const hockey = data.kind === 'hockey';
  const ball = data.kind === 'baseball';
  const shown = data.points.filter((p) => (who === 'both' || p.side === who) && (only === 'all' || (only === 'made') === p.made));
  const col = (p: ShotPoint) => (p.side === 'away' ? away.color : home.color) ?? (p.side === 'away' ? '#6fb1ff' : '#ffb347');
  const count = (side: 'away' | 'home', made: boolean) => data.points.filter((p) => p.side === side && p.made === made).length;
  // basketball: y runs up from the basket line, the SVG's y runs down — flip it so the basket is at the bottom
  const pos = (p: ShotPoint) => (ball ? { x: p.x, y: p.y } : hockey ? { x: p.x, y: -p.y } : { x: p.x, y: 41.75 - p.y });
  const view = ball ? '10 25 230 192' : hockey ? '-102 -44.5 204 89' : '-1 -3 52 50.5';
  const dot = ball ? 3.4 : hockey ? 1.7 : 0.95;
  return (
    <section className="gp-panel gp-shots" data-testid="shot-map">
      <h3>{ball ? 'Spray chart' : 'Shot map'} <small className="gp-tier">Measured locations</small></h3>
      <FocusSection focusKey="GP-shot-filters" className="gp-seg" row>
        {([['both', 'Both teams'], ['away', away.short], ['home', home.short]] as const).map(([id, label]) => (
          <Focusable key={id} className={`chip sm${who === id ? ' on' : ''}`} selected={who === id} onEnter={() => setWho(id)} testId={`shots-who-${id}`}>{label}</Focusable>
        ))}
        {([['all', 'All'], ['made', ball ? 'Hits' : hockey ? 'Goals' : 'Makes'], ['miss', ball ? 'Outs' : hockey ? 'No goal' : 'Misses']] as const).map(([id, label]) => (
          <Focusable key={id} className={`chip sm${only === id ? ' on' : ''}`} selected={only === id} onEnter={() => setOnly(id)} testId={`shots-only-${id}`}>{label}</Focusable>
        ))}
      </FocusSection>
      <svg className={`shot-svg ${data.kind}`} viewBox={view} role="img" aria-label={`${ball ? 'Field' : hockey ? 'Rink' : 'Half court'} with ${shown.length} shots`} preserveAspectRatio="xMidYMid meet">
        {ball ? <Diamond /> : hockey ? <Rink /> : <Court />}
        {shown.map((p) => {
          const { x, y } = pos(p);
          const c = col(p);
          return (
            <g key={p.id} data-testid="shot-dot">
              <title>{[p.player ?? p.text, p.clock && `${p.period ? `P${p.period} ` : ''}${p.clock}`, p.result].filter(Boolean).join(' · ')}</title>
              {p.made ? <circle cx={x} cy={y} r={dot * (p.result === 'hr' ? 1.5 : 1.15)} fill={c} stroke="#fff" strokeWidth={p.result === 'hr' ? 1.1 : 0.35} /> : p.result === 'block' ? <rect x={x - dot * 0.7} y={y - dot * 0.7} width={dot * 1.4} height={dot * 1.4} fill="none" stroke={c} strokeWidth={0.4} opacity={0.8} /> : <path d={`M ${x - dot * 0.7} ${y - dot * 0.7} l ${dot * 1.4} ${dot * 1.4} m 0 ${-dot * 1.4} l ${-dot * 1.4} ${dot * 1.4}`} stroke={c} strokeWidth={0.45} opacity={0.75} />}
            </g>
          );
        })}
        {hockey && <>
          <text x={-96} y={-38} className="shot-end">{home.short} attacks ←</text>
          <text x={96} y={-38} textAnchor="end" className="shot-end">→ {away.short} attacks</text>
        </>}
      </svg>
      <p className="shot-legend">
        <b>{away.short}</b> {count('away', true)} {ball ? 'hits' : hockey ? 'goals' : 'makes'} · {count('away', false)} {ball ? 'outs' : hockey ? 'other shots' : 'misses'} &nbsp;|&nbsp; <b>{home.short}</b> {count('home', true)} {ball ? 'hits' : hockey ? 'goals' : 'makes'} · {count('home', false)} {ball ? 'outs' : hockey ? 'other shots' : 'misses'}
        <br />● {ball ? 'hit (home runs outlined)' : hockey ? 'goal' : 'make'} &nbsp; ✕ {ball ? 'out' : hockey ? 'save / miss' : 'miss'} {hockey && <>&nbsp; ▢ blocked (where it was blocked)</>}
      </p>
    </section>
  );
}

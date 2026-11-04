// Shot map: where each shot was taken, from the play-by-play's measured coordinates (ESPN). Honest by construction: only located
// shots are drawn, and nothing implies where any other player stood. NHL: the rink with the away side attacking the right goal;
// NBA/WNBA: the half court (every shot at one basket, feet from the basket line).
import { useState } from 'react';
import type { ShotMapData, ShotPoint, SportSide } from '../../../shared/sports';
import { Focusable, FocusSection } from '../nav/spatial';
import { useSvgUnit } from './useSvgUnit';
import { Court, Diamond, Rink, venueDot, venuePos, venueViewBox } from './venueSurfaces';

export function ShotMap({ data, away, home }: { data: ShotMapData; away: SportSide; home: SportSide }) {
  const svg = useSvgUnit<SVGSVGElement>();
  const [who, setWho] = useState<'both' | 'away' | 'home'>('both');
  const [only, setOnly] = useState<'all' | 'made' | 'miss'>('all');
  const hockey = data.kind === 'hockey';
  const ball = data.kind === 'baseball';
  const shown = data.points.filter((p) => (who === 'both' || p.side === who) && (only === 'all' || (only === 'made') === p.made));
  const col = (p: ShotPoint) => (p.side === 'away' ? away.color : home.color) ?? (p.side === 'away' ? '#6fb1ff' : '#ffb347');
  const count = (side: 'away' | 'home', made: boolean) => data.points.filter((p) => p.side === side && p.made === made).length;
  // basketball: y runs up from the basket line, the SVG's y runs down — flip it so the basket is at the bottom
  const pos = (p: ShotPoint) => venuePos(data.kind, p);
  const view = venueViewBox(data.kind);
  const dot = venueDot(data.kind);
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
      <svg ref={svg.ref} className={`shot-svg ${data.kind}`} viewBox={view} role="img" aria-label={`${ball ? 'Field' : hockey ? 'Rink' : 'Half court'} with ${shown.length} shots`} preserveAspectRatio="xMidYMid meet">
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

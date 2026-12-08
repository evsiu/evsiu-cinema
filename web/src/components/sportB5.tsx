// Batch 13 game-page modules for the sports that had no deep page yet:
//  - MatchRail: soccer and rugby goals, tries and cards on the 90 minutes (the home side above the line, the away side below), steppable, with a readout.
//  - LineMovement: the odds line-movement card (spread, total, moneyline, open to now). Only mounted when the page already passed the odds gate
//    (profile switch on, not a kids profile, scores shown), see GamePage; the card itself never decides visibility.
// HTML labels over CSS shapes (no SVG text), Chromium 85 safe, transform/opacity only. Styles: sports-b5.css.
import { useMemo, useState } from 'react';
import { Focusable } from '../nav/spatial';
import type { GameDetail, SportSide } from '../../../shared/sports';
import { moveRows, matchRail, railPos, type RailEvent } from '../../../shared/sports-b5';
import { pairColors } from '../pages/gameParts';
import { Badge } from '../pages/sportsHub';
import { Mod } from './sportScore';
import '../styles/sports-b5.css';

const KIND_WORD: Record<RailEvent['kind'], string> = { goal: 'Goal', pen: 'Penalty', yellow: 'Yellow card', red: 'Red card', try: 'Try', sub: 'Substitution' };

export function MatchRail({ d }: { d: GameDetail }) {
  const [away, home] = d.game.sides! as [SportSide, SportSide];
  const [ca, ch] = pairColors(away, home);
  const rail = useMemo(() => matchRail(d.timeline), [d.timeline]);
  const [sel, setSel] = useState<number | null>(null);
  if (!rail) return null;
  const ev = rail.events;
  const goals = (s: 'away' | 'home') => ev.filter((e) => e.side === s && (e.kind === 'goal' || e.kind === 'pen' || e.kind === 'try')).length;
  const cur = sel !== null ? ev[sel] : undefined;
  const step = (dir: 1 | -1): boolean => {
    const n = sel === null ? (dir === 1 ? 0 : ev.length - 1) : sel + dir;
    if (n < 0 || n >= ev.length) return false;
    setSel(n);
    return true;
  };
  // a mark that sits within 3.5% of the one before it on the same side goes one lane further out, so two quick goals never overlap
  const lanes: number[] = [];
  const lastAt: Record<'away' | 'home', { pos: number; lane: number }[]> = { away: [], home: [] };
  ev.forEach((e, i) => {
    const pos = railPos(e.min, rail.length);
    const taken = lastAt[e.side!].filter((x) => Math.abs(x.pos - pos) < 0.1).map((x) => x.lane);
    let lane = 0;
    while (taken.includes(lane)) lane++;
    lanes[i] = Math.min(lane, 2);
    lastAt[e.side!].push({ pos, lane: lanes[i]! });
  });
  const label = `Match timeline: ${away.short} ${goals('away')}, ${home.short} ${goals('home')}. ${ev.length} events, step with left and right.`;
  const mark = (e: RailEvent, i: number) => (
    <span key={e.id} className={`b5-rm ${e.kind} ${e.side}${sel === i ? ' on' : ''}`} style={{ left: `${railPos(e.min, rail.length) * 100}%`, [e.side === 'away' ? 'bottom' : 'top']: `calc(50% + ${0.45 + lanes[i]! * 1.9}rem + ${lanes[i]!} * (var(--b5-lane, 1.9rem) - 1.9rem))`, ['--tc' as string]: `#${e.side === 'away' ? ca : ch}` } as React.CSSProperties} data-testid="rail-mark" aria-hidden="true">
      <i />
      <b>{e.clock}</b>
    </span>
  );
  return (
    <Mod title="Match timeline" sub={`${away.short} ${goals('away')} – ${goals('home')} ${home.short}`} id="mod-rail" label={label}>
 <p className="b5-rail-key" aria-hidden="true"><span><Badge s={away} size={22} />{away.short} above the line</span><span><Badge s={home} size={22} />{home.short} below</span></p>
      <Focusable as="div" className={`b5-rail${lanes.some((l) => l >= 2) ? ' deep' : ''}`} testId="match-rail" label={label} onEnter={() => setSel(sel === null ? 0 : null)} onArrow={(dir) => (dir === 'left' ? !step(-1) : dir === 'right' ? !step(1) : true)}>
        <span className="b5-rail-line" aria-hidden="true" />
        <span className="b5-rail-half" style={{ left: `${(rail.half / rail.length) * 100}%` }} aria-hidden="true" />
        {ev.map(mark)}
      </Focusable>
      <div className="b5-rail-axis" aria-hidden="true">
        <span style={{ left: 0 }}>0</span><span style={{ left: `${(rail.half / rail.length) * 100}%` }}>HT</span><span style={{ right: 0 }}>{rail.length}'</span>
      </div>
      <p className="b4-read" data-testid="rail-read" aria-live="polite">
        {cur
          ? <><b>{cur.clock}</b><span>{KIND_WORD[cur.kind]} · {cur.side === 'away' ? away.short : home.short}</span><em>{cur.text}</em></>
          : <span>Step with ◀ ▶ through {ev.length} {ev.length === 1 ? 'event' : 'events'}: goals, penalties, tries and cards.</span>}
      </p>
    </Mod>
  );
}

export function LineMovement({ d }: { d: GameDetail }) {
  const [away, home] = d.game.sides! as [SportSide, SportSide];
  const rows = useMemo(() => moveRows(d.odds, home.short, away.short), [d.odds, home.short, away.short]);
  if (!rows.length) return null;
  const label = `Line movement, opening to now: ${rows.map((r) => `${r.label} ${r.open} to ${r.now}`).join('; ')}`;
  return (
    <Mod title="Line movement" sub="opening to now" id="mod-linemove" label={label}>
      <ul className="b5-mv">
        {rows.map((r) => (
          <Focusable key={r.key} as="li" className="b5-mv-row" testId={`move-${r.key}`} label={`${r.label}: opened ${r.open}, now ${r.now}. ${r.word}`}>
            <span className="b5-mv-l">{r.label}</span>
            <span className="b5-mv-open">{r.open}</span>
            <span className="b5-mv-track" aria-hidden="true">
              <i className="b5-mv-bar" style={{ left: `${Math.min(r.from, r.to) * 100}%`, width: `${Math.abs(r.to - r.from) * 100}%` }} />
              <i className="b5-mv-dot o" style={{ left: `${r.from * 100}%` }} />
              <i className="b5-mv-dot n" style={{ left: `${r.to * 100}%` }} />
            </span>
            <span className="b5-mv-now">{r.now}</span>
            <span className="b5-mv-d">{r.deltaText}</span>
            <span className="b5-mv-w">{r.word}</span>
          </Focusable>
        ))}
      </ul>
      <p className="b4-note" data-testid="move-info">Informational only. The open is the feed's first line; a move is not a prediction.</p>
    </Mod>
  );
}

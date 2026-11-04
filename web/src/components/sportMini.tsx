// Small sport modules that sit in the hub's game sheet: tennis set-by-set bars and golf score-to-par chips. No page imports, so
// the hub can use them without a module cycle.
import type { F1Result, SportSide } from '../../../shared/sports';
import { gapLabel } from '../../../shared/f1-ui';
import { parChip, setMargins } from '../../../shared/sports-ui';

/** one bar pair per set: games won by each player, so a bagel and a tie-break read at a glance */
export function SetBars({ away, home }: { away: SportSide; home: SportSide }) {
  const m = setMargins(away.sets, home.sets);
  if (!m || m.length < 2) return null;
  const mx = Math.max(7, ...m.map((x) => Math.max(x.a, x.h)));
  return (
    <div className="sm-sets" data-testid="set-bars" role="img" aria-label={`Sets: ${m.map((x) => `${x.a}-${x.h}`).join(', ')}`}>
      {m.map((x, i) => (
        <div key={i} className="sm-set">
          <span className="sm-set-bars">
            <i className={x.lead === 'away' ? 'win' : ''} style={{ height: `${(x.a / mx) * 100}%` }} />
            <i className={`h${x.lead === 'home' ? ' win' : ''}`} style={{ height: `${(x.h / mx) * 100}%` }} />
          </span>
          <small>Set {i + 1}</small><b>{x.a}-{x.h}</b>
        </div>
      ))}
    </div>
  );
}

// ---------- golf: leaderboard score chips ----------
export function ParChip({ value }: { value?: string }) {
  const c = parChip(value);
  return <span className={`sm-par ${c.tone}`} data-testid="par-chip">{c.text}</span>;
}

// ---------- F1: timing tower ----------
/** the broadcast-style tower: position, team colour bar, driver code, gap to the leader (and places gained or lost from the grid) for the top of the order */
export function TimingTower({ results, n = 10 }: { results: F1Result[]; n?: number }) {
  const top = results.slice(0, n);
  if (top.length < 3) return null;
  return (
    <ol className="sm-tower" data-testid="f1-tower" aria-label={`Timing tower, top ${top.length}`}>
      {top.map((r, i) => (
        <li key={r.code + i} style={{ ['--c' as string]: r.color }}>
          <b>{r.pos}</b><i aria-hidden="true" /><span>{r.code}</span>
          <em>{gapLabel(r, i)}</em>
          {r.delta !== 0 && <small className={r.delta > 0 ? 'up' : 'down'}>{r.delta > 0 ? `▲${r.delta}` : `▼${-r.delta}`}</small>}
        </li>
      ))}
    </ol>
  );
}

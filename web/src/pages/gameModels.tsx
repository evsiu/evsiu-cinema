// The BFF's own estimates for a game (server/src/sports/models/game.ts): pre-game Elo chances (soccer, rugby union), in-game win chances
// (NBA, NHL, MLB, soccer), soccer xG and NBA scoring runs. The server computed and sent them since batch 1, but no page drew them
// (sports audit, Dec 2026). Shown only when the profile turned Win probability on (the server sends nothing otherwise, never to kids),
// and, once a game has started, only with scores shown. Every figure says it is an estimate, how it was made and what it was checked on.
import type { GameDetail } from '../../../shared/sports';
import { showPct } from '../../../shared/models';
import { pairColors } from './gameParts';

export function ModelsPanel({ d }: { d: GameDetail }) {
  const m = d.models;
  const s = d.game.sides;
  if (!m || !s) return null;
  const [away, home] = s;
  const [ca, ch] = pairColors(away, home);
  const wp = m.winProb;
  return (
    <section className="gm-panel" data-testid="models">
      <h3 className="gm-h">Estimates</h3>
      {wp && (
        <div className="mk mk-est" data-testid="model-winprob">
          <div className="mk-head"><span className="mk-label">{wp.draw !== undefined ? 'Win chances' : 'Win probability'}</span><span className="mk-info">Estimate</span></div>
          <div className="mk-names"><span>{away.short}</span>{wp.draw !== undefined && <small>Draw</small>}<span>{home.short}</span></div>
          <div className="mk-nums">
            <b style={{ color: `#${ca}` }}>{showPct(wp.away)}</b>
            {wp.draw !== undefined && <b className="mk-draw">{showPct(wp.draw)}</b>}
            <b style={{ color: `#${ch}` }}>{showPct(wp.home)}</b>
          </div>
          <div className="mk-bar" role="img" aria-label={`${away.short} ${showPct(wp.away)}${wp.draw !== undefined ? `, draw ${showPct(wp.draw)}` : ''}, ${home.short} ${showPct(wp.home)}, estimate`}>
            <i style={{ width: `${wp.away * 100}%`, background: `#${ca}` }} />
            {wp.draw !== undefined && <i style={{ width: `${wp.draw * 100}%`, background: 'rgba(255,255,255,.35)' }} />}
            <i style={{ width: `${wp.home * 100}%`, background: `#${ch}` }} />
          </div>
          <p className="mk-foot">{wp.method}. {wp.n}.</p>
        </div>
      )}
      {m.xg && (
        <div className="mk mk-est" data-testid="model-xg">
          <div className="mk-head"><span className="mk-label">Expected goals</span><span className="mk-info">Estimate</span></div>
          <div className="mk-names"><span>{away.short}</span><small>{m.xg.shots} shots</small><span>{home.short}</span></div>
          <div className="mk-nums"><b style={{ color: `#${ca}` }}>{m.xg.away.toFixed(2)}</b><b style={{ color: `#${ch}` }}>{m.xg.home.toFixed(2)}</b></div>
          <p className="mk-foot">{m.xg.method}. {m.xg.n}.</p>
        </div>
      )}
      {m.runs && m.runs.runs.length > 0 && (
        <div className="mk" data-testid="model-runs">
          <div className="mk-head"><span className="mk-label">Scoring runs</span></div>
          <ul className="mk-runs">
            {m.runs.runs.slice(0, 3).map((r, i) => (
              <li key={i}><b style={{ color: `#${r.team === 'home' ? ch : ca}` }}>{(r.team === 'home' ? home : away).short} {r.pts}–0</b><span>{r.start} to {r.end}</span></li>
            ))}
          </ul>
        </div>
      )}
    </section>
  );
}

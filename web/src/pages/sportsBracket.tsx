// The Bracket view of a tournament league (college hoops in March, a cup): rounds as columns, games as two-line cards, the winner bold.
// Built only from games the scoreboard already returned (shared/sports-ui buildBracket): rounds not yet drawn are not invented.
// D-pad: left/right between rounds, up/down between games. Styles: styles/sports-v2.css (.bk-*).
import { useNavigate } from 'react-router-dom';
import { Focusable, FocusSection } from '../nav/spatial';
import { accent } from '../../../shared/sports-live';
import type { SportGame } from '../../../shared/sports';
import type { BracketRound } from '../../../shared/sports-game-ui';
import { Badge } from './sportsHub';
import { airsOn } from '../../../shared/networks';
import { fmtDate } from '../../../shared/date-format';

export function BracketView({ rounds, leagueId, hide }: { rounds: BracketRound[]; leagueId: string; hide: boolean }) {
  const nav = useNavigate();
  if (!rounds.length) return <p className="empty lg-empty" data-testid="bracket-empty">No bracket yet. Tournament rounds appear here once games with a round are on the schedule.</p>;
  const open = (g: SportGame) => nav(`/sports/game/${encodeURIComponent(leagueId)}/${encodeURIComponent(g.id)}`);
  return (
    <div className="bk" data-testid="bracket">
      <div className="bk-rounds" role="group" aria-label="Tournament rounds">
        {rounds.map((r, ri) => (
          <FocusSection key={r.order} focusKey={`BK-r${ri}`} className="bk-round" testId={`bracket-round-${r.order}`}>
            <h3 className="bk-h">{r.label}<small>{r.games.length}</small></h3>
            <div className="bk-col" style={{ ['--bk-n' as string]: r.games.length }}>
              {r.games.map((g, gi) => {
                const [a, b] = g.sides!;
                const done = g.state === 'post';
                const show = (s: typeof a) => (g.state === 'pre' ? '' : hide ? '·' : s.score ?? '');
                return (
                  <Focusable key={g.id} as="div" focusKey={`BK-${ri}-${gi}`} className={`bk-game k-${g.state}`} onEnter={() => open(g)} testId={`bracket-game-${g.id}`}
                    style={{ ['--ta' as string]: accent(a, '#5b6475'), ['--tb' as string]: accent(b, '#5b6475') }}
                    label={`${a.name} versus ${b.name}${g.state === 'in' ? ', live' : ''}`}>
                    {[a, b].map((s) => (
                      <span key={s.name} className={`bk-side${done && s.winner ? ' w' : done && s.winner === false ? ' l' : ''}`}>
                        <Badge s={s} size={32} /><b>{s.name}</b><em>{show(s)}</em>
                      </span>
                    ))}
                    {g.state === 'in' && <i className="bk-live"><i className="sg-dot" />{hide ? 'Live' : g.detail}</i>}
                    {g.state === 'pre' && <small className="bk-when">{fmtDate(g.start, { weekday: 'short', hour: 'numeric', minute: '2-digit' })}{airsOn(g) ? ` · ${airsOn(g)}` : ''}</small>}
                  </Focusable>
                );
              })}
            </div>
          </FocusSection>
        ))}
      </div>
    </div>
  );
}

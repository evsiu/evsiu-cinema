// Playoff picture (batch 4): the seeds ESPN lists in the standings, drawn per conference with the cut line and, for the teams just below it, how many games
// they are behind the last seed. The gap is plain arithmetic on wins and losses; nothing here predicts who gets in. NFL: seven seeds a side and a bye for the
// top seed. NBA: six seeds, then the four play-in places. A conference without seeds in the feed is left out, and so is the whole panel.
import { useNavigate } from 'react-router-dom';
import { Focusable } from '../nav/spatial';
import { PLAYOFF_FORMAT, playoffPicture, type PicRow } from '../../../shared/playoff-picture';
import { teamKey, type League, type Standings } from '../../../shared/sports';
import { Badge } from '../pages/sportsHub';
import '../styles/sports-b4.css';

const fmtGb = (gb: number): string => (gb === 0 ? '' : `${Math.floor(gb) || ''}${gb % 1 ? '½' : ''} GB`.trim());
const record = (r: PicRow['row']): string => {
  const w = r.values.wins, l = r.values.losses, t = r.values.ties;
  if (w === undefined || l === undefined || w === '–') return r.values.overall ?? '';
  return `${w}-${l}${t && t !== '0' && t !== '–' ? `-${t}` : ''}`;
};

export default function PlayoffPicture({ data, league, favs }: { data: Standings; league: League; favs: Set<string> }) {
  const nav = useNavigate();
  const f = PLAYOFF_FORMAT[league.id];
  const groups = playoffPicture(data.groups, league.id);
  if (!f || !groups.length) return null;
  return (
    <div className="b4-pp" data-testid="playoff-picture">
      <p className="b4-note b4-pp-note">{f.label}. Seeds as ESPN lists them; games behind is wins and losses against the last seed, not a forecast.</p>
      <div className="b4-pp-cols">
        {groups.map((g) => (
          <section key={g.name} className="gm-panel b4-pp-conf" data-testid={`pp-conf-${g.name}`}>
            <h3 className="gm-h">{g.name}</h3>
            <ol>
              {g.rows.map((p, i) => (
                <li key={p.row.teamId ?? p.row.team.name} className={`b4-pp-li z-${p.zone}`}>
                  {i === g.cutAfter && <div className="b4-pp-cut" data-testid="pp-cut"><span>{f.extra ? `${f.extraLabel ?? 'Next in line'} · seeds ${g.cutAfter + 1} to ${g.cutAfter + f.extra}` : 'Out of the playoffs, so far'}</span></div>}
                  {f.extra > 0 && i === g.cutAfter + f.extra && <div className="b4-pp-cut out" data-testid="pp-cut-out"><span>Out of the playoffs, so far</span></div>}
                  <Focusable as="div" className={`b4-pp-row${favs.has(teamKey(league.id, p.row.teamId) ?? '-') ? ' fav' : ''}`} onEnter={() => p.row.teamId && nav(`/sports/team/${encodeURIComponent(league.id)}/${encodeURIComponent(p.row.teamId)}`)} testId={`pp-row-${p.row.teamId}`} label={`Seed ${p.seed}, ${p.row.team.name}, ${record(p.row)}${p.gb ? `, ${fmtGb(p.gb)} behind the last seed` : ''}${p.zone === 'bye' ? ', first-round bye' : ''}`}>
                    <b className="b4-pp-seed">{p.seed}</b>
                    <span className="b4-pp-team"><Badge s={p.row.team} size={30} /><span className="b4-pp-name">{p.row.team.name}</span>{p.zone === 'bye' && <em className="b4-pp-bye">BYE</em>}</span>
                    <span className="b4-pp-rec">{record(p.row)}</span>
                    <span className="b4-pp-gb">{fmtGb(p.gb)}</span>
                  </Focusable>
                </li>
              ))}
            </ol>
          </section>
        ))}
      </div>
    </div>
  );
}

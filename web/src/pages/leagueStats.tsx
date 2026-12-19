// Sports v2, the league page's Stats tab (14 Dec 2026): the standings and the stat leaders on one page. Wide (a desk, a TV) they sit side by
// side, the table on the left and a column of leader cards on the right, so both are on the first screen and the remote reaches the leaders
// with one press Right; narrow (a tablet, a phone) the leaders follow the table. One switch at the head of the standings chooses how they are
// drawn: the table, the playoff picture (NFL / NBA seeds), the bracket (a knockout stage). The bracket takes the full width (the leaders go
// under it). Standings that fail to load do not take the leaders with them, and a kids profile, which gets no leaders, gets the table alone.
import { useNavigate } from 'react-router-dom';
import { ErrorNote } from '../components/ui';
import { Focusable, FocusSection, setFocus } from '../nav/spatial';
import { rankingKind, type League, type LeaderBoard, type SportSide, type Standings } from '../../../shared/sports';
import type { BracketRound } from '../../../shared/sports-game-ui';
import { StandingsView } from './sportsHub';
import { Face } from './leagueParts';
import { playerPath } from './PlayerPage';
import { BracketView } from './sportsBracket';
import { SkeletonRows } from './sportsLive';
import '../styles/league-stats.css';

export type StatsRep = 'table' | 'picture' | 'bracket';
const REP_LABEL: Record<StatsRep, string> = { table: 'Table', picture: 'Playoff picture', bracket: 'Bracket' };

/** the stat leaders as cards, one a category: its top five, the leader first and larger. Each name opens the player's page */
export function LeaderCards({ boards, lid }: { boards: LeaderBoard[]; lid: string }) {
  const nav = useNavigate();
  return (
    <div className="stx-cards" data-testid="leaders">
      {boards.map((b, bi) => (
        <FocusSection key={b.key} focusKey={`LGS-${bi}`} className="stx-card" testId={`leaders-${b.key}`}>
          <h3>{b.label}</h3>
          <ol>
            {b.rows.slice(0, 5).map((r) => (
              <li key={r.rank}>
                <Focusable as="div" focusKey={`LGS-${bi}-${r.rank}`} className={`stx-lr${r.rank === 1 ? ' top' : ''}`} onEnter={() => r.athleteId && nav(playerPath(lid, r.athleteId))} testId={`leader-row-${b.key}-${r.rank}`}
                  label={`${r.rank}. ${r.name}${r.team ? `, ${r.team}` : ''}: ${r.value} ${b.label.toLowerCase()}${r.athleteId ? '. Player page' : ''}`}>
                  <i className="stx-rk">{r.rank}</i>
                  <Face src={r.headshot} name={r.name} size={r.rank === 1 ? 44 : 34} />
                  <span className="stx-who"><b>{r.name}</b>{r.team ? <small>{r.team}</small> : null}</span>
                  <em className="stx-val">{r.value}</em>
                </Focusable>
              </li>
            ))}
          </ol>
        </FocusSection>
      ))}
    </div>
  );
}

export function LeagueStats({ league, st, boards, favs, toggle, reps, rep, setRep, bracket, hide }: {
  league: League;
  /** the standings: undefined while loading */
  /** `on`: the league has standings to show (a table, or a bracket) */
  st: { data?: Standings; error?: Error; reload: () => void; on: boolean };
  boards: LeaderBoard[];
  favs: Set<string>;
  toggle: (s: SportSide) => void;
  /** the ways the standings can be drawn (one: no switch) */
  reps: StatsRep[];
  rep: StatsRep;
  setRep: (r: StatsRep) => void;
  bracket: { loading: boolean; rounds: BracketRound[] };
  /** scores hidden (the bracket's results) */
  hide: boolean;
}) {
  const leaders = boards.length > 0;
  const title = rankingKind(league) ? 'Rankings' : 'Standings';
  // Down from the switch goes into the standings (it sits at their right edge, nearer the leaders column than the first team)
  const intoStandings = (): boolean => {
    const k = [...document.querySelectorAll('[data-testid="stats-standings"] [data-fk]')].map((e) => e.getAttribute('data-fk')!).find((x) => !x.startsWith('LG-strep'));
    if (!k) return true;
    setFocus(k);
    return false;
  };
  const body = rep === 'bracket' ? (bracket.loading ? <SkeletonRows n={4} tall /> : <BracketView rounds={bracket.rounds} leagueId={league.id} hide={hide} />)
    : st.error && !st.data ? <ErrorNote error={st.error} retry={st.reload} />
    : st.data ? <StandingsView data={st.data} league={league} favs={favs} toggle={toggle} pick={rep === 'picture' ? 'picture' : 'table'} />
    : <SkeletonRows n={6} />;
  return (
    <div className={`stx${st.on && leaders && rep !== 'bracket' ? ' two' : ''}`} data-testid="league-stats">
      {st.on && (
        <section className="stx-sec stx-standings" data-testid="stats-standings" aria-label={title}>
          <div className="stx-head">
            <h2>{title}</h2>
            {reps.length > 1 && (
              <FocusSection focusKey="LG-strep" className="stx-seg" row>
                {reps.map((r) => (
                  <Focusable key={r} focusKey={`LG-strep-${r}`} className={`chip sm${rep === r ? ' on' : ''}`} selected={rep === r} onEnter={() => setRep(r)} testId={`strep-${r}`} onArrow={(dir) => (dir === 'down' ? intoStandings() : true)}>{REP_LABEL[r]}</Focusable>
                ))}
              </FocusSection>
            )}
          </div>
          {body}
        </section>
      )}
      {leaders && (
        <section className="stx-sec stx-leaders" data-testid="stats-leaders" aria-label="Leaders">
          <div className="stx-head"><h2>Leaders</h2></div>
          <LeaderCards boards={boards} lid={league.id} />
        </section>
      )}
    </div>
  );
}

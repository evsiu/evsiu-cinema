// A team, the way the ESPN app shows one (round 22): colour-washed header (logo, record, standing, follow), the last results
// and the next fixtures; each game opens its game page. Data: source.getTeamPage (ESPN through the BFF; nothing stored).
import { useMemo } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { useApp, useData } from '../app/context';
import { Icon } from '../components/Icon';
import { LiveRail } from '../components/SportsTimeline';
import { ErrorNote, Spinner } from '../components/ui';
import { Focusable, FocusSection, useInitialFocus } from '../nav/spatial';
import { leagueById, teamKey, type SportGame, type SportSide } from '../../../shared/sports';
import { Badge } from './sportsHub';
import { playerPath } from './PlayerPage';
import '../styles/sports2.css';
import '../styles/sports.css';

type Mine = (g: SportGame) => SportSide | undefined;
const num = (v?: string | number) => Number.parseFloat(String(v ?? '')) || 0;
/** form (W/L dots, oldest to newest) and the point margin of each of the last games as bars */
function FormPanel({ games, mine }: { games: SportGame[]; mine: Mine }) {
  const rows = games.map((g) => {
    const m = mine(g);
    const o = g.sides?.find((s) => s !== m);
    return { id: g.id, win: m?.winner === true, loss: m?.winner === false, margin: m && o ? num(m.score) - num(o.score) : 0, opp: o?.short ?? '' };
  });
  const max = Math.max(1, ...rows.map((r) => Math.abs(r.margin)));
  const w = rows.filter((r) => r.win).length;
  return (
    <section className="gp-panel tp-wide" data-testid="tp-form">
      <h3>Form · last {rows.length}: {w}–{rows.length - w}</h3>
      <div className="tp-form" role="img" aria-label={`Last ${rows.length} results, ${w} wins`}>
        {rows.map((r, i) => (
          <div key={r.id} className={`tp-fcol ${r.win ? 'w' : r.loss ? 'l' : 't'}`} style={{ ['--i' as string]: i }}>
            <div className="tp-fbar"><i style={{ height: `${Math.max(6, (Math.abs(r.margin) / max) * 100)}%` }} /></div>
            <b>{r.win ? 'W' : r.loss ? 'L' : 'T'}</b>
            <small>{r.opp}</small>
          </div>
        ))}
      </div>
    </section>
  );
}

export function TeamPage() {
  const { league: lid = '', id = '' } = useParams();
  const { source, settings, setSettings } = useApp();
  const nav = useNavigate();
  const league = leagueById(lid);
  const { data, error, reload } = useData(() => source.getTeamPage(lid, id), [lid, id], `team:${lid}:${id}`);
  const key = teamKey(lid, id);
  const favs = useMemo(() => new Set(settings.favoriteTeams ?? []), [settings.favoriteTeams]);
  const on = !!key && favs.has(key);
  const hide = settings.spoilerFree !== false;
  useInitialFocus(data ? 'TEAM-back' : null, [!!data]);
  if (!league) return <ErrorNote error={new Error('Unknown league')} retry={() => nav('/sports')} />;
  if (error && !data) return <ErrorNote error={error} retry={reload} />;
  if (!data) return <Spinner />;
  const done = data.games.filter((g) => g.state === 'post').reverse();
  const next = data.games.filter((g) => g.state !== 'post');
  const toggle = () => {
    if (!key) return;
    const s = new Set(favs);
    if (s.has(key)) s.delete(key);
    else s.add(key);
    setSettings({ ...settings, favoriteTeams: [...s] });
  };
  const mine = (g: SportGame) => g.sides?.find((s) => s.teamId === id || s.short === data.short);
  const result = (g: SportGame) => {
    const m = mine(g);
    if (!m || hide) return 'Final';
    return m.winner ? 'W' : m.winner === false ? 'L' : 'T';
  };
  // the source sometimes puts the date in `detail`; the row already shows it on the left, so show the kick-off time instead
  const isDateText = (d: string | undefined, start: string) => !d || d === new Date(start).toLocaleDateString('en-US', { month: 'short', day: 'numeric' }) || /^[A-Z][a-z]{2} \d{1,2}$/.test(d);
  const row = (g: SportGame, i: number, prefix: string) => (
    <Focusable
      key={g.id}
      as="div"
      focusKey={`${prefix}-${i}`}
      className={`tp-game k-${g.state}`}
      onEnter={() => nav(`/sports/game/${encodeURIComponent(lid)}/${g.id}`)}
      testId={`tp-game-${g.id}`}
      label={g.name}
    >
      <span className="tp-date">{new Date(g.start).toLocaleDateString('en-US', { month: 'short', day: 'numeric' })}</span>
      <span className="tp-teams">
        {g.sides?.map((s, k) => (
          <span key={k} className={`tp-t${s === mine(g) ? ' me' : ''}`}>
            <Badge s={s} size={24} />
            {s.short}
            {g.state !== 'pre' && <b>{hide ? '·' : s.score}</b>}
          </span>
        ))}
      </span>
      <span className={`tp-res r-${g.state === 'post' ? result(g) : 'pre'}`}>{g.state === 'post' ? result(g) : g.state === 'pre' && isDateText(g.detail, g.start) ? new Date(g.start).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' }) : g.detail}</span>
    </Focusable>
  );
  return (
    <div className="page team-page" data-testid="team-page">
      <header className="gp-hero" style={{ ['--a' as string]: `#${data.color ?? '3a4a6b'}`, ['--h' as string]: '#0b0b10' }}>
        <Focusable className="chip sm gp-back" focusKey="TEAM-back" onEnter={() => nav(-1)} testId="team-back">
          <Icon name="back" size={16} /> {league.short}
        </Focusable>
        <div className="tp-head">
          <Badge s={{ name: data.name, short: data.short, logo: data.logo, color: data.color }} size={96} />
          <div>
            <h1 data-testid="team-name">{data.name}</h1>
            <p className="muted">{[data.record, data.standing, data.location].filter(Boolean).join(' · ')}</p>
            <FocusSection focusKey="TEAM-tools" row>
              <Focusable className="chip" onEnter={toggle} testId="team-follow" selected={on}>
                <Icon name={on ? 'check' : 'plus'} size={15} /> {on ? 'Following' : 'Follow'}
              </Focusable>
            </FocusSection>
          </div>
        </div>
      </header>
      <div className="tp-body">
        <div className="tp-wide"><LiveRail scope={{ label: data.short || data.name, words: [data.name, data.name.trim().split(/\s+/).slice(-1)[0] ?? data.name] }} title="Watch" hideWhenEmpty idPrefix="TPT" /></div>
        {!hide && done.length > 1 && <FormPanel games={[...done].reverse().slice(-12)} mine={mine} />}
        {!!data.teamStats?.length && (
          <section className="gp-panel tp-wide" data-testid="tp-stats">
            <h3>Season numbers{data.coach ? ` · Coach ${data.coach}` : ''}</h3>
            <div className="tp-stats">
              {data.teamStats.slice(0, 12).map((x, i) => (
                <div key={x.label} className="tp-stat" style={{ ['--i' as string]: i }}><strong>{x.value}</strong><span>{x.label}</span>{x.rank && <em>{x.rank}</em>}</div>
              ))}
            </div>
          </section>
        )}
        {!!data.roster?.length && (
          <section className="gp-panel tp-wide" data-testid="tp-roster">
            <h3>Roster</h3>
            <FocusSection focusKey="TP-roster" className="tp-roster">
              {data.roster.map((p, i) => (
                <Focusable key={p.id} as="div" focusKey={`TPP-${i}`} className="tp-pl" style={{ ['--i' as string]: i }} onEnter={() => nav(playerPath(lid, p.id))} testId={`tp-player-${p.id}`} label={`${p.name} player page`}>
                  {p.headshot ? <img src={p.headshot} alt="" loading="lazy" /> : <span className="ph">{p.name.split(' ').map((w) => w[0]).slice(0, 2).join('')}</span>}
                  <span><b>{p.name}</b><small>{[p.jersey ? `#${p.jersey}` : '', p.pos, p.age ? `${p.age}y` : ''].filter(Boolean).join(' · ')}</small></span>
                </Focusable>
              ))}
            </FocusSection>
          </section>
        )}
        <section className="gp-panel" data-testid="tp-next">
          <h3>Schedule</h3>
          {next.length ? <FocusSection focusKey="TP-N" className="tp-list">{next.map((g, i) => row(g, i, 'TPN'))}</FocusSection> : <p className="muted">No upcoming games listed.</p>}
        </section>
        <section className="gp-panel" data-testid="tp-results">
          <h3>Results</h3>
          {done.length ? <FocusSection focusKey="TP-R" className="tp-list">{done.map((g, i) => row(g, i, 'TPR'))}</FocusSection> : <p className="muted">No results yet.</p>}
        </section>
      </div>
    </div>
  );
}
export default TeamPage;

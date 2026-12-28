// A team, built like a club front door (sports redesign): a banner in the team colours (huge logo, record, streak, home arena,
// the next game as a card), then tabs: Overview (top numbers, form, next and last games, headlines) / Schedule / Roster (cutout
// cards by position group) / Stats (every season number as a bar from the league median, from its rank) / News. A tab with no
// data is not shown. Data: source.getTeamPage (ESPN through the BFF; nothing stored). Results stay hidden while spoilers are off.
import { registerAhead } from '../data/pages';
import { usePageTitle } from '../app/pageTitle';
import '../styles/sports-studio-events.css';
import '../styles/look-glass-sports.css';
import { NewsPic } from '../components/NewsPic';
import { imgUrl } from '../components/imgUrl';
import { useEffect, useMemo, useState } from 'react';
import { setTeamRecording } from '../app/pendingRec';
import { TEAM_LEAGUES, type AutoRecStatus, type AutoRecTeam } from '../../../shared/sports-autorec';
import { oddsVisible } from '../../../shared/odds';
import { DepthChart, InjuryList, Later, PowerRating, RankBoard } from '../components/b4Lazy';
import { useNavigate, useParams } from 'react-router-dom';
import { useApp, useData } from '../app/context';
import { Icon } from '../components/Icon';
import { LiveRail } from '../components/SportsTimeline';
import { ErrorNote, Spinner } from '../components/ui';
import { Face, heroColors, heroVars, isCutout, num } from '../components/athlete';
import { CountUp } from '../components/athleteCharts';
import { TeamFace } from '../components/sportsArt';
import { Focusable, FocusSection, useInitialFocus } from '../nav/spatial';
import { safeNews } from '../../../shared/sports-spoilers';
import { LEAGUE_TEAMS, leagueById, rankFraction, rankNumber, streakOf, teamKey, type RosterPlayer, type SportGame, type SportSide } from '../../../shared/sports';
import { Badge } from './sportsHub';
import { playerPath, untilLabel } from './PlayerPage';
import '../styles/sports2.css';
import '../styles/sports.css';
import '../styles/athlete.css';
import { usePageState, usePageStateOf } from '../nav/restore';
import '../styles/sports-fit.css';
import '../styles/sports-b5.css';
import LiveDock from '../components/LiveDock';
import { fadeSwap } from '../nav/pageFade';
import { airsOn } from '../../../shared/networks';
import { fmtDate } from '../../../shared/date-format';

type Mine = (g: SportGame) => SportSide | undefined;
type Tab = 'overview' | 'schedule' | 'roster' | 'depth' | 'injuries' | 'stats' | 'news';

/** "Record every game" beside Follow: the same household rule as Sports › Recording (not for kids, nor where the server has no DVR) */
function RecordTeam({ team }: { team: AutoRecTeam }) {
  const { source, profile, toast } = useApp();
  const nav = useNavigate();
  const [on, setOn] = useState<boolean | null>(null);
  const [busy, setBusy] = useState(false);
  const can = !profile?.isKids && !!source.getAutoRec && TEAM_LEAGUES.includes(team.league);
  const mine = (r: AutoRecStatus) => r.rules.teams.some((t) => t.league === team.league && t.teamId === team.teamId);
  useEffect(() => {
    let live = true;
    setOn(null);
    if (can) void source.getAutoRec!().then((r) => live && r.available && setOn(mine(r)), () => undefined);
    return () => void (live = false);
  }, [team.league, team.teamId, can]); // eslint-disable-line react-hooks/exhaustive-deps
  if (on === null) return null;
  const flip = async () => {
    if (busy) return;
    setBusy(true);
    try {
      const now = mine(await setTeamRecording(source, team, !on));
      setOn(now);
      if (now) toast(`Every ${team.name} game will be recorded`, 'ok', { label: 'See the list', run: () => nav('/live/recordings') });
      else toast(`${team.name} games won’t be recorded from now on`, 'info');
    } catch (e) {
      toast(`Couldn’t change it: ${(e as Error).message || 'try again'}`, 'err');
    } finally {
      setBusy(false);
    }
  };
  return (
    <Focusable className="chip gp-rec" onEnter={() => void flip()} testId="team-record" selected={on} label={on ? `Stop recording every ${team.name} game` : `Record every ${team.name} game`}>
      <i className="rec-dot" aria-hidden="true" /> {on ? 'Recording every game' : 'Record every game'}
    </Focusable>
  );
}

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
    <section className="gp-panel tm-wide" data-testid="tp-form">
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

const GROUP_LABEL: Record<string, string> = { offense: 'Offense', defense: 'Defense', specialTeam: 'Special teams', injuredReserveOrOut: 'Injured reserve / out', practiceSquad: 'Practice squad', suspended: 'Suspended' };
const GROUP_LAST = ['Injured reserve / out', 'Practice squad', 'Suspended'];
const POS_GROUP: Record<string, Record<string, string>> = {
  basketball: { G: 'Guards', F: 'Forwards', C: 'Centers', PG: 'Guards', SG: 'Guards', SF: 'Forwards', PF: 'Forwards' },
  soccer: { G: 'Goalkeepers', GK: 'Goalkeepers', D: 'Defenders', M: 'Midfielders', F: 'Forwards', FW: 'Forwards', ST: 'Forwards' },
  baseball: { P: 'Pitchers', SP: 'Pitchers', RP: 'Pitchers', CP: 'Pitchers', C: 'Catchers', '1B': 'Infield', '2B': 'Infield', '3B': 'Infield', SS: 'Infield', LF: 'Outfield', CF: 'Outfield', RF: 'Outfield', OF: 'Outfield', DH: 'Designated hitters' },
};
/** the roster in position groups, in feed order (injured / practice squad last) */
export function rosterGroups(roster: RosterPlayer[], sport: string): { name: string; players: RosterPlayer[] }[] {
  const map = new Map<string, RosterPlayer[]>();
  for (const p of roster) {
    const name = p.group ? GROUP_LABEL[p.group] ?? p.group.replace(/^./, (c) => c.toUpperCase()) : POS_GROUP[sport]?.[p.pos ?? ''] ?? 'Roster';
    if (!map.has(name)) map.set(name, []);
    map.get(name)!.push(p);
  }
  const out = [...map].map(([name, players]) => ({ name, players }));
  return out.sort((a, b) => Number(GROUP_LAST.includes(a.name)) - Number(GROUP_LAST.includes(b.name)));
}

function RosterCard({ p, i, onOpen }: { p: RosterPlayer; i: number; onOpen: () => void }) {
  const no = (p.jersey ?? '').replace(/[^0-9A-Za-z]/g, '').slice(0, 3);
  return (
    <Focusable as="div" focusKey={`TPP-${p.id}`} className={`tm-card${isCutout(p.headshot) ? ' cut' : ''}${p.headshot ? '' : ' nopic'}`} style={{ ['--i' as string]: Math.min(i, 14) }} onEnter={onOpen} testId={`tp-player-${p.id}`} label={`${p.name} player page`}>
      {no && <b className="tm-card-no" aria-hidden="true">{no}</b>}
      <Face src={p.headshot} name={p.name} height={190} className="tp-card-img" />
      {p.status && <em className="tm-card-st">{p.status.replace(/^Injured Reserve$/, 'IR')}</em>}
      <span className="tm-card-name"><b>{p.name}</b><small>{[p.jersey ? (p.jersey.startsWith('#') ? p.jersey : `#${p.jersey}`) : '', p.pos, p.age ? `${p.age}y` : ''].filter(Boolean).join(' · ')}</small></span>
    </Focusable>
  );
}

registerAhead('/sports/team/', (source, rest) => {
  const [lid = '', id = ''] = rest.split('/').map(decodeURIComponent);
  void source.getTeamPage(lid, id);
});

export function TeamPage() {
  const { league: lid = '', id = '' } = useParams();
  const { source, settings, setSettings, profile } = useApp();
  const nav = useNavigate();
  const league = leagueById(lid);
  const { data, error, reload } = useData(() => source.getTeamPage(lid, id), [lid, id], `team:${lid}:${id}`);
  usePageTitle(data?.name);
  const key = teamKey(lid, id);
  // batch 4: depth chart, injuries, league rank strips and the power rating (each optional; a feed without it simply has no panel)
  const sp = leagueById(lid)?.sport;
  const rich = sp === 'football' || sp === 'basketball';
  const prob = oddsVisible({ probOn: settings.sportsWinProb, kids: profile?.isKids, hideScores: settings.spoilerFree }, 'prob');
  const depthQ = useData(() => (rich && sp === 'football' ? source.sx('team/depth', { league: lid, id }) : Promise.resolve(undefined)), [lid, id, rich], `depth:${lid}:${id}`);
  const injQ = useData(() => (rich ? source.sx('team/injuries', { league: lid, id }) : Promise.resolve(undefined)), [lid, id, rich], `inj:${lid}:${id}`);
  const lstQ = useData(() => (rich ? source.sx('league/team-stats', { league: lid }) : Promise.resolve(undefined)), [lid, rich], `lst:${lid}`);
  const eloQ = useData(() => (rich && prob ? source.sx('ratings', { league: lid }) : Promise.resolve(undefined)), [lid, rich, prob], `elo:${lid}:${prob}`);
  const depth = depthQ.data && depthQ.data.formations.some((f) => f.positions.some((q) => q.athletes.length)) ? depthQ.data : undefined;
  const injuries = injQ.data?.items.length ? injQ.data.items : undefined;
  const leagueStats = lstQ.data?.teams.some((t) => t.id === id) ? lstQ.data : undefined;
  const elo = eloQ.data?.shipped ? eloQ.data : undefined;
  const favs = useMemo(() => new Set(settings.favoriteTeams ?? []), [settings.favoriteTeams]);
  const on = !!key && favs.has(key);
  const hide = settings.spoilerFree !== false;
  const [tab, setTab] = usePageStateOf<Tab>('tab', 'overview', true);
  const [grp, setGrp] = usePageState('grp', 'All', true);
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
  const isHome = (g: SportGame) => !!g.sides && g.sides[1] === mine(g);
  const result = (g: SportGame) => {
    const m = mine(g);
    if (!m || hide) return 'Final';
    return m.winner ? 'W' : m.winner === false ? 'L' : 'T';
  };
  // the source sometimes puts the date in `detail`; the row already shows it on the left, so show the kick-off time instead
  const isDateText = (d: string | undefined, start: string) => !d || d === fmtDate(start, { month: 'short', day: 'numeric' }) || /^[A-Z][a-z]{2} \d{1,2}$/.test(d);
  const open = (g: SportGame) => nav(`/sports/game/${encodeURIComponent(lid)}/${g.id}`);
  const row = (g: SportGame, i: number, prefix: string) => (
    <Focusable key={g.id} as="div" focusKey={`${prefix}-${i}`} className={`tm-game k-${g.state}`} onEnter={() => open(g)} testId={`tp-game-${g.id}`} label={g.name}>
      <span className="tm-date">{fmtDate(g.start, { weekday: 'short', month: 'short', day: 'numeric' })}</span>
      <span className="tm-ha">{isHome(g) ? 'vs' : '@'}</span>
      <span className="tm-teams">
        {g.sides?.map((s, k) => (
          <span key={k} className={`tm-t${s === mine(g) ? ' me' : ''}`}>
            <Badge s={s} size={28} league={lid} />
            {s.short}
            {g.state !== 'pre' && <b>{hide ? '·' : s.score}</b>}
          </span>
        ))}
        {airsOn(g) && <small className="tm-on">{airsOn(g)}</small>}
      </span>
      <span className={`tm-res r-${g.state === 'post' ? result(g) : 'pre'}`}>{g.state === 'post' ? result(g) : g.state === 'pre' && isDateText(g.detail, g.start) ? fmtDate(g.start, { hour: 'numeric', minute: '2-digit' }) : g.detail}</span>
    </Focusable>
  );
  const hasStats = !!data.teamStats?.length;
  const tabs: [Tab, string][] = [['overview', 'Overview']];
  if (data.games.length) tabs.push(['schedule', 'Schedule']);
  if (data.roster?.length) tabs.push(['roster', 'Roster']);
  if (depth) tabs.push(['depth', 'Depth chart']);
  if (injuries) tabs.push(['injuries', 'Injuries']);
  if (hasStats || leagueStats) tabs.push(['stats', 'Stats']);
  const news = safeNews(data.news ?? [], hide);
  if (news.length) tabs.push(['news', 'News']);
  const cur: Tab = tabs.some(([k]) => k === tab) ? tab : 'overview';
  const upNext = next.find((g) => g.state === 'in') ?? next[0];
  const streak = hide ? undefined : streakOf([...done].reverse().map((g) => result(g)).filter((r) => r === 'W' || r === 'L' || r === 'T'));
  const groups = data.roster?.length ? rosterGroups(data.roster, league.sport) : [];
  const shownGroups = grp === 'All' ? groups : groups.filter((g) => g.name === grp);
  const col = heroColors(data.color, data.alt);
  const [wins, losses] = (data.record ?? '').split('-');
  const nTeams = LEAGUE_TEAMS[lid];
  return (
    <div className="page team-page sx2" data-testid="team-page" style={heroVars(data.color, data.alt)}>
      <LiveDock shortcut={false} />
      <header className="tm-hero" style={heroVars(data.color, data.alt)}>
        <div className="pp-wash" aria-hidden="true" />
        {imgUrl(data.logo) && <img className="tm-ghost" src={imgUrl(data.logo)} alt="" aria-hidden="true" decoding="async" />}
        <TeamFace roster={data.roster} sport={league.sport} color={data.color} league={lid} />
        <Focusable className="chip sm gp-back" focusKey="TEAM-back" onEnter={() => nav(-1)} testId="team-back">
          <Icon name="back" size={16} /> {league.short}
        </Focusable>
        <div className="tm-main">
          <div className="tm-id">
            <Badge s={{ name: data.name, short: data.short, logo: data.logo, color: data.color, teamId: id }} size={132} league={lid} />
            <div className="tm-who">
              <p className="pp-kicker">{[league.short, data.location].filter(Boolean).join(' · ')}</p>
              <h1 data-testid="team-name">{data.name}</h1>
              <div className="pp-chips">
                {data.record && <span className="tm-record"><b>{wins}</b>{losses !== undefined && <><i>–</i><b>{losses}</b></>}{data.record.split('-').length > 2 && <b>{`–${data.record.split('-').slice(2).join('–')}`}</b>}</span>}
                {data.standing && <span className="pp-chip">{data.standing}</span>}
                {streak && streak.n >= 2 && <span className={`pp-chip streak k-${streak.kind}`}>{streak.kind}{streak.n} streak</span>}
                {data.venue && <span className="pp-chip dim">{data.venue}</span>}
              </div>
              <FocusSection focusKey="TEAM-tools" row>
                <Focusable className="chip" onEnter={toggle} testId="team-follow" selected={on}>
                  <Icon name={on ? 'check' : 'plus'} size={15} /> {on ? 'Following' : 'Follow'}
                </Focusable>
                <RecordTeam team={{ league: lid, teamId: id, name: data.name, ...(data.short ? { short: data.short } : {}), ...(data.logo ? { logo: data.logo } : {}), ...(data.color ? { color: data.color } : {}) }} />
              </FocusSection>
            </div>
          </div>
          {upNext && upNext.sides && (
            <Focusable as="div" className={`tm-nextcard${upNext.state === 'in' ? ' live' : ''}`} onEnter={() => open(upNext)} testId="tm-next" label="Open the next game">
              <small>{upNext.state === 'in' ? 'Live now' : 'Next game'}</small>
              <span className="tm-nx-teams">
                {upNext.sides.map((s, k) => <Badge key={k} s={s} size={54} league={lid} />)}
              </span>
              <b>{isHome(upNext) ? 'vs' : '@'} {upNext.sides.find((s) => s !== mine(upNext))?.name ?? upNext.name}</b>
              <span className="tm-nx-when">{upNext.state === 'in' ? (hide ? 'In progress' : upNext.detail) : `${fmtDate(upNext.start, { weekday: 'short', month: 'short', day: 'numeric' })} · ${fmtDate(upNext.start, { hour: 'numeric', minute: '2-digit' })}`}{airsOn(upNext) ? ` · ${airsOn(upNext)}` : ''}</span>
              {upNext.state !== 'in' && <em>{untilLabel(Date.parse(upNext.start))}</em>}
            </Focusable>
          )}
        </div>
      </header>
      {tabs.length > 1 && (
        <FocusSection focusKey="TP-tabs" className="gp-tabs pp-tabs" row testId="tp-tabs">
          {tabs.map(([k, label]) => (
            <Focusable key={k} focusKey={`TP-tab-${k}`} className={`chip${cur === k ? ' on' : ''}`} selected={cur === k} onEnter={() => fadeSwap(() => setTab(k))} testId={`tp-tab-${k}`}>{label}</Focusable>
          ))}
        </FocusSection>
      )}
      <div className="tm-body" key={cur}>
        {cur === 'overview' && (
          <>
            <div className="tm-wide"><LiveRail scope={{ label: data.short || data.name, words: [data.name, data.name.trim().split(/\s+/).slice(-1)[0] ?? data.name] }} title="Watch" hideWhenEmpty idPrefix="TPT" /></div>
            {hasStats && (
              <section className="tm-wide tm-top" data-testid="tp-top" style={{ ['--ar' as string]: col.ar, ['--a' as string]: col.a }}>
                {data.teamStats!.slice(0, 4).map((x, i) => (
                  <div key={x.label} className="pp-tile" style={{ ['--i' as string]: i }}>
                    <strong><CountUp value={x.value} /></strong>
                    <span>{x.label}</span>
                    {x.rank && <em>{x.rank}</em>}
                  </div>
                ))}
              </section>
            )}
            {injuries && <Later h={8}><InjuryList league={lid} items={injuries} limit={4} onMore={() => setTab('injuries')} /></Later>}
            {!hide && done.length > 1 && <FormPanel games={[...done].reverse().slice(-12)} mine={mine} />}
            {next.length > 0 && (
              <section className="gp-panel" data-testid="tp-up">
                <h3>Coming up</h3>
                <FocusSection focusKey="TP-UP" className="tm-list">{next.slice(0, 3).map((g, i) => row(g, i, 'TPU'))}</FocusSection>
              </section>
            )}
            {done.length > 0 && (
              <section className="gp-panel" data-testid="tp-last">
                <h3>Last results</h3>
                <FocusSection focusKey="TP-LAST" className="tm-list">{done.slice(0, 3).map((g, i) => row(g, i, 'TPL'))}</FocusSection>
              </section>
            )}
            {!!news.length && (
              <section className="gp-panel tm-wide" data-testid="tp-headlines">
                <h3>Headlines</h3>
                <ul className="pp-news">{news.slice(0, 3).map((n) => <li key={n.id}><NewsPic src={n.image} width={160} height={90} /><span><b>{n.headline}</b>{n.summary && <small>{n.summary}</small>}</span></li>)}</ul>
              </section>
            )}
          </>
        )}
        {cur === 'schedule' && (
          <>
            <section className="gp-panel" data-testid="tp-next">
              <h3>Upcoming<span className="pp-h3r">{next.length} games</span></h3>
              {next.length ? <FocusSection focusKey="TP-N" className="tm-list">{next.map((g, i) => row(g, i, 'TPN'))}</FocusSection> : <p className="muted">No upcoming games listed.</p>}
            </section>
            <section className="gp-panel" data-testid="tp-results">
              <h3>Results<span className="pp-h3r">{done.length} games</span></h3>
              {done.length ? <FocusSection focusKey="TP-R" className="tm-list">{done.map((g, i) => row(g, i, 'TPR'))}</FocusSection> : <p className="muted">No results yet.</p>}
            </section>
          </>
        )}
        {cur === 'roster' && !!groups.length && (
          <section className="tm-wide tm-rosterwrap" data-testid="tp-roster" style={{ ['--ar' as string]: col.ar, ['--hr' as string]: col.hr, ['--a' as string]: col.a }}>
            {groups.length > 1 && (
              <FocusSection focusKey="TP-groups" className="gp-tabs tm-groups" row>
                {['All', ...groups.map((g) => g.name)].map((g) => <Focusable key={g} focusKey={`TP-grp-${g}`} className={`chip sm${grp === g ? ' on' : ''}`} selected={grp === g} onEnter={() => setGrp(g)} testId={`tp-grp-${g}`}>{g}{g !== 'All' && <small> {groups.find((x) => x.name === g)!.players.length}</small>}</Focusable>)}
              </FocusSection>
            )}
            {data.coach && <p className="tm-coach muted">Head coach · <b>{data.coach}</b></p>}
            {shownGroups.map((g) => (
              <div key={g.name} className="tm-group">
                {(groups.length > 1) && <h3>{g.name}<span className="pp-h3r">{g.players.length}</span></h3>}
                <FocusSection focusKey={`TP-roster-${g.name}`} className="tm-cards">
                  {g.players.map((p, i) => <RosterCard key={p.id} p={p} i={i} onOpen={() => nav(playerPath(lid, p.id))} />)}
                </FocusSection>
              </div>
            ))}
          </section>
        )}
        {cur === 'depth' && depth && <div className="tm-wide"><Later h={14}><DepthChart league={lid} depth={depth} /></Later></div>}
        {cur === 'injuries' && injuries && <div className="tm-wide"><Later h={10}><InjuryList league={lid} items={injuries} /></Later></div>}
        {cur === 'stats' && leagueStats && <Later h={16}><RankBoard stats={leagueStats} teamId={id} /></Later>}
        {cur === 'stats' && elo && <Later h={8}><PowerRating table={elo} team={data.name} /></Later>}
        {cur === 'stats' && hasStats && (
          <section className="gp-panel tm-wide" data-testid="tp-stats">
            <h3>Season numbers{data.coach ? ` · Coach ${data.coach}` : ''}<span className="pp-h3r">{nTeams ? `bars from the league median · rank of ${nTeams}` : 'league rank'}</span></h3>
            <FocusSection focusKey="TP-stats" className="tm-statrows">
              {data.teamStats!.map((x, i) => {
                const r = rankNumber(x.rank);
                const f = rankFraction(r, nTeams);
                const d = f === undefined ? 0 : (f - 0.5) * 2;
                return (
                  <Focusable key={x.label} as="div" focusKey={`TP-st-${i}`} className="tm-statrow" style={{ ['--i' as string]: i, ['--w' as string]: Math.abs(d) }} testId={`tp-stat-${i}`} label={`${x.label}: ${x.value}${x.rank ? `, ${x.rank} in the league` : ''}`}>
                    <span className="tm-sr-l">{x.label}</span>
                    <strong>{x.value}</strong>
                    {f !== undefined ? (
                      <span className={`tm-sr-track ${d >= 0 ? 'up' : 'down'}`}><i /></span>
                    ) : <span className="tm-sr-track none" />}
                    <em className={f === undefined ? '' : f >= 0.66 ? 't-elite' : f >= 0.4 ? 't-good' : f >= 0.2 ? 't-avg' : 't-low'}>{x.rank ?? '–'}{r && nTeams && x.rank ? <small> of {nTeams}</small> : null}</em>
                  </Focusable>
                );
              })}
            </FocusSection>
          </section>
        )}
        {cur === 'news' && !!news.length && (
          <section className="gp-panel tm-wide" data-testid="tp-news">
            <h3>Headlines</h3>
            <ul className="pp-news">{news.map((n) => <li key={n.id}><NewsPic src={n.image} width={160} height={90} /><span><b>{n.headline}</b>{n.summary && <small>{n.summary}</small>}</span></li>)}</ul>
          </section>
        )}
      </div>
    </div>
  );
}
export default TeamPage;

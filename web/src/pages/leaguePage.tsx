// One full page per league (round 26): a themed hero, a "watch live" strip of the games that have a channel, today's games,
// stat leaders, the table and headlines. Overview shows a bit of everything; the other tabs give each its own room.
// Data: ESPN through the BFF (getScoreboard / getStandings / getSportsLeaders / getSportsNews); nothing is stored.
import { useEffect, useMemo, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { useApp, useData } from '../app/context';
import { Icon } from '../components/Icon';
import { SportsTimeline } from '../components/SportsTimeline';
import { proc } from '../art/procedural';
import { Art, ErrorNote } from '../components/ui';
import { Focusable, FocusSection, useInitialFocus } from '../nav/spatial';
import { channelsForLeague, leagueById, leagueTheme, teamKey, type League, type LeaderBoard, type LeagueLeaders, type SportGame, type SportNewsItem, type SportSide, type Standings } from '../../../shared/sports';
import type { LiveChannel, RecordingsData } from '../../../shared/types';
import { DEFAULT_SPORTS_VIEW } from '../../../shared/types';
import { playerPath } from './PlayerPage';
import { addDays, Badge, Detail, GameCard, StandingsView, ymd } from './sportsHub';
import { SkeletonRows, useNow } from './sportsLive';
import { countdownLabel, leagueMark, margin } from '../../../shared/sports-live';
import '../styles/sports.css';
import '../styles/league.css';
import '../styles/sports3.css';

type Tab = 'overview' | 'scores' | 'standings' | 'leaders' | 'news';
const initials = (n: string) => n.split(/\s+/).map((w) => w[0]).slice(0, 2).join('').toUpperCase();

function Face({ src, name, size = 56 }: { src?: string; name: string; size?: number }) {
  const [bad, setBad] = useState(false);
  return !src || bad ? (
    <span className="lg-face ph" style={{ width: size, height: size, fontSize: size * 0.34 }} aria-hidden="true">{initials(name)}</span>
  ) : (
    <img className="lg-face" src={src} width={size} height={size} alt="" loading="lazy" decoding="async" onError={() => setBad(true)} />
  );
}

function ChannelShelf({ league, items, onAir }: { league: League; items: { c: LiveChannel; why: string }[]; onAir: (c: LiveChannel) => { title: string } | undefined; }) {
  const nav = useNavigate();
  return (
    <section className="lg-block" data-testid="league-watch">
      <h2 className="lg-h">Watch {league.short} live <small>{items.length} channel{items.length === 1 ? '' : 's'} on your lineup</small></h2>
      <FocusSection focusKey="LG-channels" className="lg-chan-row" row testId="league-channels">
        {items.map(({ c, why }, i) => {
          const p = onAir(c);
          return (
            <Focusable key={c.id} as="div" focusKey={`LG-CH-${i}`} className="lg-chan" onEnter={() => nav(`/play/${encodeURIComponent(c.id)}?channel=1`)} testId={`lg-ch-${c.id}`} label={`${c.name}${p ? `, ${p.title}` : ''}`}>
              <span className="lg-chan-art"><Art image={c.logo ?? proc(c.logoSeed, c.name, 'logo')} alt={c.name} w={240} /></span>
              <span className="lg-chan-meta">
                <b>{c.number} · {c.name}</b>
                <small>{p ? p.title : why === 'league' ? 'League channel' : 'Nothing on now'}</small>
              </span>
              {p && <i className="lg-chan-live">LIVE</i>}
            </Focusable>
          );
        })}
      </FocusSection>
    </section>
  );
}

function LeaderCard({ b, k, lid }: { b: LeaderBoard; k: string; lid: string }) {
  const nav = useNavigate();
  const [top, ...rest] = b.rows;
  if (!top) return null;
  const open = (id?: string) => (id ? nav(playerPath(lid, id)) : undefined);
  return (
    <div className="lg-leader" data-testid={`leader-${b.key}`}>
      <h3>{b.label}</h3>
      <Focusable as="div" focusKey={k} className="lg-leader-top" onEnter={() => open(top.athleteId)} testId={`leader-top-${b.key}`} label={`${top.name} player page`}>
        <Face src={top.headshot} name={top.name} size={72} />
        <div className="lg-leader-who">
          <b>{top.name}</b>
          <span>{top.teamLogo ? <img src={top.teamLogo} alt="" width={16} height={16} loading="lazy" /> : null}{top.team ?? ''}</span>
        </div>
        <strong className="lg-leader-val">{top.value}</strong>
      </Focusable>
      <ol className="lg-leader-rest">
        {rest.map((r) => (
          <Focusable key={r.rank} as="li" focusKey={`${k}-${r.rank}`} onEnter={() => open(r.athleteId)} testId={`leader-row-${b.key}-${r.rank}`} label={`${r.name} player page`}>
            <i>{r.rank}</i>
            <Face src={r.headshot} name={r.name} size={28} />
            <span>{r.name}{r.team ? <small> {r.team}</small> : null}</span>
            <em>{r.value}</em>
          </Focusable>
        ))}
      </ol>
    </div>
  );
}

function MiniTable({ data, league }: { data: Standings; league: League }) {
  const nav = useNavigate();
  const g = data.groups[0];
  if (!g) return null;
  const col = data.columns.find((c) => c.key === 'points') ?? data.columns.find((c) => c.key === 'winPercent') ?? data.columns[0];
  return (
    <div className="lg-mini" data-testid="mini-table">
      <div className="lg-mini-head"><b>{g.name}</b><span>{col?.label}</span></div>
      {g.rows.slice(0, 7).map((r, i) => (
        <Focusable key={r.team.name} as="div" focusKey={`LG-MT-${i}`} className="lg-mini-row" onEnter={() => (league.kind === 'match' && r.teamId ? nav(`/sports/team/${encodeURIComponent(league.id)}/${encodeURIComponent(r.teamId)}`) : undefined)}>
          <i>{r.rank}</i>
          <Badge s={r.team} size={24} />
          <span>{r.team.name}</span>
          <em>{col ? r.values[col.key] : ''}</em>
        </Focusable>
      ))}
    </div>
  );
}

function NewsList({ items, prefix, limit }: { items: SportNewsItem[]; prefix: string; limit?: number }) {
  return (
    <FocusSection focusKey={`LG-${prefix}`} className="sn-list lg-news" testId="sports-news">
      {items.slice(0, limit ?? 12).map((n, i) => (
        <Focusable key={n.id} as="div" focusKey={`${prefix}-${i}`} className="sn-card" onEnter={() => n.url && window.open(n.url, '_blank', 'noopener,noreferrer')} testId={`news-${i}`}>
          {n.image ? <img src={n.image} alt="" loading="lazy" decoding="async" /> : <span className="sn-ph" />}
          <div>
            <b>{n.headline}</b>
            {n.summary && <p>{n.summary}</p>}
            <small>{[n.byline, n.published && new Date(n.published).toLocaleDateString('en-US', { month: 'short', day: 'numeric' })].filter(Boolean).join(' · ')}</small>
          </div>
        </Focusable>
      ))}
    </FocusSection>
  );
}

export function LeaguePage() {
  const { id = '' } = useParams();
  const league = leagueById(id);
  if (!league) return <div className="page"><p className="empty">That league isn’t covered here.</p></div>;
  return <LeagueBody key={league.id} league={league} />;
}

function LeagueBody({ league }: { league: League }) {
  const { source, settings, setSettings, profile } = useApp();
  const nav = useNavigate();
  const theme = leagueTheme(league.id);
  const hide = settings.spoilerFree;
  // hide-by-exclusion, per profile (saved with the settings): a group added later shows by default
  const sv = settings.sportsView ?? DEFAULT_SPORTS_VIEW;
  const gkey = (g: string) => `${league.id}.overview.${g}`;
  const shown = (g: string) => !sv.hidden.includes(gkey(g));
  const flip = (g: string) => setSettings({ ...settings, sportsView: { ...sv, hidden: shown(g) ? [...sv.hidden, gkey(g)] : sv.hidden.filter((k) => k !== gkey(g)) } });
  const [custom, setCustom] = useState(false);
  const favs = useMemo(() => new Set(settings.favoriteTeams ?? []), [settings.favoriteTeams]);
  const [tab, setTab] = useState<Tab>('overview');
  const [offset, setOffset] = useState(0);
  const [game, setGame] = useState<SportGame | null>(null);
  const date = ymd(addDays(offset));
  const today = ymd(addDays(0));
  const sb = useData(() => source.getScoreboard(league.id, date), [league.id, date, profile?.id], `sb:${league.id}:${date}`);
  const todayBoard = useData(() => (date === today ? Promise.resolve(undefined) : source.getScoreboard(league.id, today)), [league.id, date, today, profile?.id], date === today ? undefined : `sb:${league.id}:${today}`);
  const guide = useData(() => source.getLiveGuide({ hours: 36, sports: true }).catch(() => [] as LiveChannel[]), [], 'live:guide:sports');
  const rec = useData(() => source.getRecordings().catch(() => ({ recordings: [], scheduled: [], series: [] }) as RecordingsData), [], 'live:recordings');
  const st = useData(() => (league.standings ? source.getStandings(league.id) : Promise.resolve(undefined)), [league.id, profile?.id], league.standings ? `st:${league.id}` : undefined);
  const leaders = useData<LeagueLeaders | undefined>(() => source.getSportsLeaders(league.id).catch(() => undefined), [league.id, profile?.id], `ld:${league.id}`);
  const news = useData(() => source.getSportsNews(league.id).catch(() => [] as SportNewsItem[]), [league.id, profile?.id], `news:${league.id}`);
  const games = sb.data?.games ?? [];
  const todays = (date === today ? sb.data : todayBoard.data)?.games ?? [];
  const live = todays.filter((g) => g.state === 'in');
  const [pill, setPill] = useState<null | 'live' | 'today'>(null);
  const now = useNow();
  // the hero's scoreboard: a followed team's live game, else the closest live game, else the next to start
  const feature = useMemo(() => {
    const m = todays.filter((g) => g.sides);
    const mine = (g: SportGame) => g.sides?.some((s) => favs.has(teamKey(league.id, s.teamId) ?? '-')) ? 1 : 0;
    const l = m.filter((g) => g.state === 'in').sort((a, b) => mine(b) - mine(a) || margin(a) - margin(b));
    return l[0] ?? m.filter((g) => g.state === 'pre').sort((a, b) => Date.parse(a.start) - Date.parse(b.start))[0];
  }, [todays, favs, league.id]);
  const channels = guide.data ?? [];
  // every channel that carries this league: its own channels, the networks of today's games, anything airing it now
  const carriers = useMemo(() => channelsForLeague(league, channels, todays.map((g) => g.broadcast)), [league, channels, todays]);
  const onAir = (c: LiveChannel) => c.programs.find((p) => Date.parse(p.start) <= Date.now() && Date.parse(p.end) > Date.now());
  // the preview strip plays up to 4: carriers of live games first, then league channels that are airing something
  const streamable = useMemo(() => carriers.filter((x) => x.why === 'game' || !!onAir(x.c)).map((x) => x.c), [carriers]);
  useEffect(() => {
    if (!live.length) return;
    const t = setInterval(() => { sb.reload(); }, 30_000);
    return () => clearInterval(t);
  }, [live.length, sb.reload]);
  useInitialFocus('LG-tab-overview', [league.id]);
  const toggle = (s: SportSide) => {
    const k = teamKey(league.id, s.teamId);
    if (!k) return;
    const next = new Set(favs);
    if (next.has(k)) next.delete(k);
    else next.add(k);
    setSettings({ ...settings, favoriteTeams: [...next] });
  };
  const open = (g: SportGame) => (g.sides && league.kind === 'match' ? nav(`/sports/game/${encodeURIComponent(league.id)}/${encodeURIComponent(g.id)}`) : setGame(g));
  const tabs: Tab[] = ['overview', 'scores', ...(league.standings ? (['standings'] as Tab[]) : []), ...(leaders.data?.boards.length ? (['leaders'] as Tab[]) : []), 'news'];
  const label: Record<Tab, string> = { overview: 'Overview', scores: league.kind === 'field' ? 'Results' : 'Scores', standings: 'Standings', leaders: 'Leaders', news: 'Headlines' };
  let n = 0;
  const grid = (list: SportGame[]) => (
    <div className="sg-grid lg-games">
      {list.map((g) => (
        <GameCard key={g.id} g={g} i={n++} league={league} hide={hide} favs={favs} channels={channels} open={open} now={now} />
      ))}
    </div>
  );
  const sections = (list: SportGame[]) => {
    const mine = list.filter((g) => g.sides?.some((s) => favs.has(teamKey(league.id, s.teamId) ?? '-')));
    const rest = list.filter((g) => !mine.includes(g));
    const part = (title: string, l: SportGame[], key: string) => (l.length ? (
      <FocusSection key={key} focusKey={`SB-${key}`} className="lg-block" row>
        <h2 className="lg-h">{title}</h2>
        {grid(l)}
      </FocusSection>
    ) : null);
    return (
      <>
        {part('Your teams', mine, 'mine')}
        {part('Live now', rest.filter((g) => g.state === 'in'), 'live')}
        {part(league.kind === 'match' ? 'Upcoming' : 'Coming up', rest.filter((g) => g.state === 'pre'), 'pre')}
        {part(league.kind === 'match' ? 'Final' : 'Results', rest.filter((g) => g.state === 'post'), 'post')}
      </>
    );
  };
  const days = Array.from({ length: 7 }, (_, i) => i - 3);
  return (
    <div className="page league-page" data-testid="league-page" style={{ ['--la' as string]: theme.a, ['--lb' as string]: theme.b }}>
      <header className="lg-hero">
        <span className="lg-mark" aria-hidden="true">{leagueMark(league.short)}</span>
        <Focusable className="chip sm lg-back" onEnter={() => nav('/sports')} testId="league-back" label="All sports">
          <Icon name="back" size={16} /> All sports
        </Focusable>
        <div className="lg-hero-body">
          <small className="lg-kicker">{league.group}</small>
          <h1>{league.name}</h1>
          {theme.tagline && <p>{theme.tagline}</p>}
          <div className="lg-chips">
            {live.length > 0 && <Focusable className="lg-pill live" onEnter={() => setPill(pill === 'live' ? null : 'live')} testId="pill-live" selected={pill === 'live'} label={`${live.length} live now. Show which`}><i className="sg-dot" /> {live.length} live now</Focusable>}
            {todays.length > 0 && <Focusable className="lg-pill" onEnter={() => setPill(pill === 'today' ? null : 'today')} testId="pill-today" selected={pill === 'today'} label={`${todays.length} ${league.kind === 'field' ? 'events' : 'games'} today. Show which`}>{todays.length} {league.kind === 'field' ? 'events' : 'games'} today</Focusable>}
            {streamable.length > 0 && <span className="lg-pill">{streamable.length} on your channels</span>}
          </div>
          {pill && (
            <ul className="lg-pill-list" data-testid="pill-list" aria-label={pill === 'live' ? 'Live now' : 'Today'}>
              {(pill === 'live' ? live : todays).map((g) => (
                <li key={g.id}>
                  <Focusable as="div" className="lg-pl-row" onEnter={() => nav(`/sports/game/${encodeURIComponent(league.id)}/${encodeURIComponent(g.id)}`)} testId={`pill-game-${g.id}`} label={g.sides ? `${g.sides[0].name} versus ${g.sides[1].name}` : g.name}>
                    <span className="lg-pl-t">{g.sides ? `${g.sides[0].short} · ${g.sides[1].short}` : g.name}</span>
                    <span className={`lg-pl-s${g.state === 'in' ? ' live' : ''}`}>{g.state === 'in' ? (hide ? 'Live' : g.detail) : g.state === 'pre' ? new Date(g.start).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }) : 'Final'}</span>
                  </Focusable>
                </li>
              ))}
            </ul>
          )}
        </div>
        {feature?.sides && league.kind === 'match' && (
          <Focusable as="div" className="lg-feature" onEnter={() => nav(`/sports/game/${encodeURIComponent(league.id)}/${encodeURIComponent(feature.id)}`)} testId="league-feature" label={`${feature.sides[0].name} versus ${feature.sides[1].name}`}>
            <span className="lf-t"><Badge s={feature.sides[0]} size={44} />{feature.sides[0].short}</span>
            <span className="lf-s">{feature.state === 'pre' || hide ? '' : feature.sides[0].score}</span>
            <span className="lf-mid">
              <span className={`sx-chip ${feature.state === 'in' ? 'live' : 'soon'}`}>{feature.state === 'in' && <i className="sg-dot" />}{feature.state === 'in' ? (hide ? 'Live' : feature.detail) : countdownLabel(Date.parse(feature.start), now)}</span>
            </span>
            <span className="lf-s">{feature.state === 'pre' || hide ? '' : feature.sides[1].score}</span>
            <span className="lf-t"><Badge s={feature.sides[1]} size={44} />{feature.sides[1].short}</span>
          </Focusable>
        )}
        {league.id === 'f1' && (
          <Focusable className="chip lg-f1" onEnter={() => nav('/sports/f1')} testId="league-f1" label="Season analytics">
            <Icon name="sports" size={16} /> Season analytics
          </Focusable>
        )}
        <Focusable className="chip icon lg-custom" onEnter={() => setCustom((v) => !v)} testId="customize-toggle" selected={custom} label="Customize which sections show on this page">
          <Icon name="settings" size={18} />
          <span className="sp-tool-label">Customize</span>
        </Focusable>
        <Focusable className="chip icon lg-spoil" onEnter={() => setSettings({ ...settings, spoilerFree: !settings.spoilerFree })} testId="spoiler-toggle" selected={!settings.spoilerFree} label={settings.spoilerFree ? 'Scores hidden. Show scores' : 'Scores shown. Hide scores'}>
          <Icon name="eye" size={18} />
          <span className="sp-tool-label">{settings.spoilerFree ? 'Scores hidden' : 'Scores shown'}</span>
        </Focusable>
      </header>
      {custom && tab === 'overview' && (
        <FocusSection focusKey="LG-custom" className="lg-custom-panel" row testId="customize-panel">
          <small>Show on {league.short} overview (saved to your profile)</small>
          {([['timeline', 'Watch live'], ['channels', 'Channels'], ['standings', 'Standings'], ['leaders', 'Season leaders'], ['headlines', 'Headlines']] as const).map(([g, t]) => (
            <Focusable key={g} className={`chip sm${shown(g) ? ' on' : ''}`} onEnter={() => flip(g)} testId={`customize-${g}`} selected={shown(g)} label={`${t}: ${shown(g) ? 'shown' : 'hidden'}`}>{shown(g) ? '✓ ' : ''}{t}</Focusable>
          ))}
        </FocusSection>
      )}
      <div className="lg-nav">
        <FocusSection focusKey="LG-tabs" className="sg-seg glass-seg" row>
          {tabs.map((t) => (
            <Focusable key={t} focusKey={`LG-tab-${t}`} className={`seg${t === tab ? ' on' : ''}`} onEnter={() => setTab(t)} testId={`league-tab-${t}`} selected={t === tab}>
              {label[t]}
            </Focusable>
          ))}
        </FocusSection>
        {tab === 'scores' && (
          <FocusSection focusKey="SPORTS-days" className="sg-days" row>
            {days.map((d) => {
              const dt = addDays(d);
              return (
                <Focusable key={d} className={`sg-day${d === offset ? ' on' : ''}`} onEnter={() => setOffset(d)} testId={`day-${d}`} selected={d === offset}>
                  <small>{d === 0 ? 'Today' : dt.toLocaleDateString('en-US', { weekday: 'short' })}</small>
                  <b>{dt.getDate()}</b>
                </Focusable>
              );
            })}
          </FocusSection>
        )}
      </div>
      <div className="lg-body">
        {tab === 'overview' && (
          <>
            {shown('timeline') && <SportsTimeline channels={guide.data} rec={rec.data} scope={{ label: league.short, league, broadcasts: todays.map((g) => g.broadcast) }} title="Watch live" liveGames={live.length} reload={() => { guide.reload(); rec.reload(); }} idPrefix="LGT" />}
            {shown('channels') && carriers.length > 0 && <ChannelShelf league={league} items={carriers} onAir={onAir} />}
            <div className="lg-cols">
              <section className="lg-block lg-main">
                <h2 className="lg-h">{live.length ? 'On now & today' : 'Today'}</h2>
                {sb.error && !sb.data ? <ErrorNote error={sb.error} retry={sb.reload} /> : !sb.data ? <SkeletonRows n={6} /> : !todays.length ? (
                  <p className="empty lg-empty" data-testid="sports-empty">No {league.short} {league.kind === 'field' ? 'events' : 'games'} today. Open Scores for another day.</p>
                ) : (
                  <>{grid(todays.slice(0, 8))}{todays.length > 8 && <Focusable className="chip sm lg-more" onEnter={() => setTab('scores')}>All {todays.length} on Scores</Focusable>}</>
                )}
              </section>
              {shown('standings') && st.data && st.data.groups.length > 0 && (
                <aside className="lg-block lg-side">
                  <h2 className="lg-h">Standings</h2>
                  <MiniTable data={st.data} league={league} />
                  <Focusable className="chip sm lg-more" onEnter={() => setTab('standings')}>Full table</Focusable>
                </aside>
              )}
            </div>
            {shown('leaders') && leaders.data && leaders.data.boards.length > 0 && (
              <section className="lg-block">
                <h2 className="lg-h">Season leaders</h2>
                <FocusSection focusKey="LG-leaders-ov" className="lg-leaders" row>
                  {leaders.data.boards.slice(0, 3).map((b, i) => <LeaderCard key={b.key} b={b} k={`LG-LD-${i}`} lid={league.id} />)}
                </FocusSection>
                {leaders.data.boards.length > 3 && <Focusable className="chip sm lg-more" onEnter={() => setTab('leaders')}>All leaders</Focusable>}
              </section>
            )}
            {shown('headlines') && news.data && news.data.length > 0 && (
              <section className="lg-block">
                <h2 className="lg-h">Headlines</h2>
                <NewsList items={news.data} prefix="LGN" limit={4} />
              </section>
            )}
          </>
        )}
        {tab === 'scores' && (sb.error && !sb.data ? <ErrorNote error={sb.error} retry={sb.reload} /> : !sb.data ? <SkeletonRows n={6} /> : !games.length ? (
          <p className="empty lg-empty" data-testid="sports-empty">No {league.short} {league.kind === 'field' ? 'events' : 'games'} on {offset === 0 ? 'today' : new Date(`${date}T12:00:00`).toLocaleDateString('en-US', { weekday: 'long', month: 'short', day: 'numeric' })}. Try another day.</p>
        ) : sections(games))}
        {tab === 'standings' && (st.error && !st.data ? <ErrorNote error={st.error} retry={st.reload} /> : st.data ? <StandingsView data={st.data} league={league} favs={favs} toggle={toggle} /> : <SkeletonRows n={6} />)}
        {tab === 'leaders' && (
          <FocusSection focusKey="LG-leaders" className="lg-leaders all" testId="leaders">
            {(leaders.data?.boards ?? []).map((b, i) => <LeaderCard key={b.key} b={b} k={`LG-LD-${i}`} lid={league.id} />)}
          </FocusSection>
        )}
        {tab === 'news' && (news.data?.length ? <NewsList items={news.data} prefix="NEWS" /> : <p className="empty lg-empty">No headlines right now.</p>)}
      </div>
      <Detail g={game} league={league} hide={hide} favs={favs} toggle={toggle} onClose={() => setGame(null)} />
    </div>
  );
}

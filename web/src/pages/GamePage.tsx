// A game, the way the ESPN app shows it (round 21): colour-washed scoreboard header, win-probability chart, period linescore, team stat
// comparison bars, top performers with headshots, play timeline and box score tables. Each panel exists only if the sport and the
// game's state have the data (a game that hasn't started shows the preview: season stats, leaders, venue, broadcast).
import { addIntent, hasIntent, matchProgram, removeIntent } from '../app/pendingRec';
import { useEffect, useMemo, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { useApp, useData } from '../app/context';
import { Icon } from '../components/Icon';
import { ShotMap } from '../components/ShotMap';
import { LiveRail } from '../components/SportsTimeline';
import { ErrorNote, Spinner } from '../components/ui';
import { Focusable, FocusSection, useInitialFocus } from '../nav/spatial';
import { leagueById, teamKey, type BoxGroup, type GameDetail, type Performer, type SportSide, type TimelineItem } from '../../../shared/sports';
import { Badge } from './sportsHub';
import { playerPath } from './PlayerPage';
import '../styles/sports.css';

const col = (s: SportSide, fallback: string) => `#${s.color ?? fallback}`;
/** "Los Angeles Lakers" → "Lakers" */
const nick = (n: string) => n.trim().split(/\s+/).slice(-1)[0] ?? n;

function MatchupPanel({ d, hide }: { d: GameDetail; hide: boolean }) {
  const m = d.matchup!;
  const [away, home] = d.game.sides!;
  const pre = d.game.state === 'pre';
  const pct = (x: number) => Math.round(x * 100);
  const fmtMl = (n?: number) => (n == null ? '' : n > 0 ? `+${n}` : String(n));
  return (
    <section className="gp-panel gp-match" data-testid="matchup">
      <h3>{pre ? 'Matchup' : 'Before the game'}</h3>
      {m.prob && (
        <div className="gp-prob" data-testid="matchup-prob">
          <div className="gp-prob-names"><span><Badge s={away} size={22} />{away.short} <b>{pct(m.prob.away)}%</b></span><span><b>{pct(m.prob.home)}%</b> {home.short}<Badge s={home} size={22} /></span></div>
          <div className="gp-prob-bar" role="img" aria-label={`${away.short} ${pct(m.prob.away)} percent, ${home.short} ${pct(m.prob.home)} percent`}>
            <i style={{ width: `${m.prob.away * 100}%`, background: col(away, 'ff6b6b') }} />
            <i style={{ width: `${m.prob.home * 100}%`, background: col(home, '4aa3ff') }} />
          </div>
          <small>{m.prob.source === 'projection' ? 'ESPN matchup predictor' : 'Implied by the betting line, margin removed'}{pre ? '' : ' · pre-game'}</small>
        </div>
      )}
      {m.odds && (
        <div className="gp-odds" data-testid="matchup-odds">
          {m.odds.line && <span><em>Line</em>{m.odds.line}</span>}
          {m.odds.total != null && <span><em>Total</em>{m.odds.total}</span>}
          {m.odds.mlAway != null && m.odds.mlHome != null && <span><em>Moneyline</em>{away.short} {fmtMl(m.odds.mlAway)} · {home.short} {fmtMl(m.odds.mlHome)}</span>}
          {m.odds.provider && <small>{m.odds.provider}</small>}
        </div>
      )}
      {m.form && (
        <div className="gp-form" data-testid="matchup-form">
          {([['away', away], ['home', home]] as const).map(([k, s]) => (
            <div key={k}><span><Badge s={s} size={20} />{s.short}</span><span className="gp-dots" aria-label={`Last five: ${m.form![k].join(' ')}`}>{m.form![k].map((r, i) => <i key={i} className={`r-${r}`}>{r}</i>)}</span></div>
          ))}
        </div>
      )}
      {m.series && !hide && (
        <div className="gp-series"><b>{m.series.summary}</b>{m.series.games.map((g, i) => <span key={i}>{g.date} · {g.text}</span>)}</div>
      )}
    </section>
  );
}

function WinProb({ d }: { d: GameDetail }) {
  const pts = d.winProb!;
  const [away, home] = d.game.sides!;
  const W = 600, H = 150;
  const x = (i: number) => (i / (pts.length - 1)) * W;
  const y = (p: number) => H - p * H;
  const line = pts.map((p, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)},${y(p).toFixed(1)}`).join(' ');
  const last = pts[pts.length - 1]!;
  return (
    <section className="gp-panel" data-testid="winprob">
      <h3>Win probability</h3>
      <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label={`Home win probability, ending at ${Math.round(last * 100)} percent`} className="gp-wp">
        <defs>
          <linearGradient id="wp-home" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0" stopColor={col(home, '4aa3ff')} stopOpacity=".55" />
            <stop offset="1" stopColor={col(home, '4aa3ff')} stopOpacity="0" />
          </linearGradient>
          <linearGradient id="wp-away" x1="0" y1="1" x2="0" y2="0">
            <stop offset="0" stopColor={col(away, 'ff6b6b')} stopOpacity=".55" />
            <stop offset="1" stopColor={col(away, 'ff6b6b')} stopOpacity="0" />
          </linearGradient>
          <clipPath id="wp-top"><rect x="0" y="0" width={W} height={H / 2} /></clipPath>
          <clipPath id="wp-bot"><rect x="0" y={H / 2} width={W} height={H / 2} /></clipPath>
        </defs>
        <path d={`${line} L${W},${H / 2} L0,${H / 2} Z`} fill="url(#wp-home)" clipPath="url(#wp-top)" />
        <path d={`${line} L${W},${H / 2} L0,${H / 2} Z`} fill="url(#wp-away)" clipPath="url(#wp-bot)" />
        <line x1="0" x2={W} y1={H / 2} y2={H / 2} stroke="rgba(255,255,255,.25)" strokeDasharray="4 4" />
        <path d={line} fill="none" stroke="#fff" strokeWidth="2" strokeLinejoin="round" />
        <circle cx={x(pts.length - 1)} cy={y(last)} r="4.5" fill="#fff" />
      </svg>
      <div className="gp-wp-key"><span><i style={{ background: col(home, '4aa3ff') }} />{home.short}</span><span>{Math.round(last * 100)}% {home.short}</span><span><i style={{ background: col(away, 'ff6b6b') }} />{away.short}</span></div>
    </section>
  );
}

function Linescore({ d }: { d: GameDetail }) {
  const p = d.periods!;
  return (
    <section className="gp-panel" data-testid="linescore">
      <h3>Line score</h3>
      <div className="gp-ls" style={{ ['--n' as string]: p.labels.length }}>
        <span />
        {p.labels.map((l) => <b key={l}>{l}</b>)}
        {p.rows.map((r) => (
          <div key={r.side.name} className="gp-ls-row">
            <span className="gp-ls-team"><Badge s={r.side} size={22} />{r.side.short}</span>
            {r.scores.map((s, i) => <span key={i}>{s}</span>)}
            <strong>{r.total}</strong>
          </div>
        ))}
      </div>
    </section>
  );
}

function StatBars({ d }: { d: GameDetail }) {
  const [away, home] = d.game.sides!;
  return (
    <section className="gp-panel" data-testid="teamstats">
      <h3>{d.statsLabel ?? 'Team stats'}</h3>
      <div className="gp-sb-head"><span><Badge s={away} size={20} />{away.short}</span><span>{home.short}<Badge s={home} size={20} /></span></div>
      {d.stats!.map((s) => {
        const tot = s.awayN + s.homeN || 1;
        return (
          <div key={s.label} className="gp-sb">
            <div className="gp-sb-vals"><b>{s.away}</b><span>{s.label}</span><b>{s.home}</b></div>
            <div className="gp-sb-bar">
              <i style={{ width: `${(s.awayN / tot) * 100}%`, background: col(away, 'ff6b6b') }} />
              <i style={{ width: `${(s.homeN / tot) * 100}%`, background: col(home, '4aa3ff') }} />
            </div>
          </div>
        );
      })}
    </section>
  );
}

function Face({ p }: { p: Performer }) {
  const [bad, setBad] = useState(false);
  return p.headshot && !bad ? <img className="gp-face" src={p.headshot} alt="" width={48} height={48} loading="lazy" onError={() => setBad(true)} /> : <span className="gp-face ph">{p.name.split(' ').map((w) => w[0]).slice(0, 2).join('')}</span>;
}

function Leaders({ d }: { d: GameDetail }) {
  const nav = useNavigate();
  const cell = (p?: Performer) => p ? (
    <Focusable as="div" className="gp-perf link" onEnter={() => p.athleteId && nav(playerPath(d.league, p.athleteId))} testId={`perf-${p.athleteId ?? p.name}`} label={`${p.name} player page`}>
      <Face p={p} />
      <div><b>{p.short ?? p.name}</b>{p.pos && <small>{p.pos}</small>}<span>{p.line}</span></div>
    </Focusable>
  ) : <div className="gp-perf empty">–</div>;
  return (
    <section className="gp-panel" data-testid="leaders">
      <h3>{d.game.state === 'pre' ? 'Players to watch' : 'Top performers'}</h3>
      {d.leaders!.map((l) => (
        <div key={l.label} className="gp-lead">
          {cell(l.away)}
          <em>{l.label}</em>
          {cell(l.home)}
        </div>
      ))}
    </section>
  );
}

const ICON: Record<string, string> = { goal: '⚽', yellow: '🟨', red: '🟥', sub: '⇄', TD: '🏈', FG: '🥅', score: '●' };
function Timeline({ d }: { d: GameDetail }) {
  const items: TimelineItem[] = d.timeline!;
  const [away, home] = d.game.sides!;
  let last = '';
  return (
    <section className="gp-panel" data-testid="timeline">
      <h3>{d.game.state === 'pre' ? 'Timeline' : 'Scoring & key moments'}</h3>
      <ol className="gp-tl">
        {items.map((t) => {
          const head = t.period && t.period !== last ? ((last = t.period), `Period ${t.period}`) : null;
          const side = t.side === 'away' ? away : t.side === 'home' ? home : undefined;
          return (
            <li key={t.id} className={`gp-ev ${t.side ?? ''}${t.scoring ? ' score' : ''}`}>
              {head && <div className="gp-period">{head}</div>}
              <span className="gp-clock">{t.clock}</span>
              <span className="gp-mark" style={{ background: side ? col(side, '888') : undefined }}>{ICON[t.kind ?? ''] ?? ''}</span>
              <span className="gp-text">{t.text}{side ? ` · ${side.short}` : ''}</span>
              {t.score && <b className="gp-sc">{t.score}</b>}
            </li>
          );
        })}
      </ol>
    </section>
  );
}

function Box({ d }: { d: GameDetail }) {
  const nav = useNavigate();
  const [t, setT] = useState(0);
  const team = d.boxscore![Math.min(t, d.boxscore!.length - 1)]!;
  return (
    <section className="gp-panel" data-testid="boxscore">
      <h3>Box score</h3>
      <FocusSection focusKey="GP-box-tabs" className="gp-seg" row>
        {d.boxscore!.map((b, i) => (
          <Focusable key={b.team.name} className={`seg${i === t ? ' on' : ''}`} onEnter={() => setT(i)} testId={`box-${i}`} selected={i === t}>
            <Badge s={b.team} size={20} /> {b.team.short}
          </Focusable>
        ))}
      </FocusSection>
      {team.groups.map((g: BoxGroup) => (
        <div key={g.label} className="gp-box">
          <div className="gp-box-row head" style={{ ['--c' as string]: g.columns.length }}><span>{g.label}</span>{g.columns.map((c) => <b key={c}>{c}</b>)}</div>
          {g.rows.map((r) => (
            <Focusable key={r.name} as="div" className={`gp-box-row${r.athleteId ? ' link' : ''}`} style={{ ['--c' as string]: g.columns.length }} onEnter={() => r.athleteId && nav(playerPath(d.league, r.athleteId))} testId={`box-player-${r.athleteId ?? r.name}`} label={`${r.name} player page`}>
              <span>{r.name}{r.pos && <small>{r.pos}</small>}</span>
              {r.values.map((v, i) => <em key={i}>{v}</em>)}
            </Focusable>
          ))}
          {g.totals && <div className="gp-box-row tot" style={{ ['--c' as string]: g.columns.length }}><span>Totals</span>{g.totals.map((v, i) => <em key={i}>{v}</em>)}</div>}
        </div>
      ))}
    </section>
  );
}

/**
 * Record a game that has not been played yet: finds the airing in the guide (a programme starting within 45 min of the game whose
 * title names a team), schedules it, and turns into "Cancel recording" once scheduled. When the guide does not carry it (yet), say so.
 */
function RecordGame({ g, away, home }: { g: GameDetail['game']; away: SportSide; home: SportSide }) {
  const { source, toast } = useApp();
  const [busy, setBusy] = useState(false);
  const [timer, setTimer] = useState<{ id: string; title: string } | null>(null);
  const [checked, setChecked] = useState(false);
  const find = async () => {
    const [guide, rec] = await Promise.all([source.getLiveGuide({ hours: 36, sports: true }), source.getRecordings().catch(() => null)]);
    const p = matchProgram(guide, words, g.start);
    return p ? { p, sched: rec?.scheduled.find((x) => x.programId === p.id) } : null;
  };
  const words = [away.name, home.name, nick(away.name), nick(home.name)];
  const [wait, setWait] = useState(() => hasIntent(g.id));
  useEffect(() => {
    let live = true;
    void find().then((m) => { if (live) { if (m?.sched) setTimer({ id: m.sched.id, title: m.p.title }); setChecked(true); } }).catch(() => live && setChecked(true));
    return () => { live = false; };
  }, [g.id]); // eslint-disable-line react-hooks/exhaustive-deps
  const act = async () => {
    setBusy(true);
    try {
      if (wait && !timer) {
        removeIntent(g.id);
        setWait(false);
        toast('Won’t record this game', 'ok');
        return;
      }
      if (timer) {
        await source.cancelRecording(timer.id);
        setTimer(null);
        toast(`Cancelled the recording of ${timer.title}`, 'ok');
        return;
      }
      const m = await find();
      if (!m) {
        addIntent({ gameId: g.id, words, start: g.start, label: `${away.short} @ ${home.short}` });
        setWait(true);
        toast('Not in the guide yet — it will be recorded as soon as a channel lists it.', 'ok');
        return;
      }
      const t = await source.record(m.p.id);
      setTimer({ id: t.id, title: m.p.title });
      toast(`Recording ${m.p.title}`, 'ok');
    } catch (e) {
      toast(e instanceof Error ? e.message : 'Couldn’t change the recording', 'err');
    } finally {
      setBusy(false);
    }
  };
  if (g.state !== 'pre') return null;
  return (
    <Focusable className={`chip sm gp-rec${timer || wait ? ' on' : ''}`} onEnter={() => !busy && void act()} testId="game-record" label={timer ? 'Cancel the recording of this game' : wait ? 'Stop waiting to record this game' : 'Record this game'} selected={!!timer || wait}>
      <i className="rec-dot" aria-hidden="true" /> {busy ? '…' : timer ? 'Scheduled · cancel' : wait ? 'Will record · cancel' : checked ? 'Record this game' : 'Record'}
    </Focusable>
  );
}

export function GamePage() {
  const { league: lid = '', id = '' } = useParams();
  const { source, settings, setSettings, profile } = useApp();
  const nav = useNavigate();
  const league = leagueById(lid);
  const { data, error, reload } = useData(() => source.getGameDetail(lid, id), [lid, id, profile?.id], `game:${lid}:${id}`);
  const favs = useMemo(() => new Set(settings.favoriteTeams ?? []), [settings.favoriteTeams]);
  const hide = settings.spoilerFree && data?.game.state !== 'pre';
  const [tabSel, setTab] = useState<'overview' | 'stats' | 'plays' | 'box' | 'shots'>('overview');
  useInitialFocus(data ? 'GP-back' : null, [!!data]);
  if (!league) return <ErrorNote error={new Error('Unknown league')} retry={() => nav('/sports')} />;
  if (error && !data) return <ErrorNote error={error} retry={reload} />;
  if (!data) return <Spinner />;
  const g = data.game;
  const [away, home] = g.sides ?? [];
  if (!away || !home) return <ErrorNote error={new Error('No details for this game')} retry={() => nav('/sports')} />;
  // the page is tabs, not one long scroll: only the panels this game has data for get a tab
  type GTab = 'overview' | 'stats' | 'plays' | 'box' | 'shots';
  const tabs: [GTab, string][] = [['overview', 'Overview']];
  if (data.stats) tabs.push(['stats', 'Team stats']);
  if (data.timeline && !hide) tabs.push(['plays', g.state === 'pre' ? 'Key events' : 'Plays']);
  if (data.shots && !hide && g.state !== 'pre') tabs.push(['shots', 'Shot map']);
  if (data.boxscore && !hide) tabs.push(['box', 'Box score']);
  const tab = tabs.some(([id]) => id === tabSel) ? tabSel : 'overview';
  const toggle = (s: SportSide) => {
    const k = teamKey(lid, s.teamId);
    if (!k) return;
    const next = new Set(favs);
    if (next.has(k)) next.delete(k); else next.add(k);
    setSettings({ ...settings, favoriteTeams: [...next] });
  };
  const side = (s: SportSide, align: string) => {
    const on = favs.has(teamKey(lid, s.teamId) ?? '-');
    return (
      <div className={`gp-side ${align}${s.winner ? ' win' : ''}`}>
        <Focusable as="div" className="gp-teamlink" onEnter={() => s.teamId && nav(`/sports/team/${encodeURIComponent(lid)}/${encodeURIComponent(s.teamId)}`)} testId={`team-link-${s.teamId}`} label={`${s.name} team page`}>
          <Badge s={s} size={84} />
          <b>{s.name}</b>
        </Focusable>
        {s.record && <small>{s.record}</small>}
        {g.state !== 'pre' && <strong className="gp-score">{hide ? '·' : s.score}</strong>}
        <Focusable className="chip sm" onEnter={() => toggle(s)} testId={`follow-${s.teamId}`} selected={on}>
          <Icon name={on ? 'check' : 'plus'} size={14} /> {on ? 'Following' : 'Follow'}
        </Focusable>
      </div>
    );
  };
  return (
    <div className="page game-page" data-testid="game-page">
      <header className="gp-hero" style={{ ['--a' as string]: col(away, '3a4a6b'), ['--h' as string]: col(home, '6b3a4a') }}>
        <Focusable className="chip sm gp-back" focusKey="GP-back" onEnter={() => nav(`/sports/league/${encodeURIComponent(league.id)}`)} testId="game-back"><Icon name="back" size={16} /> {league.short}</Focusable>
        <RecordGame g={g} away={away} home={home} />
        <div className="gp-board">
          {side(away, 'l')}
          <div className="gp-mid">
            <span className={`gp-state${g.state === 'in' ? ' live' : ''}`}>{g.state === 'in' && <i className="sg-dot" />}{g.state === 'pre' ? new Date(g.start).toLocaleString('en-US', { weekday: 'short', hour: 'numeric', minute: '2-digit' }) : hide && g.state === 'in' ? 'Live' : g.detail}</span>
            <small>{[g.venue, g.broadcast].filter(Boolean).join(' · ')}</small>
          </div>
          {side(home, 'r')}
        </div>
      </header>
      <div className="gp-body">
        <LiveRail scope={{ label: `${away.short} @ ${home.short}`, words: [away.name, home.name, nick(away.name), nick(home.name)], broadcasts: g.state === 'in' ? [g.broadcast] : [] }} title="Watch this game" hideWhenEmpty idPrefix="GPT" />
        {tabs.length > 1 && (
          <FocusSection focusKey="GP-tabs" className="gp-tabs" row testId="gp-tabs">
            {tabs.map(([id, label]) => (
              <Focusable key={id} focusKey={`GP-tab-${id}`} className={`chip${tab === id ? ' on' : ''}`} selected={tab === id} onEnter={() => setTab(id)} testId={`gp-tab-${id}`}>{label}</Focusable>
            ))}
          </FocusSection>
        )}
        {tab === 'overview' && <>
          {data.recap && !hide && <p className="gp-recap"><b>{data.recap.headline}</b>{data.recap.summary ? ` ${data.recap.summary}` : ''}</p>}
          {data.matchup && data.game.sides && <MatchupPanel d={data} hide={hide} />}
          {data.winProb && !hide && <WinProb d={data} />}
          {data.periods && !hide && <Linescore d={data} />}
          {data.leaders && !(hide && g.state !== 'pre') && <Leaders d={data} />}
        </>}
        {tab === 'stats' && data.stats && <StatBars d={data} />}
        {tab === 'plays' && data.timeline && !hide && <Timeline d={data} />}
        {tab === 'shots' && data.shots && !hide && <ShotMap data={data.shots} away={away} home={home} />}
        {tab === 'box' && data.boxscore && !hide && <Box d={data} />}
        {hide && g.state !== 'pre' && (
          <p className="gp-recap" data-testid="spoiler-note">
            Scores, plays and the box score are hidden (spoiler-free).{' '}
            <Focusable className="chip sm" onEnter={() => setSettings({ ...settings, spoilerFree: false })} testId="game-reveal"><Icon name="eye" size={14} /> Show</Focusable>
          </p>
        )}
        {tab === 'overview' && <section className="gp-panel gp-info">
          <h3>Game info</h3>
          <dl>
            {data.info.venue && <><dt>Venue</dt><dd>{data.info.venue}</dd></>}
            {data.info.attendance && <><dt>Attendance</dt><dd>{data.info.attendance}</dd></>}
            {data.info.broadcast && <><dt>Watch on</dt><dd>{data.info.broadcast}</dd></>}
            {data.info.weather && <><dt>Weather</dt><dd>{data.info.weather}</dd></>}
            {!!data.info.officials?.length && <><dt>Officials</dt><dd>{data.info.officials.join(', ')}</dd></>}
          </dl>
        </section>}
      </div>
    </div>
  );
}

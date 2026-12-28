// A player, built to pop (sports redesign): a team-gradient hero with the transparent ESPN cutout standing in front of a big
// jersey-number watermark (headshot-in-circle / initials when the feed has no cutout), a strip of count-up season numbers, then
// tabs: Overview (form chart, next game, latest, honours, headlines) / Game log / Splits (season rows, home-away and win-loss
// mirrored bars) / vs League (radar + mirrored bars from ESPN's qualified-player table) / Bio. A tab with no data is not shown.
// Data: source.getPlayerPage (ESPN through the BFF).
import { registerAhead } from '../data/pages';
import { usePageTitle } from '../app/pageTitle';
import '../styles/sports-studio-events.css';
import { RowLink } from '../components/RowLink';
import '../styles/look-glass-sports.css';
import { NewsPic } from '../components/NewsPic';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { useApp, useData } from '../app/context';
import { isPortraitUrl, usePortrait } from '../components/portrait';
import { Icon } from '../components/Icon';
import { LiveRail } from '../components/SportsTimeline';
import { ErrorNote, Spinner } from '../components/ui';
import { Face, heroVars, isCutout } from '../components/athlete';
import { CountUp, MirrorBar, Radar, ordinal, splitAverages, tone, type RadarRow } from '../components/athleteCharts';
import { Focusable, FocusSection, useInitialFocus } from '../nav/spatial';
import { safeNews, tellsResult } from '../../../shared/sports-spoilers';
import { leagueById, type PlayerPage as PP } from '../../../shared/sports';
import { initialsOf } from '../../../shared/sports-ui';
import { Badge } from './sportsHub';
import { Later, PlayerCareer, PlayerLog, PlayerSplitsReal } from '../components/b4Lazy';
import '../styles/sports.css';
import '../styles/sports2.css';
import '../styles/athlete.css';
import { usePageStateOf } from '../nav/restore';
import '../styles/sports-fit.css';
import '../styles/sports-b5.css';
import LiveDock from '../components/LiveDock';
import { fadeSwap } from '../nav/pageFade';
import { fmtDate } from '../../../shared/date-format';

export const playerPath = (league: string, id: string) => `/sports/player/${encodeURIComponent(league)}/${encodeURIComponent(id)}`;
export { CountUp };

type Tab = 'overview' | 'log' | 'career' | 'splits' | 'league' | 'bio';
const shortDay = (iso: string) => (iso ? fmtDate(iso, { month: 'short', day: 'numeric' }) : '');
const jerseyNo = (j?: string) => (j ?? '').replace(/[^0-9A-Za-z]/g, '').slice(0, 3);

/** "in 2d 4h" / "in 3h 20m" / "now" */
export function untilLabel(startMs: number, now = Date.now()): string {
  const d = startMs - now;
  if (!Number.isFinite(d)) return '';
  if (d <= 0) return 'Now';
  const m = Math.floor(d / 60000), h = Math.floor(m / 60), days = Math.floor(h / 24);
  return days >= 1 ? `in ${days}d ${h % 24}h` : h >= 1 ? `in ${h}h ${m % 60}m` : `in ${Math.max(1, m)}m`;
}

function FormChart({ p, onOpen }: { p: PP; onOpen: (id: string) => void }) {
  const gl = p.gamelog!;
  const games = useMemo(() => gl.games.slice(0, 10).reverse(), [gl.games]); // oldest → newest, left → right
  const max = Math.max(1, ...games.map((g) => g.n));
  const avg = games.reduce((a, g) => a + g.n, 0) / games.length;
  const [sel, setSel] = useState(games.length - 1);
  const g = games[sel]!;
  const label = gl.columns[gl.chart] ?? '';
  const wins = games.filter((x) => x.result === 'W').length;
  return (
    <section className="gp-panel pp-form" data-testid="pp-form">
      <h3>Recent form · {label}<span className="pp-h3r">{games.length} games · avg {avg.toFixed(1)}{games.some((x) => x.result) ? ` · ${wins}-${games.filter((x) => x.result === 'L').length}` : ''}</span></h3>
      <FocusSection focusKey="PP-form" className="pp-bars" row>
        <i className="pp-avg" style={{ bottom: `${(avg / max) * 100}%` }} />
        {games.map((x, i) => (
          <Focusable key={x.id} as="div" className={`pp-bar r-${x.result ?? 'x'}${i === sel ? ' on' : ''}`} style={{ ['--h' as string]: `${Math.max(6, (x.n / max) * 100)}%`, ['--i' as string]: i }} onEnter={() => (i === sel ? onOpen(x.id) : setSel(i))} onFocused={() => setSel(i)} testId={`pp-bar-${i}`} label={`${shortDay(x.date)} ${x.home ? 'vs' : '@'} ${x.opp}: ${x.n} ${label}`}>
            <b>{x.n}</b>
            <span />
            <small>{x.opp}</small>
          </Focusable>
        ))}
      </FocusSection>
      <p className="pp-sel" data-testid="pp-sel">
        <b>{shortDay(g.date)} {g.home ? 'vs' : '@'} {g.opp}</b>
        {g.result && <span className={`pp-res r-${g.result}`}>{g.result} {g.score}</span>}
        <span className="muted">{gl.columns.map((c, i) => `${c} ${g.values[i] ?? '–'}`).join(' · ')}</span>
      </p>
    </section>
  );
}

function NextGame({ p, onOpen }: { p: PP; onOpen: (id: string) => void }) {
  const n = p.next!;
  const start = Date.parse(n.start);
  const when = Number.isFinite(start) ? new Date(start) : undefined;
  const t = p.team;
  return (
    <section className="gp-panel pp-next" data-testid="pp-next">
      <h3>Next game</h3>
      <Focusable as="div" className="pp-nextcard" onEnter={() => onOpen(n.id)} testId="pp-next-open" label="Open the next game">
        {when && (
          <span className="pp-nx-date" aria-hidden="true">
            <small>{fmtDate(when, { weekday: 'short' })}</small>
            <b>{when.getDate()}</b>
            <small>{fmtDate(when, { month: 'short' })}</small>
          </span>
        )}
        <span className="pp-nx-body">
          <span className="pp-nx-vs">{t?.short || t?.name || ''} {n.home ? 'vs' : '@'}</span>
          <span className="pp-nx-opp">{n.opp}</span>
          {when && <span className="pp-nx-when">{fmtDate(when, { hour: 'numeric', minute: '2-digit' })}</span>}
          <span className="pp-nx-chips">{when && <em>{untilLabel(start)}</em>}<em>{n.home ? 'Home' : 'Away'}</em>{n.broadcast && <em>{n.broadcast}</em>}</span>
        </span>
        <Icon name="chevronRight" size={20} />
      </Focusable>
    </section>
  );
}

/** a 4:5 portrait of the player cropped to the upper body, for the Bio tab; a team-colour silhouette with initials when there is no picture */
function BioCrop({ p }: { p: PP }) {
  const [bad, setBad] = useState(false);
  const portrait = usePortrait(p.headshot, 340, 'bio');
  const src = portrait && !bad ? portrait : undefined;
  const cut = false; // the bio kind is already cropped to 4:5 by the BFF; an unproxied transparent cutout is still drawn oversize
  const rawCut = !isPortraitUrl(src) && isCutout(src);
  return (
    <div className={`pp-biocrop${cut || rawCut ? ' cut' : ''}`} data-testid="pp-biocrop" style={heroVars(p.team?.color, p.team?.alt)}>
      {src
        ? <img src={src} alt={p.name} loading="lazy" decoding="async" onError={() => setBad(true)} />
        : <span className="pp-biocrop-ph" role="img" aria-label={p.name}><b>{initialsOf(p.name)}</b></span>}
      <span className="pp-biocrop-cap">{[p.jersey ? (p.jersey.startsWith('#') ? p.jersey : `#${p.jersey}`) : undefined, p.pos].filter(Boolean).join(' · ')}</span>
    </div>
  );
}

/** the radar and the mirrored bars share a selected stat: D-pad over a row and its axis lights up */
function LeagueTab({ p }: { p: PP }) {
  const v = p.vsLeague!;
  const [sel, setSel] = useState(0);
  const rows: RadarRow[] = v.rows.map((r) => ({ label: r.label, pct: r.pct, value: r.value }));
  const radarRows = rows.slice(0, 8);
  const r = v.rows[sel]!;
  const max = (a: number, b: number) => Math.max(a, b, 0.0001);
  return (
    <>
      <section className="gp-panel pp-league" data-testid="pp-league">
        <h3>{v.title}<span className="pp-h3r">{v.pool} qualified players</span></h3>
        <div className="pp-lg-grid">
          <div className="pp-radar-box">
            <Radar rows={radarRows} sel={sel < radarRows.length ? sel : undefined} />
            <p className="pp-radar-note">Outer ring = best in the league, dashed ring = league median</p>
          </div>
          <FocusSection focusKey="PP-vs" className="mr-grid">
            <div className="mr-head"><span>League avg</span><span>{p.name.split(' ').slice(-1)[0]}</span></div>
            {v.rows.map((x, i) => {
              const a = Number(x.avg.replace(/^\./, '0.')), b = Number(x.value.replace(/^\./, '0.'));
              const m = max(a, b);
              const better = x.lower ? b < a : b > a;
              return (
                <Focusable key={x.label} as="div" className={`mr-row${i === sel ? ' on' : ''}`} focusKey={`PP-vs-${i}`} onEnter={() => setSel(i)} onFocused={() => setSel(i)} testId={`pp-vs-${i}`} label={`${x.label}: ${x.value}, league average ${x.avg}, ${ordinal(x.rank)} of ${v.pool}`}>
                  <MirrorBar label={x.label} left={x.avg} right={x.value} lf={a / m} rf={b / m} lead={better ? 'r' : 'l'} />
                  <em className={`mr-pct t-${tone(x.pct)}`}>{ordinal(x.rank)}</em>
                </Focusable>
              );
            })}
          </FocusSection>
        </div>
        <p className="pp-sel" data-testid="pp-vs-sel"><b>{r.label}</b> {r.value} against a league average of {r.avg}: {ordinal(r.rank)} of {v.pool}, better than {r.pct}% of qualified players{r.lower ? ' (lower is better)' : ''}.</p>
      </section>
    </>
  );
}

function SplitsTab({ p }: { p: PP }) {
  const gl = p.gamelog;
  const hv = gl ? splitAverages(gl.columns, gl.games, (g) => (g.home ? 'a' : 'b'), 6, gl.chart) : [];
  const wl = gl ? splitAverages(gl.columns, gl.games, (g) => (g.result === 'W' ? 'a' : g.result === 'L' ? 'b' : undefined), 6, gl.chart) : [];
  const nHome = gl?.games.filter((g) => g.home).length ?? 0;
  const nWin = gl?.games.filter((g) => g.result === 'W').length ?? 0;
  const bars = (title: string, aName: string, bName: string, rows: ReturnType<typeof splitAverages>, na: number, nb: number, testId: string) =>
    rows.length ? (
      <section className="gp-panel pp-half" data-testid={testId}>
        <h3>{title}<span className="pp-h3r">last {gl!.games.length} games · {aName} {na} · {bName} {nb}</span></h3>
        <div className="mr-grid">
          <div className="mr-head"><span>{aName}</span><span>{bName}</span></div>
          {rows.map((r) => {
            const m = Math.max(r.a, r.b, 0.0001);
            return <div key={r.label} className="mr-row static"><MirrorBar label={r.label} left={r.a.toFixed(r.dp)} right={r.b.toFixed(r.dp)} lf={r.a / m} rf={r.b / m} lead={r.a === r.b ? undefined : r.a > r.b ? 'l' : 'r'} /></div>;
          })}
        </div>
      </section>
    ) : null;
  return (
    <>
      {p.table && (
        <section className="gp-panel pp-span" data-testid="pp-table">
          <h3>Season & career</h3>
          <div className="pp-table" style={{ ['--c' as string]: p.table.columns.length }}>
            <div className="pp-tr head"><span />{p.table.columns.map((c) => <b key={c}>{c}</b>)}</div>
            {p.table.rows.map((r) => <div key={r.label} className="pp-tr"><span>{r.label}</span>{r.values.map((v, i) => <em key={i}>{v}</em>)}</div>)}
          </div>
        </section>
      )}
      {bars('Home vs away', 'Home', 'Away', hv, nHome, (gl?.games.length ?? 0) - nHome, 'pp-split-home')}
      {bars('Wins vs losses', 'In wins', 'In losses', wl, nWin, (gl?.games.filter((g) => g.result === 'L').length) ?? 0, 'pp-split-wl')}
    </>
  );
}

registerAhead('/sports/player/', (source, rest) => {
  const [lid = '', id = ''] = rest.split('/').map(decodeURIComponent);
  void source.getPlayerPage(lid, id);
});

export function PlayerPage() {
  const { league: lid = '', id = '' } = useParams();
  const { source, profile, settings } = useApp();
  const nav = useNavigate();
  const league = leagueById(lid);
  const { data: raw, error, reload } = useData(() => source.getPlayerPage(lid, id), [lid, id, profile?.id], `player:${lid}:${id}`);
  usePageTitle(raw?.name);
  // R19 hide-scores (sports audit, Dec 2026): the form chart, game log and win/loss split showed each game's result and score with scores hidden.
  // With hide-scores on, results and scores leave the data before anything draws (the player's own numbers stay, as on the team page's roster).
  const hide = settings.spoilerFree !== false;
  const data = useMemo(() => (raw && hide && raw.gamelog ? { ...raw, gamelog: { ...raw.gamelog, games: raw.gamelog.games.map((g) => ({ ...g, result: undefined, score: undefined })) } } : raw), [raw, hide]);
  const richL = league?.sport === 'football' || league?.sport === 'basketball';
  const careerQ = useData(() => (richL ? source.sx('player/career', { league: lid, id }) : Promise.resolve(undefined)), [lid, id, richL], `career:${lid}:${id}`);
  const splitsQ = useData(() => (richL ? source.sx('player/splits', { league: lid, id }) : Promise.resolve(undefined)), [lid, id, richL], `splits:${lid}:${id}`);
  const hasCareer = !!careerQ.data?.tables.some((t) => t.rows.length);
  const hasRealSplits = !!splitsQ.data?.groups.some((g) => g.rows.length);
  const top = useRef<HTMLDivElement>(null);
  const [tab, setTab] = usePageStateOf<Tab>('tab', 'overview', true);
  useInitialFocus(data ? 'PP-back' : null, [!!data]);
  useEffect(() => { top.current?.scrollIntoView?.({ block: 'start' }); setTab('overview'); }, [id]);
  if (!league) return <ErrorNote error={new Error('Unknown league')} retry={() => nav('/sports')} />;
  if (error && !data) return <ErrorNote error={error} retry={reload} />;
  if (!data) return <Spinner />;
  const t = data.team;
  const openGame = (gid: string) => nav(`/sports/game/${encodeURIComponent(lid)}/${gid}`);
  const cut = isCutout(data.headshot);
  const no = jerseyNo(data.jersey);
  const parts = data.name.trim().split(/\s+/);
  const last = parts.length > 1 ? parts.slice(1).join(' ') : parts[0]!;
  const first = parts.length > 1 ? parts[0] : '';
  const hasSplits = !!data.table || (!!data.gamelog && data.gamelog.games.length >= 4);
  const tabs: [Tab, string][] = [['overview', 'Overview']];
  if (data.gamelog) tabs.push(['log', 'Game log']);
  if (hasCareer) tabs.push(['career', 'Career']);
  if (hasSplits || hasRealSplits) tabs.push(['splits', 'Splits']);
  if (data.vsLeague) tabs.push(['league', 'vs League']);
  if (data.bio.length) tabs.push(['bio', 'Bio']);
  const cur: Tab = tabs.some(([k]) => k === tab) ? tab : 'overview';
  const logPanel = data.gamelog ? (
          <section className="gp-panel pp-span" data-testid="pp-gamelog">
            <h3>Game log<span className="pp-h3r">last {data.gamelog.games.length} games</span></h3>
            <FocusSection focusKey="PP-log" className="pp-table pp-log" style={{ ['--c' as string]: data.gamelog.columns.length }}>
              <div className="pp-tr head"><span>Game</span>{data.gamelog.columns.map((c, k) => <b key={c + k} className={k === data.gamelog!.chart ? 'hot' : undefined}>{c}</b>)}</div>
              {data.gamelog.games.map((g, i) => (
                <div key={g.id} className="pp-tr pp-lg">
                  <span><i className={`pp-dot r-${g.result ?? 'x'}`} /><RowLink focusKey={`PP-log-${i}`} onOpen={() => openGame(g.id)} testId={`pp-game-${g.id}`} label={`${shortDay(g.date)} ${g.home ? 'vs' : '@'} ${g.opp}`}>{shortDay(g.date)} {g.home ? 'vs' : '@'} {g.opp}</RowLink>{g.score ? <small>{g.result} {g.score}</small> : null}</span>
                  {g.values.map((v, k) => <em key={k} className={k === data.gamelog!.chart ? 'hot' : undefined}>{v}</em>)}
                </div>
              ))}
            </FocusSection>
          </section>
  ) : null;
  const radar: RadarRow[] = data.vsLeague ? data.vsLeague.rows.slice(0, 8).map((r) => ({ label: r.label, pct: r.pct })) : [];
  const facts = data.bio.slice(0, 4);
  return (
    <div className="page athlete-page sx2" data-testid="player-page" ref={top} style={heroVars(t?.color, t?.alt)}>
      <LiveDock />
      <header className={`pp-hero${cut ? ' cut' : ''}`} style={heroVars(t?.color, t?.alt)}>
        <div className="pp-wash" aria-hidden="true" />
        <Focusable className="chip sm gp-back" focusKey="PP-back" onEnter={() => nav(-1)} testId="player-back"><Icon name="back" size={16} /> Back</Focusable>
        <div className="pp-main">
          <div className="pp-who">
            <p className="pp-kicker">{[league.short, data.pos, data.active === false ? 'Inactive' : undefined].filter(Boolean).join(' · ')}</p>
            <h1 data-testid="player-name" style={{ ['--nm' as string]: Math.max(...`${last}`.split(/[\s-]/).map((w) => w.length), 6) }}>{first && <span className="pp-first">{first} </span>}<span className="pp-last">{last}</span></h1>
            <div className="pp-chips">
              {t && (
                <Focusable as="div" className="pp-team" onEnter={() => t.id && nav(`/sports/team/${encodeURIComponent(lid)}/${encodeURIComponent(t.id)}`)} testId="player-team" label={`${t.name} team page`}>
                  <Badge s={{ name: t.name, short: t.short ?? '', logo: t.logo, color: t.color }} size={34} />
                  <span>{t.name}</span>
                  <Icon name="chevronRight" size={16} />
                </Focusable>
              )}
              {data.jersey && <span className="pp-chip num">{data.jersey.startsWith('#') ? data.jersey : `#${data.jersey}`}</span>}
              {data.pos && <span className="pp-chip">{data.pos}</span>}
            </div>
            {!!facts.length && (
              <dl className="pp-facts" data-testid="player-bio">
                {facts.map((b) => <div key={b.label}><dt>{b.label}</dt><dd>{b.value}</dd></div>)}
              </dl>
            )}
          </div>
          <div className="pp-stage" data-testid="pp-stage">
            {/* the big shirt number sits behind a photo; with no photo the initials badge takes its place and the two collided (audit, Dec 2026) */}
            {no && data.headshot && <b className="pp-bignum" aria-hidden="true" data-testid="pp-bignum">{no}</b>}
            <Face src={data.headshot} name={data.name} height={cut ? 440 : 360} />
            {t && (
              <span className="pp-stage-foot">
                <Badge s={{ name: t.name, short: t.short ?? '', logo: t.logo, color: t.color }} size={44} />
                <span><small>{t.name}</small><b>{[data.pos, ...facts.slice(0, 2).map((f) => f.value)].filter(Boolean).join(' · ')}</b></span>
              </span>
            )}
          </div>
          {radar.length >= 3 && (
            <div className="pp-hero-radar" aria-hidden="true">
              <Radar rows={radar} size={260} mini />
            </div>
          )}
        </div>
      </header>
      {!!data.headline.length && (
        <section className="pp-strip" data-testid="pp-headline" style={heroVars(t?.color, t?.alt)}>
          <h2 className="pp-strip-h">{data.headlineTitle ?? 'This season'}</h2>
          <div className="pp-tiles">
            {data.headline.slice(0, 6).map((h, i) => (
              <div key={h.label} className="pp-tile" style={{ ['--i' as string]: i }}>
                <strong><CountUp value={h.value} /></strong>
                <span>{h.label}</span>
                {h.rank && <em>{h.rank}</em>}
              </div>
            ))}
          </div>
        </section>
      )}
      {tabs.length > 1 && (
        <FocusSection focusKey="PP-tabs" className="gp-tabs pp-tabs" row testId="pp-tabs">
          {tabs.map(([k, label]) => (
            <Focusable key={k} focusKey={`PP-tab-${k}`} className={`chip${cur === k ? ' on' : ''}`} selected={cur === k} onEnter={() => fadeSwap(() => setTab(k))} testId={`pp-tab-${k}`}>{label}</Focusable>
          ))}
        </FocusSection>
      )}
      <div className="pp-body" key={cur}>
        {cur === 'overview' && (
          <>
            {t && <div className="pp-span"><LiveRail scope={{ label: t.short || t.name, words: [t.name, t.name.trim().split(/\s+/).slice(-1)[0] ?? t.name] }} title="Watch" hideWhenEmpty idPrefix="PPT" /></div>}
            {data.gamelog && data.gamelog.games.length > 1 && <div className="pp-wide"><FormChart p={data} onOpen={openGame} /></div>}
            {data.next && <div className="pp-side"><NextGame p={data} onOpen={openGame} /></div>}
            {data.note && !(hide && (tellsResult(data.note.headline) || tellsResult(data.note.text))) && (
              <section className="gp-panel pp-note pp-half" data-testid="pp-note">
                <h3>Latest</h3>
                <p><b>{data.note.headline}</b>{data.note.text ? ` ${data.note.text}` : ''}</p>
              </section>
            )}
            {!!data.awards.length && (
              <section className="gp-panel pp-half" data-testid="pp-awards">
                <h3>Honours</h3>
                <div className="pp-awards">{data.awards.map((a) => <span key={a.name} className="pp-award"><Icon name="trophy" size={16} />{a.name}{a.count ? <b>{a.count}</b> : null}</span>)}</div>
              </section>
            )}
            {!!safeNews(data.news, hide).length && (
              <section className="gp-panel pp-span" data-testid="pp-news">
                <h3>Headlines</h3>
                <ul className="pp-news">{safeNews(data.news, hide).slice(0, 5).map((n) => <li key={n.id}><NewsPic src={n.image} width={160} height={90} /><span><b>{n.headline}</b>{n.summary && <small>{n.summary}</small>}</span></li>)}</ul>
              </section>
            )}
          </>
        )}
        {cur === 'career' && <Later h={14}><PlayerCareer league={lid} id={id} /></Later>}
        {cur === 'log' && data.gamelog && (richL ? <Later h={14}><PlayerLog league={lid} id={id} fallback={logPanel} /></Later> : logPanel)}
        {cur === 'splits' && <>{hasRealSplits && <Later h={10}><PlayerSplitsReal league={lid} id={id} /></Later>}{(hasSplits) && <SplitsTab p={data} />}</>}
        {cur === 'league' && data.vsLeague && <div className="pp-span"><LeagueTab p={data} /></div>}
        {cur === 'bio' && (
          <>
            {!!data.bio.length && (
              <section className="gp-panel pp-span pp-bio-wrap" data-testid="pp-bio">
                <BioCrop p={data} />
                <div>
                  <h3>About {data.name}</h3>
                  <dl className="pp-bio-grid">{data.bio.map((b) => <div key={b.label}><dt>{b.label}</dt><dd>{b.value}</dd></div>)}</dl>
                </div>
              </section>
            )}
          </>
        )}
        {/* a Wikimedia Commons photo carries its author and licence (CC BY / BY-SA): one quiet line at the end of the page */}
        {data.photoCredit && <p className="pp-credit pp-span" data-testid="pp-credit">{data.photoCredit}</p>}
      </div>
    </div>
  );
}
export default PlayerPage;

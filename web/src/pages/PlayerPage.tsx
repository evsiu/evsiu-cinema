// A player, the way the best sports apps show one (round 28): team-colour hero with the headshot, count-up season numbers with
// league ranks, a recent-form bar chart (one bar per game, coloured by result), season vs career table, the game log (each row
// opens its game), honours, the latest note and headlines, and the next game. Data: source.getPlayerPage (ESPN through the BFF).
import { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { useApp, useData } from '../app/context';
import { Icon } from '../components/Icon';
import { LiveRail } from '../components/SportsTimeline';
import { ErrorNote, Spinner } from '../components/ui';
import { Focusable, FocusSection, useInitialFocus } from '../nav/spatial';
import { leagueById, type PlayerPage as PP } from '../../../shared/sports';
import { Badge } from './sportsHub';
import '../styles/sports.css';
import '../styles/sports2.css';

export const playerPath = (league: string, id: string) => `/sports/player/${encodeURIComponent(league)}/${encodeURIComponent(id)}`;

const reduced = () => typeof window !== 'undefined' && !!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

/** "34.3" counts up from 0 to 34.3 on first show (decimals and any suffix kept); plain text when it isn't a number */
export function CountUp({ value }: { value: string }) {
  const clean = value.trim().replace(/^(-?\d{1,3}(?:,\d{3})+)(?=\D|$)/, (x) => x.replace(/,/g, ''));
  const comma = /^-?\d{1,3}(?:,\d{3})+(?=\D|$)/.test(value.trim());
  const m = /^(-?\d+(?:\.\d+)?)(.*)$/.exec(clean);
  const [shown, setShown] = useState(() => (m && !reduced() ? 0 : m ? Number(m[1]) : 0));
  useEffect(() => {
    if (!m || reduced()) return setShown(m ? Number(m[1]) : 0);
    const to = Number(m[1]);
    const t0 = performance.now();
    let raf = 0;
    const tick = (t: number) => {
      const k = Math.min(1, (t - t0) / 900);
      setShown(to * (1 - Math.pow(1 - k, 3)));
      if (k < 1) raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [value]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!m) return <>{value}</>;
  const dec = (m[1]!.split('.')[1] ?? '').length;
  return <>{comma ? Math.round(shown).toLocaleString('en-US') : shown.toFixed(dec)}{m[2]}</>;
}

/** ESPN's "full" headshots are transparent PNGs of the player alone: those stand up out of the card instead of sitting in a circle */
const isCutout = (src?: string): boolean => !!src && /espncdn\.com\/.*\/players\/full\//.test(src);

function Face({ src, name, size, cut }: { src?: string; name: string; size: number; cut?: boolean }) {
  const [bad, setBad] = useState(false);
  if (src && !bad && cut) return <img className="pp-cutout" src={src} height={size} alt={name} onError={() => setBad(true)} />;
  if (src && !bad) return <img className="pp-face" src={src} width={size} height={size} alt={name} onError={() => setBad(true)} />;
  return <span className="pp-face ph" style={{ width: size, height: size, fontSize: size * 0.34 }}>{name.split(' ').map((w) => w[0]).slice(0, 2).join('')}</span>;
}

const fmtDate = (iso: string) => (iso ? new Date(iso).toLocaleDateString('en-US', { month: 'short', day: 'numeric' }) : '');

function FormChart({ p, onOpen }: { p: PP; onOpen: (id: string) => void }) {
  const gl = p.gamelog!;
  const games = useMemo(() => [...gl.games].reverse(), [gl.games]); // oldest → newest, left → right
  const max = Math.max(1, ...games.map((g) => g.n));
  const avg = games.reduce((a, g) => a + g.n, 0) / games.length;
  const [sel, setSel] = useState(games.length - 1);
  const g = games[sel]!;
  const label = gl.columns[gl.chart] ?? '';
  return (
    <section className="gp-panel pp-form" data-testid="pp-form">
      <h3>Recent form · {label}</h3>
      <FocusSection focusKey="PP-form" className="pp-bars" row>
        <i className="pp-avg" style={{ bottom: `${(avg / max) * 100}%` }}><em>avg {avg.toFixed(1)}</em></i>
        {games.map((x, i) => (
          <Focusable key={x.id} as="div" className={`pp-bar r-${x.result ?? 'x'}${i === sel ? ' on' : ''}`} style={{ ['--h' as string]: `${Math.max(6, (x.n / max) * 100)}%`, ['--i' as string]: i }} onEnter={() => (i === sel ? onOpen(x.id) : setSel(i))} onFocused={() => setSel(i)} testId={`pp-bar-${i}`} label={`${fmtDate(x.date)} ${x.home ? 'vs' : '@'} ${x.opp}: ${x.n} ${label}`}>
            <b>{x.n}</b>
            <span />
            <small>{x.opp}</small>
          </Focusable>
        ))}
      </FocusSection>
      <p className="pp-sel" data-testid="pp-sel">
        <b>{fmtDate(g.date)} {g.home ? 'vs' : '@'} {g.opp}</b>
        {g.result && <span className={`pp-res r-${g.result}`}>{g.result} {g.score}</span>}
        <span className="muted">{gl.columns.map((c, i) => `${c} ${g.values[i] ?? '–'}`).join(' · ')}</span>
      </p>
    </section>
  );
}

export function PlayerPage() {
  const { league: lid = '', id = '' } = useParams();
  const { source, profile } = useApp();
  const nav = useNavigate();
  const league = leagueById(lid);
  const { data, error, reload } = useData(() => source.getPlayerPage(lid, id), [lid, id, profile?.id], `player:${lid}:${id}`);
  const top = useRef<HTMLDivElement>(null);
  useInitialFocus(data ? 'PP-back' : null, [!!data]);
  useEffect(() => { top.current?.scrollIntoView?.({ block: 'start' }); }, [id]);
  if (!league) return <ErrorNote error={new Error('Unknown league')} retry={() => nav('/sports')} />;
  if (error && !data) return <ErrorNote error={error} retry={reload} />;
  if (!data) return <Spinner />;
  const t = data.team;
  const openGame = (gid: string) => nav(`/sports/game/${encodeURIComponent(lid)}/${gid}`);
  const color = `#${t?.color ?? '3a4a6b'}`;
  return (
    <div className="page athlete-page" data-testid="player-page" ref={top}>
      <header className="gp-hero pp-hero" style={{ ['--a' as string]: color, ['--h' as string]: `#${t?.alt ?? t?.color ?? '6b3a4a'}` }}>
        <Focusable className="chip sm gp-back" focusKey="PP-back" onEnter={() => nav(-1)} testId="player-back"><Icon name="back" size={16} /> Back</Focusable>
        <div className="pp-id">
          <div className={`pp-photo${isCutout(data.headshot) ? ' cut' : ''}`}>
            {isCutout(data.headshot) && data.jersey && <b className="pp-bignum" aria-hidden="true">{data.jersey}</b>}
            <Face src={data.headshot} name={data.name} size={isCutout(data.headshot) ? 260 : 168} cut={isCutout(data.headshot)} />
            {data.jersey && <b className="pp-num">{data.jersey}</b>}
          </div>
          <div className="pp-who">
            <h1 data-testid="player-name">{data.name}</h1>
            <p className="pp-sub">{[data.pos, data.active === false ? 'Inactive' : undefined].filter(Boolean).join(' · ')}</p>
            {t && (
              <Focusable as="div" className="pp-team" onEnter={() => t.id && nav(`/sports/team/${encodeURIComponent(lid)}/${encodeURIComponent(t.id)}`)} testId="player-team" label={`${t.name} team page`}>
                <Badge s={{ name: t.name, short: t.short ?? '', logo: t.logo, color: t.color }} size={34} />
                <span>{t.name}</span>
                <Icon name="chevronRight" size={16} />
              </Focusable>
            )}
          </div>
        </div>
        {!!data.bio.length && (
          <dl className="pp-bio" data-testid="player-bio">
            {data.bio.map((b) => <div key={b.label}><dt>{b.label}</dt><dd>{b.value}</dd></div>)}
          </dl>
        )}
      </header>
      <div className="gp-body pp-body">
        {t && <LiveRail scope={{ label: t.short || t.name, words: [t.name, t.name.trim().split(/\s+/).slice(-1)[0] ?? t.name] }} title="Watch" hideWhenEmpty idPrefix="PPT" />}
        {!!data.headline.length && (
          <section className="gp-panel" data-testid="pp-headline">
            <h3>{data.headlineTitle ?? 'This season'}</h3>
            <div className="pp-tiles">
              {data.headline.map((h, i) => (
                <div key={h.label} className="pp-tile" style={{ ['--i' as string]: i }}>
                  <strong><CountUp value={h.value} /></strong>
                  <span>{h.label}</span>
                  {h.rank && <em>{h.rank}</em>}
                </div>
              ))}
            </div>
          </section>
        )}
        {data.note && (
          <section className="gp-panel pp-note" data-testid="pp-note">
            <h3>Latest</h3>
            <p><b>{data.note.headline}</b>{data.note.text ? ` ${data.note.text}` : ''}</p>
          </section>
        )}
        {data.gamelog && data.gamelog.games.length > 1 && <FormChart p={data} onOpen={openGame} />}
        {data.next && (
          <section className="gp-panel pp-next" data-testid="pp-next">
            <h3>Next game</h3>
            <Focusable as="div" className="pp-nextcard" onEnter={() => openGame(data.next!.id)} testId="pp-next-open" label="Open the next game">
              <span><b>{data.next.home ? 'vs' : '@'} {data.next.opp}</b><small>{new Date(data.next.start).toLocaleString('en-US', { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })}{data.next.broadcast ? ` · ${data.next.broadcast}` : ''}</small></span>
              <Icon name="chevronRight" size={18} />
            </Focusable>
          </section>
        )}
        {data.table && (
          <section className="gp-panel" data-testid="pp-table">
            <h3>Season & career</h3>
            <div className="pp-table" style={{ ['--c' as string]: data.table.columns.length }}>
              <div className="pp-tr head"><span />{data.table.columns.map((c) => <b key={c}>{c}</b>)}</div>
              {data.table.rows.map((r) => <div key={r.label} className="pp-tr"><span>{r.label}</span>{r.values.map((v, i) => <em key={i}>{v}</em>)}</div>)}
            </div>
          </section>
        )}
        {data.gamelog && (
          <section className="gp-panel" data-testid="pp-gamelog">
            <h3>Game log</h3>
            <FocusSection focusKey="PP-log" className="pp-table pp-log" style={{ ['--c' as string]: data.gamelog.columns.length }}>
              <div className="pp-tr head"><span>Game</span>{data.gamelog.columns.map((c) => <b key={c}>{c}</b>)}</div>
              {data.gamelog.games.map((g, i) => (
                <Focusable key={g.id} as="div" className="pp-tr pp-lg" focusKey={`PP-log-${i}`} onEnter={() => openGame(g.id)} testId={`pp-game-${g.id}`} label={`${fmtDate(g.date)} ${g.home ? 'vs' : '@'} ${g.opp}`}>
                  <span><i className={`pp-dot r-${g.result ?? 'x'}`} />{fmtDate(g.date)} {g.home ? 'vs' : '@'} {g.opp}{g.score ? <small>{g.result} {g.score}</small> : null}</span>
                  {g.values.map((v, k) => <em key={k}>{v}</em>)}
                </Focusable>
              ))}
            </FocusSection>
          </section>
        )}
        {!!data.awards.length && (
          <section className="gp-panel" data-testid="pp-awards">
            <h3>Honours</h3>
            <div className="pp-awards">{data.awards.map((a) => <span key={a.name} className="pp-award"><Icon name="trophy" size={14} />{a.name}{a.count ? <b>{a.count}</b> : null}</span>)}</div>
          </section>
        )}
        {!!data.news.length && (
          <section className="gp-panel" data-testid="pp-news">
            <h3>Headlines</h3>
            <ul className="pp-news">{data.news.slice(0, 5).map((n) => <li key={n.id}>{n.image && <img src={n.image} alt="" loading="lazy" />}<span><b>{n.headline}</b>{n.summary && <small>{n.summary}</small>}</span></li>)}</ul>
          </section>
        )}
      </div>
    </div>
  );
}
export default PlayerPage;

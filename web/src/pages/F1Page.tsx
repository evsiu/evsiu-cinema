// Formula 1 (round 44 redesign, on the round 29 analytics): a masthead with the next race (countdown, next session in the viewer's
// time) and the latest result, the race weekend's sessions and circuit card, then the championship as a points race, driver and
// constructor tables with movement arrows, the latest race (gap, fastest lap, places gained) and its starting grid, and the calendar.
// Data: source.getF1Season (Jolpica through the BFF). Results are spoilers: with "Hide scores" on, the schedule, countdown and circuit
// still show but every standing and result waits behind one question. Pure helpers: shared/f1-ui.ts. Design notes: docs/sports-f1-olympics-design.md.
import { usePageTitle } from '../app/pageTitle';
import '../styles/sports-studio-events.css';
import '../styles/look-glass-sports.css';
import { useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useApp, useData } from '../app/context';
import { Icon } from '../components/Icon';
import { LiveRail } from '../components/SportsTimeline';
import { ErrorNote, Spinner } from '../components/ui';
import { Focusable, FocusSection, useInitialFocus } from '../nav/spatial';
import { leagueById, type F1Driver, type F1Result, type F1Round, type F1Season } from '../../../shared/sports';
import { useSvgUnit } from '../components/useSvgUnit';
import { TimingTower } from '../components/sportMini';
import { countdown, driverMoves, fastestLap, gapLabel, lastRound, moveLabel, nextRound, nextSession, sessionState, sessionTime, sessionsFor, startingGrid, teamMoves } from '../../../shared/f1-ui';
import { CountUp } from './PlayerPage';
import { useNow } from './useNow';
import '../styles/sports.css';
import '../styles/sports2.css';
import '../styles/f1.css';
import '../styles/sports-v2.css';
import '../styles/sports-fit.css';
import '../styles/sports-b5.css';
import LiveDock from '../components/LiveDock';

const W = 760;
const H = 300;
const PAD = { l: 38, r: 54, t: 14, b: 26 };

function PointsRace({ s, sel, onSel }: { s: F1Season; sel: string | null; onSel: (id: string | null) => void }) {
  const svg = useSvgUnit<SVGSVGElement>();
  // chart text is held to 14px on screen (u = user units per px, fp = the floor in px): the labels' spacing and the right margin that holds the driver codes follow
  const u = Math.max(0.1, svg.u);
  const fp = document.documentElement.classList.contains('layout-tv') ? (window.innerWidth <= 1500 ? 19 : 28) : 14; // the text floor in px (sports-fit.css)
  const padR = Math.max(PAD.r, 3.2 * fp * u + 12);
  const padL = Math.max(PAD.l, String(Math.max(10, ...s.drivers.slice(0, 8).map((d) => d.points))).length * 0.64 * fp * u + 12);
  const padB = Math.max(PAD.b, fp * u + 10);
  const top = s.drivers.slice(0, 8);
  const n = Math.max(2, top[0]?.progression.length ?? 2);
  const max = Math.max(10, ...top.map((d) => d.points));
  const x = (i: number) => padL + (i / (n - 1)) * (W - padL - padR);
  const y = (v: number) => H - padB - (v / max) * (H - PAD.t - padB);
  // end-of-line labels: pushed apart so a tight pack stays readable; a team's second driver gets a thinner, lighter line
  const ly = new Map<string, number>();
  [...top].sort((a, b) => y(a.points) - y(b.points)).reduce((prev, d) => {
    const v = Math.max(y(d.points), prev + 1.4 * fp * u);
    ly.set(d.id, v);
    return v;
  }, -99);
  const seenTeam = new Set<string>();
  const dashed = new Set(top.filter((d) => (seenTeam.has(d.team) ? true : (seenTeam.add(d.team), false))).map((d) => d.id));
  const ticks = [0, 0.25, 0.5, 0.75, 1].map((f) => Math.round(max * f));
  return (
    <div className="f1-chart-wrap">
      <svg ref={svg.ref} viewBox={`0 0 ${W} ${H}`} className="f1-chart" role="img" aria-label={`Championship points after ${n} rounds: ${top.slice(0, 3).map((d) => `${d.name} ${d.points}`).join(', ')}`}>
        {ticks.map((t) => (
          <g key={t}>
            <line x1={padL} x2={W - padR} y1={y(t)} y2={y(t)} className="f1-grid" />
            <text x={padL - 6} y={y(t) + 0.35 * fp * u} textAnchor="end" className="f1-axis">{t}</text>
          </g>
        ))}
        {Array.from({ length: n }, (_, i) => (
          <text key={i} x={x(i)} y={H - 6} textAnchor="middle" className="f1-axis">{s.rounds.filter((r) => r.done)[i]?.round ?? i + 1}</text>
        ))}
        {top.map((d, k) => {
          const pts = d.progression.map((v, i) => `${x(i).toFixed(1)},${y(v).toFixed(1)}`).join(' ');
          const dim = sel && sel !== d.id;
          return (
            <g key={d.id} className={`f1-line${dim ? ' dim' : ''}${sel === d.id ? ' on' : ''}${dashed.has(d.id) ? ' alt' : ''}`} style={{ ['--c' as string]: d.color, ['--i' as string]: k }}>
              <polyline points={pts} pathLength={1} />
              <circle cx={x(d.progression.length - 1)} cy={y(d.points)} r={4.5} />
              <text x={x(d.progression.length - 1) + 9} y={(ly.get(d.id) ?? y(d.points)) + 0.35 * fp * u} className="f1-code">{d.code}</text>
            </g>
          );
        })}
      </svg>
      <FocusSection focusKey="F1-drivers" className="f1-chips" row>
        {top.map((d, k) => (
          <Focusable key={d.id} focusKey={`F1-d-${k}`} className={`f1-chip${sel === d.id ? ' on' : ''}`} style={{ ['--c' as string]: d.color }} onEnter={() => onSel(sel === d.id ? null : d.id)} onFocused={() => onSel(d.id)} testId={`f1-driver-${d.id}`} selected={sel === d.id} label={`${d.name}, ${d.points} points`}>
            <i /> {d.code} <b>{d.points}</b>
          </Focusable>
        ))}
      </FocusSection>
    </div>
  );
}

function Podium({ d }: { d: F1Driver[] }) {
  const p = d.slice(0, 3);
  const order = [p[1], p[0], p[2]];
  return (
    <div className="f1-podium">
      {order.map((x, i) => x && (
        <div key={x.id} className={`f1-step s${i === 1 ? 1 : i === 0 ? 2 : 3}`} style={{ ['--c' as string]: x.color }}>
          <strong><CountUp value={String(x.points)} /></strong>
          <span>{x.name}</span>
          <small>{x.team} · {x.wins} wins</small>
          <div className="f1-block"><b>{i === 1 ? 1 : i === 0 ? 2 : 3}</b></div>
        </div>
      ))}
    </div>
  );
}

function Move({ n }: { n: number }) {
  return <span className={`f1-move ${n > 0 ? 'up' : n < 0 ? 'down' : ''}`} aria-label={n > 0 ? `up ${n}` : n < 0 ? `down ${-n}` : 'no change'}>{moveLabel(n)}</span>;
}

/** "Mar 14" from a plain date (no time zone shift) */
const shortDate = (d: string) => new Date(`${d}T12:00:00Z`).toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });

function Countdown({ to, now }: { to: number; now: number }) {
  const c = countdown(to, now);
  return (
    <div className="f1h-count" data-testid="f1-countdown" aria-label={`${c.d} days ${c.h} hours ${c.m} minutes`}>
      {([['days', c.d], ['hrs', c.h], ['min', c.m]] as const).map(([l, v]) => (
        <div key={l}><strong>{String(v).padStart(2, '0')}</strong><span>{l}</span></div>
      ))}
    </div>
  );
}

function NextCard({ r, now }: { r: F1Round | undefined; now: number }) {
  if (!r) return <div className="f1h-card" data-testid="f1-next"><small className="s4-kick">Season complete</small><h2>See you next season</h2></div>;
  const sess = sessionsFor(r);
  const ns = nextSession(sess, now);
  const live = ns && sessionState(ns, now) === 'live';
  const when = ns ? sessionTime(ns.start) : undefined;
  const startMs = r.start ? Date.parse(r.start) : NaN;
  return (
    <div className="f1h-card" data-testid="f1-next">
      <small className="s4-kick">Next race · Round {r.round}</small>
      <h2>{r.name}</h2>
      <p className="f1h-sub">{r.circuit}{r.locality ? ` · ${r.locality}` : ''}{r.country ? `, ${r.country}` : ''}</p>
      {Number.isFinite(startMs) ? <Countdown to={startMs} now={now} /> : <p className="f1h-date">{shortDate(r.date)}</p>}
      {ns && when && <p className="f1h-nextsess" data-testid="f1-next-session">{live ? <b className="f1-livepill"><i className="sg-dot" /> Live</b> : <span>Next up</span>} <b>{ns.name}</b> {when.day} · {when.time}</p>}
    </div>
  );
}

function LastCard({ s, hide }: { s: F1Season; hide: boolean }) {
  const l = s.last;
  if (!l) return <div className="f1h-card muted" data-testid="f1-hero-last"><small className="s4-kick">Latest race</small><h2>No race run yet</h2></div>;
  const fl = fastestLap(l.results);
  return (
    <div className="f1h-card" data-testid="f1-hero-last">
      <small className="s4-kick">Latest race · Round {l.round}</small>
      <h2>{l.name}</h2>
      <p className="f1h-sub">{l.circuit} · {shortDate(l.date)}</p>
      {hide ? <p className="f1h-hidden"><Icon name="eyeOff" size={16} /> Result hidden</p> : (
        <ol className="f1h-podium">
          {l.results.slice(0, 3).map((r, i) => (
            <li key={r.code + i} style={{ ['--c' as string]: r.color }}><b>{i + 1}</b><i /><span>{r.driver}</span></li>
          ))}
        </ol>
      )}
      {!hide && fl && <p className="f1h-fl"><span className="f1-fl">FL</span> {fl.driver} {fl.fastest}</p>}
    </div>
  );
}

function Weekend({ r, now }: { r: F1Round | undefined; now: number }) {
  if (!r) return null;
  const list = sessionsFor(r);
  return (
    <>
      <section className="gp-panel f1-sessions" data-testid="f1-sessions">
        <h3>Race weekend <small>Round {r.round} · {r.short}</small></h3>
        {list.length ? (
          <ul className="f1-sess">
            {list.map((x) => {
              const st = sessionState(x, now);
              const t = sessionTime(x.start);
              return (
                <li key={x.key} className={`st-${st}${x.key === 'race' ? ' race' : ''}`} data-testid={`f1-sess-${x.key}`}>
                  <span className="f1-sess-name">{x.name}</span>
                  <span className="f1-sess-day">{t.day}</span>
                  <b className="f1-sess-time">{t.time}</b>
                  <span className="f1-sess-st">{st === 'live' ? 'Live' : st === 'done' ? 'Done' : ''}</span>
                </li>
              );
            })}
          </ul>
        ) : <p className="muted">Session times aren’t published yet. Race day is {shortDate(r.date)}.</p>}
        <p className="muted f1-tz">Times are in your local time.</p>
      </section>
      <section className="gp-panel f1-circuit" data-testid="f1-circuit">
        <h3>Circuit</h3>
        <div className="f1-ring" aria-hidden="true"><i /><i /><b>{r.round}</b></div>
        <strong>{r.circuit || r.name}</strong>
        <p className="muted">{[r.locality, r.country].filter(Boolean).join(', ')}</p>
        <dl>
          <div><dt>Round</dt><dd>{r.round}</dd></div>
          <div><dt>Race day</dt><dd>{shortDate(r.date)}</dd></div>
          {r.lat !== undefined && r.lng !== undefined && <div><dt>Location</dt><dd>{Math.abs(r.lat).toFixed(2)}°{r.lat < 0 ? 'S' : 'N'} {Math.abs(r.lng).toFixed(2)}°{r.lng < 0 ? 'W' : 'E'}</dd></div>}
        </dl>
      </section>
    </>
  );
}

function DriverTable({ s, sel, onSel }: { s: F1Season; sel: string | null; onSel: (id: string | null) => void }) {
  const moves = useMemo(() => driverMoves(s.drivers), [s.drivers]);
  const lead = s.drivers[0]?.points ?? 0;
  return (
    <FocusSection focusKey="F1-table" className="f1-table" testId="f1-driver-table">
      {s.drivers.slice(0, 20).map((d, i) => (
        <Focusable key={d.id} as="div" focusKey={`F1-row-${i}`} className={`f1-trow${sel === d.id ? ' on' : ''}`} style={{ ['--c' as string]: d.color }} onEnter={() => onSel(sel === d.id ? null : d.id)} onFocused={() => onSel(d.id)} testId={`f1-drv-${i + 1}`} selected={sel === d.id} label={`${i + 1}. ${d.name}, ${d.team}, ${d.points} points`}>
          <b className="f1-tpos">{i + 1}</b>
          <Move n={moves.get(d.id) ?? 0} />
          <span className="f1-tname"><i />{d.name}<small>{d.team}</small></span>
          <span className="f1-twins">{d.wins ? `${d.wins} win${d.wins > 1 ? 's' : ''}` : ''}</span>
          <span className="f1-tgap">{i === 0 ? '' : `−${lead - d.points}`}</span>
          <b className="f1-tpts">{d.points}</b>
        </Focusable>
      ))}
    </FocusSection>
  );
}

function Grid({ results }: { results: F1Result[] }) {
  const g = startingGrid(results);
  return (
    <div className="f1-qgrid" data-testid="f1-qgrid">
      {g.map((r, i) => (
        <div key={r.code + i} className={`f1-slot${i % 2 ? ' right' : ''}`} style={{ ['--c' as string]: r.color }}>
          <b>{r.grid || 'PL'}</b>
          <span>{r.code}<small>{r.team}</small></span>
          <em className={r.delta > 0 ? 'up' : r.delta < 0 ? 'down' : ''}>{r.delta ? moveLabel(r.delta) : ''}</em>
        </div>
      ))}
    </div>
  );
}

export function F1Page() {
  const { source, settings, setSettings, profile } = useApp();
  const nav = useNavigate();
  const now = useNow();
  const { data, error, reload } = useData(() => source.getF1Season(), [profile?.id], 'f1:season');
  usePageTitle('Formula 1');
  const [sel, setSel] = useState<string | null>(null);
  const [reveal, setReveal] = useState(false);
  const [pick, setPick] = useState<number | null>(null);
  const hide = settings.spoilerFree !== false && !reveal;
  useInitialFocus(data ? 'F1-back' : null, [!!data]);
  const maxDelta = useMemo(() => Math.max(3, ...(data?.last?.results.map((r) => Math.abs(r.delta)) ?? [3])), [data]);
  const tmoves = useMemo(() => teamMoves(data?.constructors ?? []), [data]);
  if (error && !data) return <ErrorNote error={error} retry={reload} />;
  if (!data) return <Spinner />;
  const done = data.rounds.filter((r) => r.done).length;
  const next = nextRound(data.rounds);
  const shown = data.rounds.find((r) => r.round === pick) ?? next ?? lastRound(data.rounds);
  const leadTeam = Math.max(1, data.constructors[0]?.points ?? 1);
  return (
    <div className="page f1-page f1p sx2" data-testid="f1-page">
      <LiveDock />
      <header className="f1h">
        <span className="f1h-mark" aria-hidden="true">F1</span>
        <div className="f1h-row">
          <Focusable className="chip sm gp-back f1h-back" focusKey="F1-back" onEnter={() => nav(-1)} testId="f1-back"><Icon name="back" size={16} /> Formula 1</Focusable>
          <div className="f1-title f1h-title">
            <small className="s4-kick">{data.season} season</small>
            <h1>Championship</h1>
            <p className="muted">{done} of {data.rounds.length} rounds run</p>
          </div>
        </div>
        <div className="f1h-cards">
          <NextCard r={next} now={now} />
          <LastCard s={data} hide={hide} />
        </div>
      </header>
      <LiveRail scope={{ label: 'Formula 1', league: leagueById('f1') }} title="Watch F1" hideWhenEmpty idPrefix="F1T" />
      <div className="tp-body f1-body">
        <Weekend r={shown} now={now} />
        {hide ? (
          <section className="gp-panel f1-veil tp-wide" data-testid="f1-veil">
            <h3>Results are hidden</h3>
            <p className="muted">Standings and race results would spoil the latest race. Show them for this visit, or turn scores on in Settings.</p>
            <FocusSection focusKey="F1-veil" className="f1-veil-actions" row>
              <Focusable className="btn btn-pill btn-primary" onEnter={() => setReveal(true)} testId="f1-reveal">Show results</Focusable>
              <Focusable className="btn btn-pill" onEnter={() => setSettings({ ...settings, spoilerFree: false })} testId="f1-always">Always show scores</Focusable>
            </FocusSection>
          </section>
        ) : (
          <>
            <section className="gp-panel tp-wide" data-testid="f1-race">
              <h3>The points race</h3>
              <PointsRace s={data} sel={sel} onSel={setSel} />
            </section>
            <section className="gp-panel" data-testid="f1-drivers">
              <h3>Drivers <small>▲▼ places since the last race</small></h3>
              <DriverTable s={data} sel={sel} onSel={setSel} />
            </section>
            <section className="gp-panel" data-testid="f1-teams">
              <h3>Constructors</h3>
              <div className="f1-teams">
                {data.constructors.slice(0, 10).map((t, i) => (
                  <div key={t.name} className="f1-team" style={{ ['--c' as string]: t.color, ['--i' as string]: i }}>
                    <b className="f1-tpos">{i + 1}</b>
                    <span className="f1-tmname"><i />{t.name}<Move n={tmoves.get(t.name) ?? 0} /></span>
                    <div className="f1-bar"><i style={{ width: `${(t.points / leadTeam) * 100}%` }} /></div>
                    <b>{t.points}</b>
                  </div>
                ))}
              </div>
            </section>
            <section className="gp-panel" data-testid="f1-podium">
              <h3>Championship top three</h3>
              <Podium d={data.drivers} />
            </section>
            {data.last && (
              <section className="gp-panel tp-wide" data-testid="f1-last">
                <h3>{data.last.name} · {data.last.locality}</h3>
                <p className="muted">{data.last.circuit} · {data.last.date}. Bars show places gained (green) or lost (red) from the starting grid.</p>
                <TimingTower results={data.last.results} />
                <div className="f1-results">
                  {data.last.results.map((r, i) => (
                    <div key={r.code + i} className="f1-row" style={{ ['--c' as string]: r.color, ['--i' as string]: i }} data-testid={`f1-res-${i + 1}`}>
                      <b className="f1-pos">{r.pos}</b>
                      <span className="f1-name"><i />{r.driver}<small>{r.team}</small></span>
                      <span className="f1-delta" aria-label={r.delta > 0 ? `gained ${r.delta}` : r.delta < 0 ? `lost ${-r.delta}` : 'no change'}>
                        <em className={r.delta > 0 ? 'up' : r.delta < 0 ? 'down' : ''} style={{ width: `${(Math.abs(r.delta) / maxDelta) * 50}%` }} />
                        <small>{r.delta > 0 ? `▲${r.delta}` : r.delta < 0 ? `▼${-r.delta}` : '–'} · P{r.grid || '–'}</small>
                      </span>
                      <span className="f1-time">{gapLabel(r, i)}{r.fastest ? <small>{r.flRank === 1 ? <span className="f1-fl">FL</span> : 'FL'} {r.fastest}</small> : null}</span>
                      <b className="f1-pts">{r.points ? `+${r.points}` : ''}</b>
                    </div>
                  ))}
                </div>
              </section>
            )}
            {data.last && (
              <section className="gp-panel tp-wide" data-testid="f1-grid">
                <h3>Starting grid <small>{data.last.name}</small></h3>
                <Grid results={data.last.results} />
              </section>
            )}
          </>
        )}
        <section className="gp-panel tp-wide" data-testid="f1-calendar">
          <h3>Calendar <small>choose a round to see its weekend</small></h3>
          <FocusSection focusKey="F1-cal" className="f1-cal" row>
            {data.rounds.map((r) => (
              <Focusable key={r.round} as="div" focusKey={`F1-round-${r.round}`} className={`f1-round${r.done ? ' done' : ''}${shown?.round === r.round ? ' on' : ''}`} onEnter={() => setPick(r.round)} testId={`f1-round-${r.round}`} selected={shown?.round === r.round} label={`Round ${r.round}, ${r.name}, ${shortDate(r.date)}`}>
                <b>{r.round}</b><span>{r.short}</span><small>{r.country} · {shortDate(r.date)}</small>
              </Focusable>
            ))}
          </FocusSection>
        </section>
      </div>
    </div>
  );
}
export default F1Page;

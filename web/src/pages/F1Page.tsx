// Formula 1 season analytics (round 29): the championship as a points race (one animated line per driver, tap a driver to follow
// them), the latest race with places gained or lost from the grid, podium, constructors and the calendar. Data: source.getF1Season
// (Jolpica through the BFF, over the VPN). Results are spoilers: with "Hide scores" on, the page asks before showing them.
import { useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useApp, useData } from '../app/context';
import { Icon } from '../components/Icon';
import { LiveRail } from '../components/SportsTimeline';
import { ErrorNote, Spinner } from '../components/ui';
import { Focusable, FocusSection, useInitialFocus } from '../nav/spatial';
import { leagueById, type F1Driver, type F1Season } from '../../../shared/sports';
import { CountUp } from './PlayerPage';
import '../styles/sports.css';
import '../styles/sports2.css';

const W = 760;
const H = 300;
const PAD = { l: 38, r: 54, t: 14, b: 26 };

function PointsRace({ s, sel, onSel }: { s: F1Season; sel: string | null; onSel: (id: string | null) => void }) {
  const top = s.drivers.slice(0, 8);
  const n = Math.max(2, top[0]?.progression.length ?? 2);
  const max = Math.max(10, ...top.map((d) => d.points));
  const x = (i: number) => PAD.l + (i / (n - 1)) * (W - PAD.l - PAD.r);
  const y = (v: number) => H - PAD.b - (v / max) * (H - PAD.t - PAD.b);
  // end-of-line labels: pushed apart so a tight pack stays readable; a team's second driver gets a thinner, lighter line
  const ly = new Map<string, number>();
  [...top].sort((a, b) => y(a.points) - y(b.points)).reduce((prev, d) => {
    const v = Math.max(y(d.points), prev + 13);
    ly.set(d.id, v);
    return v;
  }, -99);
  const seenTeam = new Set<string>();
  const dashed = new Set(top.filter((d) => (seenTeam.has(d.team) ? true : (seenTeam.add(d.team), false))).map((d) => d.id));
  const ticks = [0, 0.25, 0.5, 0.75, 1].map((f) => Math.round(max * f));
  return (
    <div className="f1-chart-wrap">
      <svg viewBox={`0 0 ${W} ${H}`} className="f1-chart" role="img" aria-label={`Championship points after ${n} rounds: ${top.slice(0, 3).map((d) => `${d.name} ${d.points}`).join(', ')}`}>
        {ticks.map((t) => (
          <g key={t}>
            <line x1={PAD.l} x2={W - PAD.r} y1={y(t)} y2={y(t)} className="f1-grid" />
            <text x={PAD.l - 6} y={y(t) + 4} textAnchor="end" className="f1-axis">{t}</text>
          </g>
        ))}
        {Array.from({ length: n }, (_, i) => (
          <text key={i} x={x(i)} y={H - 8} textAnchor="middle" className="f1-axis">{s.rounds.filter((r) => r.done)[i]?.round ?? i + 1}</text>
        ))}
        {top.map((d, k) => {
          const pts = d.progression.map((v, i) => `${x(i).toFixed(1)},${y(v).toFixed(1)}`).join(' ');
          const dim = sel && sel !== d.id;
          return (
            <g key={d.id} className={`f1-line${dim ? ' dim' : ''}${sel === d.id ? ' on' : ''}${dashed.has(d.id) ? ' alt' : ''}`} style={{ ['--c' as string]: d.color, ['--i' as string]: k }}>
              <polyline points={pts} pathLength={1} />
              <circle cx={x(d.progression.length - 1)} cy={y(d.points)} r={4.5} />
              <text x={x(d.progression.length - 1) + 9} y={(ly.get(d.id) ?? y(d.points)) + 4} className="f1-code">{d.code}</text>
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

export function F1Page() {
  const { source, settings, setSettings, profile } = useApp();
  const nav = useNavigate();
  const { data, error, reload } = useData(() => source.getF1Season(), [profile?.id], 'f1:season');
  const [sel, setSel] = useState<string | null>(null);
  const [reveal, setReveal] = useState(false);
  const hide = settings.spoilerFree !== false && !reveal;
  useInitialFocus(data ? 'F1-back' : null, [!!data]);
  const maxDelta = useMemo(() => Math.max(3, ...(data?.last?.results.map((r) => Math.abs(r.delta)) ?? [3])), [data]);
  if (error && !data) return <ErrorNote error={error} retry={reload} />;
  if (!data) return <Spinner />;
  const done = data.rounds.filter((r) => r.done).length;
  return (
    <div className="page f1-page" data-testid="f1-page">
      <header className="gp-hero f1-hero" style={{ ['--a' as string]: '#e10600', ['--h' as string]: '#0b0b10' }}>
        <Focusable className="chip sm gp-back" focusKey="F1-back" onEnter={() => nav(-1)} testId="f1-back"><Icon name="back" size={16} /> Formula 1</Focusable>
        <div className="f1-title">
          <small>{data.season} season</small>
          <h1>Championship analytics</h1>
          <p className="muted">{done} of {data.rounds.length} rounds run{data.last ? ` · latest: ${data.last.name}` : ''}</p>
        </div>
      </header>
      <LiveRail scope={{ label: 'Formula 1', league: leagueById('f1') }} title="Watch F1" hideWhenEmpty idPrefix="F1T" />
      {hide ? (
        <section className="gp-panel f1-veil" data-testid="f1-veil">
          <h3>Results are hidden</h3>
          <p className="muted">Standings and race results would spoil the latest race. Show them for this visit, or turn scores on in Settings.</p>
          <FocusSection focusKey="F1-veil" className="f1-veil-actions" row>
            <Focusable className="btn btn-pill btn-primary" onEnter={() => setReveal(true)} testId="f1-reveal">Show results</Focusable>
            <Focusable className="btn btn-pill" onEnter={() => setSettings({ ...settings, spoilerFree: false })} testId="f1-always">Always show scores</Focusable>
          </FocusSection>
        </section>
      ) : (
        <div className="tp-body">
          <section className="gp-panel tp-wide" data-testid="f1-race">
            <h3>The points race</h3>
            <PointsRace s={data} sel={sel} onSel={setSel} />
          </section>
          <section className="gp-panel" data-testid="f1-podium">
            <h3>Championship top three</h3>
            <Podium d={data.drivers} />
          </section>
          <section className="gp-panel" data-testid="f1-teams">
            <h3>Constructors</h3>
            <div className="f1-teams">
              {data.constructors.slice(0, 10).map((t, i) => (
                <div key={t.name} className="f1-team" style={{ ['--c' as string]: t.color, ['--i' as string]: i }}>
                  <span>{t.name}</span>
                  <div className="f1-bar"><i style={{ width: `${(t.points / Math.max(1, data.constructors[0]!.points)) * 100}%` }} /></div>
                  <b>{t.points}</b>
                </div>
              ))}
            </div>
          </section>
          {data.last && (
            <section className="gp-panel tp-wide" data-testid="f1-last">
              <h3>{data.last.name} · {data.last.locality}</h3>
              <p className="muted">{data.last.circuit} · {data.last.date}. Bars show places gained (green) or lost (red) from the starting grid.</p>
              <div className="f1-results">
                {data.last.results.map((r, i) => (
                  <div key={r.code + i} className="f1-row" style={{ ['--c' as string]: r.color, ['--i' as string]: i }} data-testid={`f1-res-${i + 1}`}>
                    <b className="f1-pos">{r.pos}</b>
                    <span className="f1-name"><i />{r.driver}<small>{r.team}</small></span>
                    <span className="f1-delta" aria-label={r.delta > 0 ? `gained ${r.delta}` : r.delta < 0 ? `lost ${-r.delta}` : 'no change'}>
                      <em className={r.delta > 0 ? 'up' : r.delta < 0 ? 'down' : ''} style={{ width: `${(Math.abs(r.delta) / maxDelta) * 50}%` }} />
                      <small>{r.delta > 0 ? `▲${r.delta}` : r.delta < 0 ? `▼${-r.delta}` : '–'} · P{r.grid || '–'}</small>
                    </span>
                    <span className="f1-time">{r.time}{r.fastest ? <small>FL {r.fastest}</small> : null}</span>
                    <b className="f1-pts">{r.points ? `+${r.points}` : ''}</b>
                  </div>
                ))}
              </div>
            </section>
          )}
          <section className="gp-panel tp-wide" data-testid="f1-calendar">
            <h3>Calendar</h3>
            <div className="f1-cal">
              {data.rounds.map((r) => (
                <div key={r.round} className={`f1-round${r.done ? ' done' : ''}`}><b>{r.round}</b><span>{r.short}</span><small>{r.country}</small></div>
              ))}
            </div>
          </section>
        </div>
      )}
    </div>
  );
}
export default F1Page;

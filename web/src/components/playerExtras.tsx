// Player page extras (batch 4): the career by year with season bars, the real splits tables and a season game log with bars and averages.
// Everything is what ESPN lists for the player; the averages row is the feed's own (never recomputed here unless the feed gives none, and then it is labelled).
// A panel whose data is missing renders nothing, so the page falls back to what it already showed. Chromium 85 safe.
import { useMemo, useState, type ReactNode } from 'react';
import { useNavigate } from 'react-router-dom';
import { useApp, useData } from '../app/context';
import { Focusable, FocusSection } from '../nav/spatial';
import { isNum, num } from './athlete';
import '../styles/sports-b4.css';
import { fadeSwap } from '../nav/pageFade';

const fmtDate = (iso: string) => { const t = Date.parse(iso); return Number.isFinite(t) ? new Date(t).toLocaleDateString('en-US', { month: 'short', day: 'numeric' }) : iso; };
const NON_STAT = /^(gp|gs|min|g|games|season|yr|year)$/i;
/** the column a chart opens on: the headline number of the sport when the table has it, else the first plain-number column */
const PREFER = /^(pts|pass yds|yds|rush yds|rec yds|td)$/i;
const pick = (cols: string[], cand: number[]): number | undefined => cand.find((i) => PREFER.test(cols[i]!)) ?? cand[0];

/** columns that can be charted: every row has a plain number in it */
function chartable(columns: string[], rows: string[][]): number[] {
  const out: number[] = [];
  columns.forEach((_c, i) => { if (rows.length >= 2 && rows.every((r) => isNum((r[i] ?? '').replace(/,/g, '')))) out.push(i); });
  return out;
}

// ---------- career by year ----------
export function CareerTab({ league, id }: { league: string; id: string }) {
  const { source } = useApp();
  const { data } = useData(() => source.sx('player/career', { league, id }), [league, id], `career:${league}:${id}`);
  const tables = useMemo(() => (data?.tables ?? []).filter((t) => t.rows.length), [data]);
  const [ti, setTi] = useState(0);
  const [ci, setCi] = useState<number | undefined>();
  const t = tables[Math.min(ti, tables.length - 1)];
  const seasons = useMemo(() => (t ? t.rows.filter((r) => r.season !== undefined) : []), [t]);
  const cand = useMemo(() => (t ? chartable(t.columns, seasons.map((r) => r.values)).filter((i) => !NON_STAT.test(t.columns[i]!)) : []), [t, seasons]);
  if (!t) return null;
  const col = ci !== undefined && cand.includes(ci) ? ci : pick(t.columns, cand);
  const vals = col === undefined ? [] : seasons.map((r) => num(r.values[col]));
  const max = Math.max(1, ...vals);
  return (
    <section className="gp-panel pp-span b4-career" data-testid="pp-career">
      <h3>Career by year<span className="pp-h3r">{seasons.length ? `${seasons.length} seasons` : ''}</span></h3>
      {tables.length > 1 && (
        <FocusSection focusKey="PP-career-tables" className="gp-tabs tm-groups" row>
          {tables.map((x, i) => <Focusable key={x.key} className={`chip sm${i === ti ? ' on' : ''}`} selected={i === ti} onEnter={() => { setTi(i); setCi(undefined); }} testId={`career-table-${x.key}`}>{x.label}</Focusable>)}
        </FocusSection>
      )}
      {col !== undefined && seasons.length >= 2 && (
        <div className="b4-cbars" data-testid="career-bars">
          <FocusSection focusKey="PP-career-cols" className="gp-tabs tm-groups" row>
            {cand.slice(0, 8).map((i) => <Focusable key={i} className={`chip sm${i === col ? ' on' : ''}`} selected={i === col} onEnter={() => setCi(i)} testId={`career-col-${t.columns[i]}`}>{t.columns[i]}</Focusable>)}
          </FocusSection>
          <ul className="b4-cb-list" aria-label={`${t.columns[col]} by season`}>
            {seasons.map((r, i) => (
              <li key={`${r.season}${r.team}${i}`} className="b4-cb" style={{ ['--h' as string]: Math.max(0.03, vals[i]! / max) }}>
                <b>{r.values[col]}</b><i /><span>{String(r.season).slice(-2)}</span>
              </li>
            ))}
          </ul>
        </div>
      )}
      <div className="pp-table b4-ctable" style={{ ['--c' as string]: t.columns.length }} data-testid="career-table">
        <div className="pp-tr head"><span>Year</span>{t.columns.map((c) => <b key={c}>{c}</b>)}</div>
        {t.rows.map((r, i) => (
          <Focusable key={`${r.label}${i}`} as="div" className={`pp-tr${r.season === undefined ? ' b4-ctot' : ''}`} testId={`career-row-${i}`} label={`${r.label}${r.team ? `, ${r.team}` : ''}: ${t.columns.map((c, k) => `${c} ${r.values[k] ?? '–'}`).slice(0, 8).join(', ')}`}>
            <span>{r.label}{r.team && <small>{r.team}</small>}</span>
            {t.columns.map((c, k) => <em key={c + k}>{r.values[k] ?? ''}</em>)}
          </Focusable>
        ))}
      </div>
    </section>
  );
}

// ---------- real splits ----------
export function RealSplits({ league, id }: { league: string; id: string }) {
  const { source } = useApp();
  const { data } = useData(() => source.sx('player/splits', { league, id }), [league, id], `splits:${league}:${id}`);
  const groups = (data?.groups ?? []).filter((g) => g.rows.length);
  if (!data || !groups.length) return null;
  return (
    <>
      {groups.map((g) => (
        <section key={g.key} className="gp-panel pp-span b4-splits" data-testid={`pp-split-${g.key}`}>
          <h3>{g.label}<span className="pp-h3r">{data.season ? `Season ${data.season}` : ''}</span></h3>
          <div className="pp-table" style={{ ['--c' as string]: data.columns.length }}>
            <div className="pp-tr head"><span /> {data.columns.map((c) => <b key={c}>{c}</b>)}</div>
            {g.rows.map((r) => (
              <Focusable key={r.label} as="div" className="pp-tr" testId={`split-${g.key}-${r.abbr ?? r.label}`} label={`${r.label}: ${data.columns.map((c, k) => `${c} ${r.values[k] ?? '–'}`).slice(0, 8).join(', ')}`}>
                <span>{r.label}</span>{data.columns.map((c, k) => <em key={c + k}>{r.values[k] ?? ''}</em>)}
              </Focusable>
            ))}
          </div>
        </section>
      ))}
    </>
  );
}

// ---------- season game log ----------
export function SeasonLog({ league, id, fallback }: { league: string; id: string; fallback: ReactNode }) {
  const { source } = useApp();
  const nav = useNavigate();
  const [season, setSeason] = useState<number | undefined>();
  const { data } = useData(() => source.sx('player/gamelog', { league, id, season }), [league, id, season], `glog:${league}:${id}:${season ?? 'cur'}`);
  const [ty, setTy] = useState(0);
  const [ci, setCi] = useState<number | undefined>();
  const types = (data?.types ?? []).filter((x) => x.games.length);
  const ty0 = types[Math.min(ty, types.length - 1)];
  const cand = useMemo(() => (data && ty0 ? chartable(data.columns, ty0.games.map((g) => g.values)).filter((i) => !NON_STAT.test(data.columns[i]!)) : []), [data, ty0]);
  if (!data || !ty0) return <>{fallback}</>;
  const col = ci !== undefined && cand.includes(ci) ? ci : pick(data.columns, cand);
  const games = [...ty0.games].reverse(); // oldest to newest, left to right
  const vals = col === undefined ? [] : games.map((g) => num(g.values[col]));
  const max = Math.max(1, ...vals);
  const avg = col === undefined ? undefined : ty0.averages?.[col];
  return (
    <section className="gp-panel pp-span b4-glog" data-testid="pp-gamelog">
      <h3>Game log<span className="pp-h3r">{ty0.games.length} games · {data.season}</span></h3>
      <div className="b4-glog-ctl">
        {data.seasons.length > 1 && (
          <FocusSection focusKey="PP-glog-seasons" className="gp-tabs tm-groups" row>
            {data.seasons.slice(0, 6).map((s) => <Focusable key={s} className={`chip sm b4-yr${s === data.season ? ' on' : ''}`} selected={s === data.season} onEnter={() => fadeSwap(() => { setSeason(s); setTy(0); setCi(undefined); })} testId={`glog-season-${s}`}>{s}</Focusable>)}
          </FocusSection>
        )}
        {types.length > 1 && (
          <FocusSection focusKey="PP-glog-types" className="gp-tabs tm-groups" row>
            {types.map((x, i) => <Focusable key={x.key} className={`chip sm${i === ty ? ' on' : ''}`} selected={i === ty} onEnter={() => { setTy(i); setCi(undefined); }} testId={`glog-type-${x.key}`}>{x.label}</Focusable>)}
          </FocusSection>
        )}
        {cand.length > 1 && (
          <FocusSection focusKey="PP-glog-cols" className="gp-tabs tm-groups" row>
            {cand.slice(0, 8).map((i) => <Focusable key={i} className={`chip sm${i === col ? ' on' : ''}`} selected={i === col} onEnter={() => setCi(i)} testId={`glog-col-${data.columns[i]}`}>{data.columns[i]}</Focusable>)}
          </FocusSection>
        )}
      </div>
      {col !== undefined && games.length >= 2 && (
        <>
          <ul className="b4-gl-bars" data-testid="glog-bars" aria-label={`${data.columns[col]} by game`}>
            {games.map((g, i) => (
              <li key={g.id} className={`b4-gl-b r-${g.result ?? 'x'}`} style={{ ['--h' as string]: Math.max(0.03, vals[i]! / max) }} title={`${fmtDate(g.date)} ${g.home ? 'vs' : '@'} ${g.opp}`}>
                <b>{g.values[col]}</b><i />
              </li>
            ))}
          </ul>
          {avg && <p className="b4-note" data-testid="glog-avg">Season average {data.columns[col]}: <b>{avg}</b> (as listed by ESPN). Bars are oldest to newest, a win in green, a loss in red.</p>}
        </>
      )}
      <div className="pp-table pp-log b4-gtable" style={{ ['--c' as string]: data.columns.length }}>
        <div className="pp-tr head"><span>Game</span>{data.columns.map((c, k) => <b key={c + k} className={k === col ? 'hot' : undefined}>{c}</b>)}</div>
        {ty0.games.map((g, i) => (
          <Focusable key={g.id} as="div" className="pp-tr pp-lg" onEnter={() => nav(`/sports/game/${encodeURIComponent(league)}/${g.id}`)} testId={`pp-game-${g.id}`} focusKey={`PP-glog-${i}`} label={`${fmtDate(g.date)} ${g.home ? 'vs' : '@'} ${g.opp}`}>
            <span><i className={`pp-dot r-${g.result ?? 'x'}`} />{fmtDate(g.date)} {g.home ? 'vs' : '@'} {g.opp}{g.score ? <small>{g.result} {g.score}</small> : null}</span>
            {data.columns.map((_c, k) => <em key={k} className={k === col ? 'hot' : undefined}>{g.values[k] ?? ''}</em>)}
          </Focusable>
        ))}
        {ty0.averages && <div className="pp-tr b4-ctot"><span>Averages</span>{data.columns.map((_c, k) => <em key={k}>{ty0.averages![k] ?? ''}</em>)}</div>}
        {ty0.totals && <div className="pp-tr b4-ctot"><span>Totals</span>{data.columns.map((_c, k) => <em key={k}>{ty0.totals![k] ?? ''}</em>)}</div>}
      </div>
    </section>
  );
}

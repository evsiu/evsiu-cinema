// Team page extras (batch 4): the depth chart, the injury report, where the team sits among the league on each statistic, and the Elo power rating.
// Depth, injuries and ranks are what ESPN publishes (rank 1 = best as ESPN ranks it). The power rating is an ESTIMATE from past results: it carries its
// method and its caveat, says "Informational only" and is shown only when the profile turned win probability on. Chromium 85 safe.
import { useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Focusable, FocusSection } from '../nav/spatial';
import type { EloTable, InjuryItem, LeagueTeamStats, TeamDepth } from '../../../shared/sports-data';
import { playerPath } from '../pages/PlayerPage';
import '../styles/sports-b4.css';

const ord = (n: number) => `${n}${[, 'st', 'nd', 'rd'][n % 100 > 10 && n % 100 < 14 ? 0 : n % 10] ?? 'th'}`;

// ---------- depth chart ----------
const injShort = (s: string): string => (/questionable/i.test(s) ? 'Q' : /doubtful/i.test(s) ? 'D' : /injured reserve/i.test(s) ? 'IR' : /day/i.test(s) ? 'DTD' : /out/i.test(s) ? 'OUT' : s.slice(0, 3).toUpperCase());
export function DepthChart({ league, depth }: { league: string; depth: TeamDepth }) {
  const nav = useNavigate();
  const forms = depth.formations.filter((f) => f.positions.some((p) => p.athletes.length));
  const [sel, setSel] = useState(0);
  if (!forms.length) return null;
  const f = forms[Math.min(sel, forms.length - 1)]!;
  const place = (i: number) => (i === 0 ? 'Starter' : ord(i + 1));
  return (
    <section className="gp-panel tm-wide b4-depth" data-testid="tp-depth">
      <h3>Depth chart<span className="pp-h3r">first name on each line starts</span></h3>
      {forms.length > 1 && (
        <FocusSection focusKey="TP-depth-forms" className="gp-tabs tm-groups" row>
          {forms.map((x, i) => <Focusable key={x.name} className={`chip sm${i === sel ? ' on' : ''}`} selected={i === sel} onEnter={() => setSel(i)} testId={`depth-form-${i}`}>{x.name}</Focusable>)}
        </FocusSection>
      )}
      <div className="b4-dp-grid" data-testid="depth-grid">
        {f.positions.filter((p) => p.athletes.length).map((p) => (
          <div key={p.key} className="b4-dp-pos" data-testid={`depth-pos-${p.key}`}>
            <h4><b>{p.key}</b><small>{p.label}</small></h4>
            <ol>
              {p.athletes.map((a, i) => (
                <Focusable key={a.id} as="li" className={`b4-dp-a${i === 0 ? ' first' : ''}${a.injury ? ' hurt' : ''}`} onEnter={() => nav(playerPath(league, a.id))} testId={`depth-player-${a.id}`} label={`${p.label}, ${place(i)}: ${a.name}${a.jersey ? `, number ${a.jersey}` : ''}${a.injury ? `, ${a.injury}` : ''}. Player page`}>
                  <span className="b4-dp-n">{place(i)}</span>
                  <span className="b4-dp-name">{a.name}{a.jersey && <small>#{a.jersey}</small>}</span>
                  {a.injury && <em className="b4-inj-chip" title={a.injury} aria-hidden="true">{injShort(a.injury)}</em>}
                </Focusable>
              ))}
            </ol>
          </div>
        ))}
      </div>
    </section>
  );
}

// ---------- injuries ----------
const SEV = (s: string): number => (/out|injured reserve|ir\b|suspend/i.test(s) ? 0 : /doubtful/i.test(s) ? 1 : /questionable/i.test(s) ? 2 : 3);
const fmtDay = (iso?: string): string => { if (!iso) return ''; const t = Date.parse(iso.length === 10 ? `${iso}T12:00:00` : iso); return Number.isFinite(t) ? new Date(t).toLocaleDateString('en-US', { month: 'short', day: 'numeric' }) : ''; };

export function InjuryList({ league, items, limit, onMore }: { league: string; items: InjuryItem[]; limit?: number; onMore?: () => void }) {
  const nav = useNavigate();
  const sorted = useMemo(() => [...items].sort((a, b) => SEV(a.status) - SEV(b.status)), [items]);
  const shown = limit ? sorted.slice(0, limit) : sorted;
  const out = items.filter((i) => SEV(i.status) === 0).length, q = items.length - out;
  if (!items.length) return null;
  return (
    <section className="gp-panel b4-inj" data-testid={limit ? 'tp-injuries-mini' : 'tp-injuries'}>
      <h3>Injury report<span className="pp-h3r">{out ? `${out} out` : ''}{out && q ? ' · ' : ''}{q ? `${q} listed` : ''}</span></h3>
      <ul className="b4-inj-list">
        {shown.map((i) => (
          <Focusable key={`${i.name}${i.detail}`} as="li" className={`b4-inj-row s${SEV(i.status)}`} onEnter={() => i.athleteId && nav(playerPath(league, i.athleteId))} testId={`injury-${i.athleteId ?? i.name}`} label={`${i.name}${i.pos ? `, ${i.pos}` : ''}: ${i.status}${i.detail ? `, ${i.detail}` : ''}${i.returnDate ? `, expected back ${fmtDay(i.returnDate)}` : ''}`}>
            <em className="b4-inj-chip">{i.status.replace(/^Injured Reserve$/, 'IR')}</em>
            <span className="b4-inj-who"><b>{i.name}</b>{i.pos && <small>{i.pos}</small>}</span>
            <span className="b4-inj-what">{[i.detail, i.returnDate ? `back ${fmtDay(i.returnDate)}` : ''].filter(Boolean).join(' · ')}</span>
            {!limit && i.comment && <span className="b4-inj-note">{i.comment}</span>}
          </Focusable>
        ))}
      </ul>
      {limit && items.length > limit && onMore && <Focusable className="chip sm gm-more" onEnter={onMore} testId="injuries-all">All {items.length} on the report</Focusable>}
    </section>
  );
}

// ---------- league rank strips ----------
const n = (v: string | undefined): number => parseFloat((v ?? '').replace(/,/g, ''));

export function RankBoard({ stats, teamId }: { stats: LeagueTeamStats; teamId: string }) {
  const me = stats.teams.find((t) => t.id === teamId);
  const cols = useMemo(() => stats.columns.filter((c) => stats.teams.some((t) => Number.isFinite(n(t.values[c.key]?.v)))).slice(0, 16), [stats]);
  const cats = useMemo(() => [...new Set(cols.map((c) => c.cat))], [cols]);
  if (!me || !cols.length) return null;
  const total = stats.teams.length;
  return (
    <section className="gp-panel tm-wide b4-rank" data-testid="tp-rank">
      <h3>Among the league<span className="pp-h3r">{stats.season} · each dot is a team, yours is lit</span></h3>
      {cats.map((cat) => (
        <div key={cat} className="b4-rk-cat">
          <h4 className="b4-sub">{cat.replace(/^./, (c) => c.toUpperCase())}</h4>
          <FocusSection focusKey={`TP-rank-${cat}`} className="b4-rk-list">
            {cols.filter((c) => c.cat === cat).map((c) => {
              const vals = stats.teams.map((t) => ({ id: t.id, v: n(t.values[c.key]?.v), rank: t.values[c.key]?.rank })).filter((x) => Number.isFinite(x.v));
              const lo = Math.min(...vals.map((x) => x.v)), hi = Math.max(...vals.map((x) => x.v));
              const mine = me.values[c.key];
              const best = vals.find((x) => x.rank === 1), worst = vals.find((x) => x.rank === Math.max(...vals.map((y) => y.rank ?? 0)));
              const flip = !!best && !!worst && best.v < worst.v; // lower is better: the good end is on the left
              const pos = (v: number) => (hi === lo ? 50 : ((flip ? hi - v : v - lo) / (hi - lo)) * 100);
              const sorted = [...vals].map((x) => x.v).sort((a, b) => a - b);
              const med = sorted[Math.floor(sorted.length / 2)] ?? lo;
              const r = mine?.rank;
              return (
                <Focusable key={c.key} as="div" className="b4-rk-row" testId={`rank-${c.key}`} label={`${c.label}: ${mine?.v ?? '–'}${r ? `, ${ord(r)} of ${total}` : ''}`}>
                  <span className="b4-rk-l">{c.label}</span>
                  <span className="b4-rk-strip" aria-hidden="true">
                    <i className="b4-rk-med" style={{ left: `${pos(med)}%` }} />
                    {vals.map((x) => <i key={x.id} className={`b4-rk-dot${x.id === teamId ? ' me' : ''}`} style={{ left: `${pos(x.v)}%` }} />)}
                  </span>
                  <strong className="b4-rk-v">{mine?.v ?? '–'}</strong>
                  <em className={`b4-rk-r${r && r <= Math.ceil(total / 4) ? ' top' : r && r > total - Math.ceil(total / 4) ? ' low' : ''}`}>{r ? <>{ord(r)}<small> of {total}</small></> : '–'}</em>
                </Focusable>
              );
            })}
          </FocusSection>
        </div>
      ))}
      <p className="b4-note">Rank 1 is best as ESPN ranks the statistic; the good end of each strip is on the right (left where lower is better). The tick is the league median.</p>
    </section>
  );
}

// ---------- power rating (an estimate) ----------
export function PowerRating({ table, team }: { table: EloTable; team: string }) {
  const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, '');
  const me = table.ratings.find((r) => norm(r.team) === norm(team) || norm(team).endsWith(norm(r.team)) || norm(r.team).endsWith(norm(team)));
  if (!table.shipped || !me) return null;
  const max = Math.max(...table.ratings.map((r) => r.rating)), min = Math.min(...table.ratings.map((r) => r.rating));
  return (
    <section className="gp-panel b4-elo" data-testid="tp-elo">
      <h3>Power rating <small className="gp-tier" data-testid="elo-est">est.</small><span className="pp-h3r">Informational only</span></h3>
      <p className="b4-elo-n"><strong>{me.rating}</strong><span>{ord(me.rank)} of {table.ratings.length}</span></p>
      <div className="b4-elo-bar" aria-hidden="true"><i style={{ left: `${((me.rating - min) / Math.max(1, max - min)) * 100}%` }} /></div>
      <p className="b4-note">{table.method}. {table.caveat}{table.asOf ? ` As of ${table.asOf}.` : ''}</p>
    </section>
  );
}

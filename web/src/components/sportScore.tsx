// Score modules for the game page Summary (basketball and football, batch 4), all drawn from the score track the BFF builds out of the play-by-play:
//  - LeadTracker: the margin over the game's clock (away above the line, home below), scrubbable, with the biggest leads, lead changes, ties,
//    time in the lead and the longest unanswered runs. Exact arithmetic on the points the feed reported: no model, no estimate.
//  - QuarterBars: points by period for each side with the margin of each, from the line score.
// HTML labels over plain SVG shapes (no SVG text), so the text floors hold on every viewport; Chromium 85 safe; no animation beyond a transform.
import { useMemo, useState } from 'react';
import { Focusable } from '../nav/spatial';
import { periodNoun } from '../../../shared/sports-b5';
import { leagueById } from '../../../shared/sports';
import { clockLabel, leadStats, marginPath, quarterRows, scoringRuns, trackEnd } from '../../../shared/score-track';
import type { GameDetail, SportSide } from '../../../shared/sports';
import { Badge } from '../pages/sportsHub';
import { pairColors } from '../pages/gameParts';
import '../styles/sports-b4.css';

const mmss = (secs: number): string => `${Math.floor(secs / 60)}:${String(Math.round(secs % 60)).padStart(2, '0')}`;
const W = 1000, H = 300;

export function Mod({ title, sub, id, label, children }: { title: string; sub?: string; id: string; label?: string; children: React.ReactNode }) {
  return (
    <section className="gm-panel b4-mod" data-testid={id} aria-label={label ?? title}>
      <h3 className="gm-h">{title}{sub && <small className="gp-tier">{sub}</small>}</h3>
      {children}
    </section>
  );
}

export function LeadTracker({ d }: { d: GameDetail }) {
  const tr = d.track!;
  const [away, home] = d.game.sides! as [SportSide, SportSide];
  const [ca, ch] = pairColors(away, home);
  const [sel, setSel] = useState<number | null>(null);
  const played = d.periods ? Math.max(1, d.periods.labels.length - 1) : undefined;
  const end = useMemo(() => trackEnd(tr, d.game.state, played), [tr, d.game.state, played]);
  const st = useMemo(() => leadStats(tr, end), [tr, end]);
  const runs = useMemo(() => scoringRuns(tr, 3), [tr]);
  const maxM = useMemo(() => Math.max(1, ...tr.steps.map((s) => Math.abs(s.a - s.h))), [tr]);
  const cap = Math.max(10, Math.ceil(maxM / 5) * 5);
  const path = useMemo(() => marginPath(tr, end, cap), [tr, end, cap]);
  const y = (v: number) => H / 2 - v * (H / 2);
  const line = path.map((p, i) => `${i ? 'L' : 'M'}${(p.x * W).toFixed(1)},${y(p.y).toFixed(1)}`).join(' ');
  // period boundaries and labels along the bottom
  const segs: { label: string; from: number; to: number }[] = [];
  for (let p = 1; ; p++) {
    const from = p <= tr.n ? (p - 1) * tr.per : tr.n * tr.per + (p - tr.n - 1) * tr.ot;
    if (from >= end - 1) break;
    const len = p <= tr.n ? tr.per : tr.ot;
    segs.push({ label: p <= tr.n ? (tr.n === 2 ? `H${p}` : `Q${p}`) : p - tr.n > 1 ? `OT${p - tr.n}` : 'OT', from, to: Math.min(from + len, end) });
  }
  const step = (dir: 1 | -1): boolean => {
    if (sel === null) { setSel(dir === 1 ? 0 : tr.steps.length - 1); return true; }
    const nx = sel + dir;
    if (nx < 0 || nx >= tr.steps.length) return false;
    setSel(nx);
    return true;
  };
  const near = (e: React.PointerEvent) => {
    const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
    const t = ((e.clientX - r.left) / Math.max(1, r.width)) * end;
    let best = 0;
    for (let i = 1; i < tr.steps.length; i++) if (Math.abs(tr.steps[i]!.e - t) < Math.abs(tr.steps[best]!.e - t)) best = i;
    setSel(best);
  };
  const cur = sel !== null ? tr.steps[sel] : undefined;
  const last = tr.steps[tr.steps.length - 1]!;
  const lead = (m: number) => (m === 0 ? 'Tied' : `${m > 0 ? away.short : home.short} +${Math.abs(m)}`);
  const total = Math.max(1, st.secs.away + st.secs.home + st.secs.tied);
  const label = `Score margin over the game. Biggest lead ${st.away ? `${away.short} +${st.away.pts}` : `${away.short} none`}, ${st.home ? `${home.short} +${st.home.pts}` : `${home.short} none`}. ${st.changes} lead changes, ${st.ties} ties.`;
  const sub = d.game.state === 'in' ? 'so far' : undefined;
  return (
    <Mod title="Lead tracker" sub={sub} id="mod-lead" label={label}>
      <Focusable as="div" className="b4-lead" testId="lead-chart" label={`${label} Left and right step through the scoring plays.`} onEnter={() => setSel(sel === null ? tr.steps.length - 1 : null)} onArrow={(dir) => (dir === 'left' ? !step(-1) : dir === 'right' ? !step(1) : true)} onPointerMove={near}>
        <span className="b4-lead-tag top"><Badge s={away} size={22} />{away.short}</span>
        <span className="b4-lead-tag bot"><Badge s={home} size={22} />{home.short}</span>
        <span className="b4-lead-axis top">+{cap}</span>
        <span className="b4-lead-axis bot">+{cap}</span>
        <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" className="b4-lead-svg" role="img" aria-label={label}>
          <defs>
            <clipPath id="b4-ld-top"><rect x="0" y="0" width={W} height={H / 2} /></clipPath>
            <clipPath id="b4-ld-bot"><rect x="0" y={H / 2} width={W} height={H / 2} /></clipPath>
          </defs>
          {segs.slice(1).map((s) => <line key={s.label} x1={(s.from / end) * W} x2={(s.from / end) * W} y1="0" y2={H} stroke="rgba(255,255,255,.14)" vectorEffect="non-scaling-stroke" />)}
          <path d={`${line} L${W},${H / 2} L0,${H / 2} Z`} fill={`#${ca}`} fillOpacity=".55" clipPath="url(#b4-ld-top)" data-testid="lead-fill-away" />
          <path d={`${line} L${W},${H / 2} L0,${H / 2} Z`} fill={`#${ch}`} fillOpacity=".55" clipPath="url(#b4-ld-bot)" data-testid="lead-fill-home" />
          <line x1="0" x2={W} y1={H / 2} y2={H / 2} stroke="rgba(255,255,255,.35)" strokeDasharray="6 6" vectorEffect="non-scaling-stroke" />
          <path d={line} fill="none" stroke="#fff" strokeWidth="2.5" strokeLinejoin="round" vectorEffect="non-scaling-stroke" data-testid="lead-line" />
          {cur && <line x1={(cur.e / end) * W} x2={(cur.e / end) * W} y1="0" y2={H} stroke="rgba(255,255,255,.6)" strokeWidth="1.5" vectorEffect="non-scaling-stroke" />}
        </svg>
        {cur && <i className="b4-lead-dot" style={{ left: `${(cur.e / end) * 100}%`, top: `${50 - ((cur.a - cur.h) / cap) * 50}%`, background: `#${cur.a > cur.h ? ca : cur.a < cur.h ? ch : 'ccc'}` }} />}
      </Focusable>
      <div className="b4-lead-periods" aria-hidden="true">
        {segs.map((s) => <span key={s.label} style={{ left: `${(s.from / end) * 100}%`, width: `${((s.to - s.from) / end) * 100}%` }}>{s.label}</span>)}
      </div>
      <p className="b4-read" data-testid="lead-read" aria-live="polite">
        {cur
          ? <><b>{clockLabel(tr, cur.e)}</b><span>{away.short} {cur.a} – {cur.h} {home.short}</span><em>{lead(cur.a - cur.h)}</em></>
          : <span>{d.game.state === 'post' ? 'Final' : 'Now'}: {away.short} {last.a} – {last.h} {home.short} · {lead(last.a - last.h)}. Step with ◀ ▶ through {tr.steps.length} scoring plays.</span>}
      </p>
      <div className="b4-tiles" data-testid="lead-tiles">
        <div className="b4-tile"><small>Biggest lead</small><p><b style={{ color: `#${ca}` }}>{away.short} {st.away ? `+${st.away.pts}` : '–'}</b>{st.away && <span>{clockLabel(tr, st.away.e)}</span>}</p><p><b style={{ color: `#${ch}` }}>{home.short} {st.home ? `+${st.home.pts}` : '–'}</b>{st.home && <span>{clockLabel(tr, st.home.e)}</span>}</p></div>
        <div className="b4-tile"><small>Lead changes</small><strong data-testid="lead-changes">{st.changes}</strong><span>{st.ties} {st.ties === 1 ? 'tie' : 'ties'}</span></div>
        <div className="b4-tile wide"><small>Time in the lead</small>
          <span className="b4-share" role="img" aria-label={`${away.short} ${mmss(st.secs.away)}, tied ${mmss(st.secs.tied)}, ${home.short} ${mmss(st.secs.home)}`}>
            <i style={{ width: `${(st.secs.away / total) * 100}%`, background: `#${ca}` }} /><i style={{ width: `${(st.secs.tied / total) * 100}%`, background: 'rgba(255,255,255,.28)' }} /><i style={{ width: `${(st.secs.home / total) * 100}%`, background: `#${ch}` }} />
          </span>
          <p className="b4-share-n"><b style={{ color: `#${ca}` }}>{away.short} {mmss(st.secs.away)}</b><span>tied {mmss(st.secs.tied)}</span><b style={{ color: `#${ch}` }}>{home.short} {mmss(st.secs.home)}</b></p>
        </div>
      </div>
      {runs.length > 0 && (
        <div className="b4-runs" data-testid="lead-runs">
          <h4 className="b4-sub">Biggest runs <small>points in a row, nothing back</small></h4>
          <ol>
            {runs.map((r, i) => (
              <Focusable key={i} as="li" className="b4-run" style={{ ['--tc' as string]: `#${r.side === 'away' ? ca : ch}` }} testId="lead-run" label={`${r.side === 'away' ? away.name : home.name} ${r.pts} to 0 run, ${clockLabel(tr, r.from)} to ${clockLabel(tr, r.to)}`}>
                <b>{r.pts}–0</b>
                <span className="b4-run-t"><Badge s={r.side === 'away' ? away : home} size={22} />{r.side === 'away' ? away.short : home.short}</span>
                <span className="b4-run-w">{clockLabel(tr, r.from)} to {clockLabel(tr, r.to)}</span>
              </Focusable>
            ))}
          </ol>
        </div>
      )}
    </Mod>
  );
}

export function QuarterBars({ d }: { d: GameDetail }) {
  const [away, home] = d.game.sides! as [SportSide, SportSide];
  const [ca, ch] = pairColors(away, home);
  const rows = useMemo(() => quarterRows(d.periods!), [d.periods]);
  if (rows.length < 2) return null;
  const max = Math.max(1, ...rows.map((r) => Math.max(r.away, r.home)));
  const wonA = rows.filter((r) => r.margin > 0).length, wonH = rows.filter((r) => r.margin < 0).length;
  const sport = leagueById(d.league)?.sport ?? '';
  const noun = periodNoun(sport);
  const word = (l: string) => (sport === 'baseball' ? `Inning ${l}` : sport === 'soccer' || sport === 'rugby' || sport === 'rugby-league' ? (l === 'ET' ? 'Extra time' : `${l} half`) : /^(Q|H|OT)/.test(l) ? l : `Period ${l}`);
  return (
    <Mod title={noun.title} sub={`${away.short} won ${wonA}, ${home.short} won ${wonH}`} id="mod-quarters" label={`Points by period: ${rows.map((r) => `${r.label} ${away.short} ${r.away}, ${home.short} ${r.home}`).join('; ')}`}>
      <div className="b4-qb-head"><span><Badge s={away} size={24} />{away.short}</span><span>{home.short}<Badge s={home} size={24} /></span></div>
      <ol className="b4-qb">
        {rows.map((r) => (
          <Focusable key={r.label} as="li" className="b4-qb-row" testId="quarter-row" label={`${word(r.label)}: ${away.short} ${r.away}, ${home.short} ${r.home}${r.margin ? `, ${r.margin > 0 ? away.short : home.short} by ${Math.abs(r.margin)}` : ', even'}`}>
            <b className={`b4-qb-v a${r.margin > 0 ? ' lead' : ''}`}>{r.away}</b>
            <span className="b4-qb-bars" aria-hidden="true">
              <span className="half a"><i style={{ width: `${(r.away / max) * 100}%`, background: `#${ca}`, opacity: r.margin < 0 ? 0.45 : 1 }} /></span>
              <span className="half h"><i style={{ width: `${(r.home / max) * 100}%`, background: `#${ch}`, opacity: r.margin > 0 ? 0.45 : 1 }} /></span>
            </span>
            <b className={`b4-qb-v h${r.margin < 0 ? ' lead' : ''}`}>{r.home}</b>
            <span className="b4-qb-l">{r.label}</span>
            <em className="b4-qb-m" style={r.margin ? { color: `#${r.margin > 0 ? ca : ch}` } : undefined}>{r.margin === 0 ? 'Even' : `${r.margin > 0 ? away.short : home.short} +${Math.abs(r.margin)}`}</em>
          </Focusable>
        ))}
      </ol>
    </Mod>
  );
}

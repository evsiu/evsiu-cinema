// The panels of the game page (round 43 redesign). Every panel gets exactly the data it draws and nothing is invented: a panel
// whose data is absent is simply not rendered by GamePage. Spoiler rules live in GamePage (it never renders a panel that would
// leak the result while scores are hidden); nothing here decides what to hide.
// TV WebView (Chromium 85) rules: no aspect-ratio / :has / color-mix / container queries; colours are computed here as rgba().
import { useEffect, useState } from 'react';
import { RowLink } from '../components/RowLink';
import { imgUrl } from '../components/imgUrl';
import { usePortrait } from '../components/portrait';
import { ago, fmtLine, fmtMoney, isStale, pct as pctText } from '../../../shared/odds';
import { useNavigate } from 'react-router-dom';
import { Focusable, FocusSection } from '../nav/spatial';
import { Badge } from './sportsHub';
import { playerPath } from './PlayerPage';
import { boxColumns, layoutStats, stepPath } from '../../../shared/sports-game-ui';
import { leagueById, type BoxGroup, type GameDetail, type LeaderPair, type Matchup, type Performer, type SportSide, type TimelineItem, type WinProbMark } from '../../../shared/sports';
import { fadeSwap } from '../nav/pageFade';

// ---------- colour helpers ----------
const rgbOf = (hex: string): [number, number, number] => [0, 2, 4].map((i) => parseInt(hex.slice(i, i + 2), 16) || 0) as [number, number, number];
export const rgba = (hex: string, a: number) => {
  const [r, g, b] = rgbOf(hex);
  return `rgba(${r},${g},${b},${a})`;
};
const lum = (hex: string) => {
  const [r, g, b] = rgbOf(hex).map((v) => v / 255);
  return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
};
const mixWhite = (hex: string, t: number) => rgbOf(hex).map((v) => Math.round(v + (255 - v) * t).toString(16).padStart(2, '0')).join('');
/** a team colour that can be seen on the dark page: near-black colours are lifted */
export const teamHex = (s: SportSide, fallback: string): string => {
  const c = s.color && /^[0-9a-f]{6}$/i.test(s.color) ? s.color.toLowerCase() : fallback;
  return lum(c) < 0.08 ? mixWhite(c, 0.6) : lum(c) < 0.16 ? mixWhite(c, 0.4) : lum(c) < 0.24 ? mixWhite(c, 0.18) : c;
};
/** the two colours of a game; if they are nearly the same the home side takes a contrasting one */
export function pairColors(away: SportSide, home: SportSide): [string, string] {
  const a = teamHex(away, '3a6fb0');
  let h = teamHex(home, 'b04a5a');
  const [ar, ag, ab] = rgbOf(a);
  const [hr, hg, hb] = rgbOf(h);
  if (Math.hypot(ar - hr, ag - hg, ab - hb) < 70) h = a === 'e8a33d' ? '4aa3ff' : 'e8a33d';
  return [a, h];
}

export const nick = (n: string) => n.trim().split(/\s+/).slice(-1)[0] ?? n;

/** a clock that re-renders every `ms` (the pre-game countdown) */
export function useNow(ms: number, on = true): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!on) return;
    const t = setInterval(() => setNow(Date.now()), ms);
    return () => clearInterval(t);
  }, [ms, on]);
  return now;
}

export const startWord = (sport: string) => (sport === 'basketball' ? 'Tip-off' : sport === 'hockey' ? 'Puck drop' : sport === 'baseball' ? 'First pitch' : 'Kick-off');

export function countdown(startIso: string, now: number): { big: string; small: string } {
  const ms = Date.parse(startIso) - now;
  if (!Number.isFinite(ms)) return { big: '', small: '' };
  if (ms <= 0) return { big: 'Starting', small: 'any moment' };
  const m = Math.floor(ms / 60_000);
  const d = Math.floor(m / 1440);
  const h = Math.floor((m % 1440) / 60);
  if (d >= 2) return { big: `${d} days`, small: 'to go' };
  if (d >= 1) return { big: `${d}d ${h}h`, small: 'to go' };
  if (h >= 1) return { big: `${h}h ${String(m % 60).padStart(2, '0')}m`, small: 'to go' };
  return { big: `${Math.max(1, m)} min`, small: 'to go' };
}

/** "Q2", "P3", "1st half" … for the period number the feed gives */
export function periodName(sport: string, p?: string): string {
  if (!p) return '';
  const n = Number(p);
  if (sport === 'soccer') return n === 1 ? '1st half' : n === 2 ? '2nd half' : 'Extra time';
  if (sport === 'baseball') return `Inning ${p}`;
  if (sport === 'hockey') return n <= 3 ? `Period ${p}` : n === 4 ? 'Overtime' : 'Shootout';
  return n <= 4 ? `Q${p}` : `OT${n > 5 ? n - 4 : ''}`;
}

// ---------- mirrored team-stat bars ----------
export function MirrorBars({ d, limit, id = 'teamstats' }: { d: GameDetail; limit?: number; id?: string }) {
  const [away, home] = d.game.sides!;
  const ca = teamHex(away, '3a6fb0');
  const [, ch] = pairColors(away, home);
  // the sport's own stats first and in its own order; possession is one split bar, percentages are scaled to 100 (shared/sports-ui layoutStats)
  const sport = leagueById(d.league)?.sport ?? '';
  const rows = layoutStats(sport, d.stats!, limit ?? 10);
  return (
    <section className="gm-panel" data-testid={id}>
      <h3 className="gm-h">{d.statsLabel ?? 'Team stats'}</h3>
      <div className="gm-mb-head"><span><Badge s={away} size={26} />{away.name}</span><span>{home.name}<Badge s={home} size={26} /></span></div>
      <div className="gm-mb">
        {rows.map((r) => {
          const s = r.pair;
          const lead = r.a === r.h ? undefined : (r.a < r.h) === r.lowerBetter ? 'away' : 'home';
          return (
            <Focusable as="div" key={s.label} className={`gm-mb-row k-${r.kind}`} testId={`stat-${s.label}`} label={`${s.label}: ${away.short} ${s.away}, ${home.short} ${s.home}`}>
              <b className={`gm-mb-v a${lead === 'away' ? ' lead' : ''}`} style={lead === 'away' ? { color: `#${ca}` } : undefined}>{s.away}</b>
              <span className="gm-mb-l">{s.label}</span>
              <b className={`gm-mb-v h${lead === 'home' ? ' lead' : ''}`} style={lead === 'home' ? { color: `#${ch}` } : undefined}>{s.home}</b>
              {r.kind === 'split' ? (
                <span className="gm-mb-split" aria-hidden="true" data-testid="stat-split"><i style={{ width: `${r.af * 100}%`, background: `#${ca}` }} /><i style={{ width: `${r.hf * 100}%`, background: `#${ch}` }} /></span>
              ) : (
                <span className="gm-mb-bars" aria-hidden="true">
                  <span className="gm-mb-half a"><i style={{ width: `${r.af * 100}%`, background: `#${ca}`, opacity: lead === 'home' ? 0.45 : 1 }} /></span>
                  <span className="gm-mb-half h"><i style={{ width: `${r.hf * 100}%`, background: `#${ch}`, opacity: lead === 'away' ? 0.45 : 1 }} /></span>
                </span>
              )}
            </Focusable>
          );
        })}
      </div>
    </section>
  );
}

// ---------- top performers as cutout cards ----------
function Cutout({ p, color, label, sport, leagueId }: { p: Performer; color: string; label: string; sport?: string; leagueId: string }) {
  const nav = useNavigate();
  const [bad, setBad] = useState(false);
  const shot = usePortrait(p.headshot, 200, 'cutout');
  const init = p.name.split(' ').map((w) => w[0]).slice(0, 2).join('');
  return (
    <Focusable as="div" className="gm-pf" style={{ background: `linear-gradient(120deg, ${rgba(color, 0.9)} 0%, ${rgba(color, 0.38)} 62%, rgba(255,255,255,.05) 100%)` }} onEnter={() => p.athleteId && nav(playerPath(leagueId, p.athleteId))} testId={`perf-${p.athleteId ?? p.name}`} label={`${p.name}, ${label}: ${p.line}. Player page`}>
      <div className={`gm-pf-txt${shot && !bad ? '' : ' has-ph'}`}>
        <small>{[p.pos, sport].filter(Boolean).join(' · ')}</small>
        <b>{p.short ?? p.name}</b>
        <span className="gm-pf-line">{p.line}</span>
      </div>
      {imgUrl(shot) && !bad ? <img className="gm-pf-img" src={imgUrl(shot)} alt="" loading="lazy" decoding="async" onError={() => setBad(true)} /> : <span className="gm-pf-ph" aria-hidden="true">{init}</span>}
    </Focusable>
  );
}

export function Performers({ d, expanded, onMore, collapsedTo = 3 }: { d: GameDetail; expanded: boolean; onMore: () => void; collapsedTo?: number }) {
  const [away, home] = d.game.sides!;
  const [ca, ch] = pairColors(away, home);
  const all = d.leaders!;
  const list = expanded ? all : all.slice(0, collapsedTo);
  const empty = <div className="gm-pf empty" aria-hidden="true">–</div>;
  return (
    <section className="gm-panel" data-testid="leaders">
      <h3 className="gm-h">{d.game.state === 'pre' ? 'Players to watch' : 'Top performers'}</h3>
      <div className="gm-pf-head"><span><Badge s={away} size={26} />{away.short}</span><span>{home.short}<Badge s={home} size={26} /></span></div>
      {list.map((l: LeaderPair) => (
        <div key={l.label} className="gm-pf-set">
          <em>{l.label}</em>
          <div className="gm-pf-pair">
            {l.away ? <Cutout p={l.away} color={ca} label={l.label} leagueId={d.league} /> : empty}
            {l.home ? <Cutout p={l.home} color={ch} label={l.label} leagueId={d.league} /> : empty}
          </div>
        </div>
      ))}
      {all.length > collapsedTo && (
        <Focusable className="chip sm gm-more" onEnter={onMore} testId="leaders-more" selected={expanded}>{expanded ? 'Fewer' : `All ${all.length} categories`}</Focusable>
      )}
    </section>
  );
}

// ---------- line score ----------
export function Linescore({ d }: { d: GameDetail }) {
  const p = d.periods!;
  const [away, home] = d.game.sides!;
  const [ca, ch] = pairColors(away, home);
  const n = p.labels.length;
  const num = (s: string) => Number(s) || 0;
  return (
    <section className="gm-panel" data-testid="linescore">
      <h3 className="gm-h">Line score</h3>
      <div className="gm-ls-wrap">
        <div className="gm-ls" style={{ ['--n' as string]: n }}>
          <span />
          {p.labels.map((l, i) => <b key={l} className={i === n - 1 ? 'tot' : ''}>{l}</b>)}
          {p.rows.map((r, ri) => {
            const col = ri === 0 ? ca : ch;
            return (
              <div key={r.side.name} className="gm-ls-row">
                <span className="gm-ls-team" style={{ borderColor: `#${col}` }}><Badge s={r.side} size={30} />{r.side.short}</span>
                {r.scores.map((s, i) => {
                  const other = p.rows[1 - ri]!.scores[i] ?? '0';
                  return <span key={i} className={num(s) > num(other) ? 'win' : ''}>{s}</span>;
                })}
                <strong className="tot">{r.total}</strong>
              </div>
            );
          })}
        </div>
      </div>
    </section>
  );
}

// ---------- win probability with scoring markers and a scrub ----------
const pct = (x: number) => Math.round(x * 100);

export function WinProbChart({ d }: { d: GameDetail }) {
  const pts = d.winProb!;
  const marks: WinProbMark[] = d.winProbMarks ?? [];
  const [away, home] = d.game.sides!;
  const [ca, ch] = pairColors(away, home);
  const [sel, setSel] = useState<number | null>(null);
  const W = 1000, H = 300;
  const x = (f: number) => f * W;
  const y = (p: number) => (1 - p) * H;
  const line = stepPath(pts, W, H);
  const last = pts[pts.length - 1]!;
  const many = marks.length > 30;
  const m = sel !== null ? marks[sel] : undefined;
  const sport = leagueById(d.league)?.sport ?? '';
  const per = (p?: string) => periodName(sport, p);
  const step = (dir: 1 | -1): boolean => {
    if (!marks.length) return false;
    if (sel === null) { setSel(dir === 1 ? 0 : marks.length - 1); return true; }
    const nx = sel + dir;
    if (nx < 0 || nx >= marks.length) return false;
    setSel(nx);
    return true;
  };
  const near = (e: React.PointerEvent) => {
    if (!marks.length) return;
    const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
    const f = (e.clientX - r.left) / Math.max(1, r.width);
    let best = 0;
    for (let i = 1; i < marks.length; i++) if (Math.abs(marks[i]!.at - f) < Math.abs(marks[best]!.at - f)) best = i;
    setSel(best);
  };
  const lead = m ? (m.wp >= 0.5 ? { s: home, p: m.wp } : { s: away, p: 1 - m.wp }) : last >= 0.5 ? { s: home, p: last } : { s: away, p: 1 - last };
  return (
    <section className="gm-panel" data-testid="winprob">
      <h3 className="gm-h">Win probability{marks.length ? <small>{many ? 'Dots are scoring plays' : 'Tap a dot or step with ◀ ▶'}</small> : null}</h3>
      <Focusable as="div" className="gm-wp" testId="winprob-chart" label="Win probability chart. Left and right step through the scoring plays." onEnter={() => setSel(sel === null && marks.length ? marks.length - 1 : null)} onArrow={(dir) => (dir === 'left' ? !step(-1) : dir === 'right' ? !step(1) : true)} onPointerMove={near}>
        <span className="gm-wp-tag top"><Badge s={home} size={22} />{home.short}</span>
        <span className="gm-wp-tag bot"><Badge s={away} size={22} />{away.short}</span>
        <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" role="img" aria-label={`Home win probability, ending at ${pct(last)} percent for ${home.short}`} className="gm-wp-svg">
          <defs>
            <linearGradient id="gwp-h" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stopColor={`#${ch}`} stopOpacity=".6" /><stop offset="1" stopColor={`#${ch}`} stopOpacity="0" /></linearGradient>
            <linearGradient id="gwp-a" x1="0" y1="1" x2="0" y2="0"><stop offset="0" stopColor={`#${ca}`} stopOpacity=".6" /><stop offset="1" stopColor={`#${ca}`} stopOpacity="0" /></linearGradient>
            <clipPath id="gwp-top"><rect x="0" y="0" width={W} height={H / 2} /></clipPath>
            <clipPath id="gwp-bot"><rect x="0" y={H / 2} width={W} height={H / 2} /></clipPath>
          </defs>
          {[0.25, 0.75].map((g) => <line key={g} x1="0" x2={W} y1={y(g)} y2={y(g)} stroke="rgba(255,255,255,.07)" vectorEffect="non-scaling-stroke" />)}
          <path d={`${line} L${W},${H / 2} L0,${H / 2} Z`} fill="url(#gwp-h)" clipPath="url(#gwp-top)" />
          <path d={`${line} L${W},${H / 2} L0,${H / 2} Z`} fill="url(#gwp-a)" clipPath="url(#gwp-bot)" />
          <line x1="0" x2={W} y1={H / 2} y2={H / 2} stroke="rgba(255,255,255,.3)" strokeDasharray="6 6" vectorEffect="non-scaling-stroke" />
          <path d={line} fill="none" stroke="#fff" strokeWidth="2.5" strokeLinejoin="round" vectorEffect="non-scaling-stroke" />
          {m && <line x1={x(m.at)} x2={x(m.at)} y1="0" y2={H} stroke="rgba(255,255,255,.55)" strokeWidth="1.5" vectorEffect="non-scaling-stroke" />}
        </svg>
        {/* the dots are HTML, not SVG: the chart stretches to any width and a stretched SVG circle would be an ellipse */}
        {marks.map((k, i) => (
          <i key={i} className={`gm-wp-dot${i === sel ? ' on' : ''}${many ? ' sm' : ''}`} style={{ left: `${k.at * 100}%`, top: `${(1 - k.wp) * 100}%`, background: `#${k.side === 'home' ? ch : k.side === 'away' ? ca : 'ccc'}` }} />
        ))}
        {!marks.length && <i className="gm-wp-dot on end" style={{ left: '100%', top: `${(1 - last) * 100}%`, background: '#fff' }} />}
      </Focusable>
      <div className="gm-wp-read" data-testid="winprob-read" aria-live="polite">
        {m ? (
          <>
            <span className="gm-wp-when">{[per(m.period), m.clock].filter(Boolean).join(' · ')}</span>
            <span className="gm-wp-score">{m.score ? `${away.short} ${m.score.replace('–', ` – `)} ${home.short}` : ''}</span>
            <span className="gm-wp-text" style={{ borderColor: `#${m.side === 'home' ? ch : ca}` }}>{m.text}</span>
            <span className="gm-wp-lead"><b>{pct(lead.p)}%</b> {lead.s.short}</span>
          </>
        ) : (
          <>
            <span className="gm-wp-text plain">{d.game.state === 'post' ? 'Final' : 'Now'}: {lead.s.name} {pct(lead.p)}%</span>
          </>
        )}
      </div>
      {marks.length > 0 && (
        <FocusSection focusKey="GM-wp-steps" className="gm-wp-steps" row>
          <Focusable className="chip sm" onEnter={() => step(-1)} testId="winprob-prev" label="Previous scoring play">{'‹'} Previous</Focusable>
          <Focusable className="chip sm" onEnter={() => step(1)} testId="winprob-next" label="Next scoring play">Next {'›'}</Focusable>
          <span className="gm-wp-n">{sel !== null ? `${sel + 1} of ${marks.length}` : `${marks.length} scoring plays`}</span>
        </FocusSection>
      )}
    </section>
  );
}

// ---------- pre-game matchup: market strip + chance bar (opt-in), form, series ----------
/** Market strip + chance bar (Option A of the odds board). Informational only: no links, no "picks". Rendered only when the profile switched it on
 *  (Settings → Sports), never on a kids profile, never while scores are hidden; the BFF does not even send the numbers otherwise. */
export function MarketStrip({ d, now, showOdds, showProb }: { d: GameDetail; now: number; showOdds: boolean; showProb: boolean }) {
  const o = showOdds ? d.odds : undefined;
  const pred = showProb ? d.winProbSeries?.predictor : undefined;
  const [away, home] = d.game.sides!;
  const [ca, ch] = pairColors(away, home);
  // the bar is the market's chance (vig removed) when the odds are on, else the ESPN predictor when win probability is on
  const chance = o?.fair ? { away: o.fair.away, home: o.fair.home, label: 'Market-implied chance' } : pred ? { away: pred.away, home: pred.home, label: 'ESPN matchup predictor' } : undefined;
  if (!o && !chance) return null;
  const asOf = o?.asOf ?? d.winProbSeries?.asOf ?? now;
  const stale = isStale(asOf, now);
  return (
    <div className="mk" data-testid="market-strip">
      <div className="mk-head">
        <span className="mk-label">{o ? 'Market' : 'Win probability'}</span>
        <span className="mk-info" data-testid="market-informational">Informational only</span>
      </div>
      {chance && (
        <div className="mk-chance" data-testid="market-chance">
          <div className="mk-names"><span>{away.short}</span><small>{chance.label}</small><span>{home.short}</span></div>
          <div className="mk-nums"><b style={{ color: `#${ca}` }}>{pct2(chance.away)}</b><b style={{ color: `#${ch}` }}>{pct2(chance.home)}</b></div>
          <div className="mk-bar" role="img" aria-label={`${away.short} ${pct2(chance.away)}, ${home.short} ${pct2(chance.home)}`}>
            <i style={{ width: `${chance.away * 100}%`, background: `#${ca}` }} /><i style={{ width: `${chance.home * 100}%`, background: `#${ch}` }} />
          </div>
        </div>
      )}
      {o && (o.spread || o.total || o.moneyline) && (
        <table className="mk-tbl" data-testid="market-table">
          <thead><tr><th /><th>Spread</th><th>Total</th><th>ML</th></tr></thead>
          <tbody>
            {([['away', away], ['home', home]] as const).map(([k, s]) => (
              <tr key={k}>
                <td>{s.short}</td>
                <td>{o.spread ? fmtLine(k === 'home' ? o.spread.line : -o.spread.line) : '–'}</td>
                <td>{o.total ? `${k === 'away' ? 'O' : 'U'} ${o.total.line}` : '–'}</td>
                <td>{o.moneyline ? fmtMoney(o.moneyline[k]) : '–'}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {o?.movement && (o.movement.spread || o.movement.total) && (
        <p className="mk-move" data-testid="market-movement">Line moved{o.movement.spread ? `: spread ${fmtLine(o.movement.spread.open)} to ${fmtLine(o.movement.spread.now)}` : ''}{o.movement.total ? `${o.movement.spread ? ', ' : ': '}total ${o.movement.total.open} to ${o.movement.total.now}` : ''}.</p>
      )}
      <p className="mk-foot">
        {o?.vig != null ? `Vig removed (${(o.vig * 100).toFixed(1)}%). ` : ''}{o?.provider ? `${o.provider}. ` : ''}
        <span className={stale ? 'mk-stale' : undefined} data-testid="market-asof">{stale ? `Stale: updated ${ago(asOf, now)}` : `Updated ${ago(asOf, now)}`}</span>
      </p>
    </div>
  );
}
const pct2 = (p: number) => pctText(p);

export function MatchupPanel({ d, hide, showOdds, showProb }: { d: GameDetail; hide: boolean; showOdds: boolean; showProb: boolean }) {
  const m: Matchup = d.matchup ?? {};
  const [away, home] = d.game.sides!;
  const pre = d.game.state === 'pre';
  const now = useNow(60_000);
  return (
    <section className="gm-panel" data-testid="matchup">
      <h3 className="gm-h">{pre ? 'Matchup' : 'Before the game'}</h3>
      <MarketStrip d={d} now={now} showOdds={showOdds} showProb={showProb} />
      {/* the last five of a finished game can hold the game itself */}
      {m.form && !(hide && d.game.state === 'post') && (
        <div className="gm-form" data-testid="matchup-form">
          <em>Last five</em>
          {([['away', away], ['home', home]] as const).map(([k, s]) => (
            <div key={k}><span><Badge s={s} size={26} />{s.short}</span><span className="gm-dots" aria-label={`Last five: ${m.form![k].join(' ')}`}>{m.form![k].map((r, i) => <i key={i} className={`r-${r}`}>{r}</i>)}</span></div>
          ))}
        </div>
      )}
      {m.series && !hide && (
        <div className="gm-series">
          <em>Head to head</em>
          <b>{m.series.summary}</b>
          {m.series.games.map((g, i) => <span key={i}><i>{g.date}</i>{g.text}</span>)}
        </div>
      )}
    </section>
  );
}

// ---------- plays ----------
const ICON: Record<string, string> = { goal: '⚽', yellow: '🟨', red: '🟥', sub: '⇄', TD: '🏈', FG: '🥅' };
const PAGE = 30;

export function PlaysPanel({ d, kind, onlyScoring }: { d: GameDetail; kind: string; onlyScoring?: boolean }) {
  const [away, home] = d.game.sides!;
  const [ca, ch] = pairColors(away, home);
  const hasAll = !!d.allPlays?.length;
  const [mode, setMode] = useState<'scoring' | 'all'>('scoring');
  const [shown, setShown] = useState(PAGE);
  const scoring = d.timeline ?? (d.allPlays ?? []).filter((p) => p.scoring);
  const items: TimelineItem[] = mode === 'all' && d.allPlays ? [...d.allPlays].reverse() : scoring;
  const part = items.slice(0, shown);
  let last = '';
  const pre = d.game.state === 'pre';
  return (
    <section className="gm-panel" data-testid="timeline">
      <h3 className="gm-h">{pre ? 'Timeline' : mode === 'all' ? 'All plays, newest first' : 'Scoring & key moments'}</h3>
      {hasAll && !onlyScoring && (
        <FocusSection focusKey="GM-play-filter" className="gm-seg" row>
          {([['scoring', 'Scoring'], ['all', 'All plays']] as const).map(([id, label]) => (
            <Focusable key={id} className={`chip sm${mode === id ? ' on' : ''}`} selected={mode === id} onEnter={() => fadeSwap(() => { setMode(id); setShown(PAGE); })} testId={`plays-${id}`}>{label}</Focusable>
          ))}
        </FocusSection>
      )}
      <ol className="gm-tl">
        {part.map((t) => {
          const head = t.period && t.period !== last ? ((last = t.period), periodName(kind, t.period)) : null;
          const side = t.side === 'away' ? away : t.side === 'home' ? home : undefined;
          const c = t.side === 'away' ? ca : t.side === 'home' ? ch : undefined;
          return (
            <li key={t.id} className="gm-li">
              {head && <div className="gm-period">{head}</div>}
              <Focusable as="div" className={`gm-ev${t.scoring ? ' score' : ''}`} style={c ? { ['--tc' as string]: `#${c}` } : undefined} label={`${t.clock} ${t.text}`}>
                <span className="gm-clock">{t.clock}</span>
                <span className="gm-mark" style={c ? { background: `#${c}` } : undefined}>{ICON[t.kind ?? ''] ?? ''}</span>
                <span className="gm-text">{t.text}{side ? <small> {side.short}</small> : null}</span>
                {t.score && <b className="gm-sc">{t.score}</b>}
              </Focusable>
            </li>
          );
        })}
      </ol>
      {items.length > shown && <Focusable className="chip sm gm-more" onEnter={() => setShown(shown + PAGE)} testId="plays-more">Show {Math.min(PAGE, items.length - shown)} more</Focusable>}
    </section>
  );
}

/** the latest few scoring plays (Overview) */
export function KeyPlays({ d, kind, n = 5, onAll }: { d: GameDetail; kind: string; n?: number; onAll?: () => void }) {
  const [away, home] = d.game.sides!;
  const [ca, ch] = pairColors(away, home);
  const items = (d.timeline ?? []).slice(-n).reverse();
  return (
    <section className="gm-panel" data-testid="keyplays">
      <h3 className="gm-h">{d.game.state === 'in' ? 'Latest scoring' : 'Scoring summary'}</h3>
      <ol className="gm-tl">
        {items.map((t) => (
          <li key={t.id} className="gm-li">
            <Focusable as="div" className="gm-ev score" style={{ ['--tc' as string]: `#${t.side === 'home' ? ch : ca}` }} label={`${t.clock} ${t.text}`}>
              <span className="gm-clock">{[periodName(kind, t.period).replace('Period ', 'P').replace(' half', ''), t.clock].filter(Boolean).join(' ')}</span>
              <span className="gm-mark" style={{ background: `#${t.side === 'home' ? ch : ca}` }}>{ICON[t.kind ?? ''] ?? ''}</span>
              <span className="gm-text">{t.text}</span>
              {t.score && <b className="gm-sc">{t.score}</b>}
            </Focusable>
          </li>
        ))}
      </ol>
      {onAll && <Focusable className="chip sm gm-more" onEnter={onAll} testId="keyplays-all">All plays</Focusable>}
    </section>
  );
}

// ---------- box score: sticky first column ----------
export function BoxScore({ d }: { d: GameDetail }) {
  const [t, setT] = useState(0);
  const team = d.boxscore![Math.min(t, d.boxscore!.length - 1)]!;
  const [away, home] = d.game.sides!;
  const [ca, ch] = pairColors(away, home);
  return (
    <section className="gm-panel" data-testid="boxscore">
      <h3 className="gm-h">Box score</h3>
      <FocusSection focusKey="GP-box-tabs" className="gm-seg" row>
        {d.boxscore!.map((b, i) => (
          <Focusable key={b.team.name} className={`chip sm${i === t ? ' on' : ''}`} style={i === t ? { boxShadow: `inset 0 -3px 0 #${b.team.name === away.name ? ca : ch}` } : undefined} onEnter={() => setT(i)} testId={`box-${i}`} selected={i === t}>
            <Badge s={b.team} size={22} /> {b.team.short}
          </Focusable>
        ))}
      </FocusSection>
      {team.groups.map((g: BoxGroup) => {
        const keep = boxColumns(g.columns);
        const pick = <T,>(a: T[]) => keep.map((i) => a[i] as T);
        return (
          <div key={g.label} className="gm-bx-scroll">
            <div className="gm-bx" style={{ ['--c' as string]: keep.length }}>
              <div className="gm-bx-row head"><span>{g.label}</span>{pick(g.columns).map((c) => <b key={c}>{c}</b>)}</div>
              {g.rows.map((r) => (
                <div key={r.name} className="gm-bx-row">
                  <span><RowLink to={r.athleteId && playerPath(d.league, r.athleteId)} testId={`box-player-${r.athleteId ?? r.name}`} label={`${r.name} player page`}>{r.name}</RowLink>{r.pos && <small>{r.pos}</small>}</span>
                  {pick(r.values).map((v, i) => <em key={i}>{v}</em>)}
                </div>
              ))}
              {g.totals && <div className="gm-bx-row tot"><span>Totals</span>{pick(g.totals).map((v, i) => <em key={i}>{v}</em>)}</div>}
            </div>
          </div>
        );
      })}
    </section>
  );
}

// ---------- live now: the last play and the situation ----------
export function LiveNow({ d }: { d: GameDetail }) {
  const lv = d.live!;
  const [away, home] = d.game.sides!;
  const [ca, ch] = pairColors(away, home);
  const lp = lv.lastPlay;
  const c = lp?.side === 'home' ? ch : lp?.side === 'away' ? ca : undefined;
  const side = lp?.side === 'home' ? home : lp?.side === 'away' ? away : undefined;
  return (
    <section className="gm-panel gm-livenow" data-testid="live-now">
      <h3 className="gm-h"><i className="gm-pulse" />Live now</h3>
      {lv.situation && <div className="gm-sit">{lv.situation.map((s) => <span key={s}>{s}</span>)}</div>}
      {lp && (
        <p className="gm-last" style={c ? { borderColor: `#${c}` } : undefined}>
          <small>Last play{lp.clock ? ` · ${lp.clock}` : ''}{side ? ` · ${side.short}` : ''}</small>
          {lp.text}
        </p>
      )}
    </section>
  );
}

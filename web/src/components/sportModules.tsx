// The per-sport centrepiece of the game page's Summary tab, hand-drawn SVG / CSS: the baseball diamond with the count, the hockey
// shots-on-goal by period and rink, the soccer shot map with a shots-per-quarter-hour strip, the football drive chart. Each takes the
// GameDetail and draws only what the feed gave: a module without its data returns null (the page never shows an empty frame).
// Spoiler rules live in GamePage; Chromium 85 safe (no aspect-ratio / :has / color-mix), transform + opacity animation only.
import { memo } from 'react';
import { Focusable, FocusSection } from '../nav/spatial';
import { isTvLayout } from '../app/layout';
import type { GameDetail, SportSide } from '../../../shared/sports';
import { driveBar, driveTally, driveX, pitchPos, shotBins, shotTally, sogByPeriod } from '../../../shared/sports-game-ui';
import { pairColors } from '../pages/gameParts';
import { useSvgUnit } from './useSvgUnit';
import { Rink, venueDot, venuePos, venueViewBox } from './venueSurfaces';

function Mod({ title, sub, id, label, children }: { title: string; sub?: string; id: string; label: string; children: React.ReactNode }) {
  return (
    <Focusable as="div" className="gm-panel sm-mod" testId={id} label={label}>
      <h3 className="gm-h">{title}{sub && <small className="gp-tier">{sub}</small>}</h3>
      {children}
    </Focusable>
  );
}

const sides = (d: GameDetail): [SportSide, SportSide] | undefined => d.game.sides;
const cols = (d: GameDetail): [string, string] => { const s = sides(d)!; const [a, h] = pairColors(s[0], s[1]); return [`#${a}`, `#${h}`]; };

// ---------- baseball ----------
const BASE_AT: [number, number][] = [[168, 120], [120, 72], [72, 120]];
/** the diamond: the three bases lit when a runner is on, the count as lamps, the batter and pitcher by name */
function BaseballModuleBase({ d }: { d: GameDetail }) {
  const b = d.bases;
  const s = sides(d);
  if (!b || !s || d.game.state !== 'in') return null;
  const lamps = (n: number, total: number, tone: string) => Array.from({ length: total }, (_, i) => <i key={i} className={`sm-lamp ${tone}${i < n ? ' on' : ''}`} />);
  const runners = BASE_AT.map((_, i) => b.bases[i]).filter(Boolean).length;
  const batting = b.side ? s[b.side === 'away' ? 0 : 1] : undefined;
  const label = `${b.balls}-${b.strikes} count, ${b.outs} out${b.outs === 1 ? '' : 's'}, ${runners ? `runners on ${(['first', 'second', 'third'] as const).filter((_, i) => b.bases[i]).join(', ')}` : 'bases empty'}`;
  return (
    <Mod title="At bat" sub={batting ? `${batting.short} batting` : undefined} id="mod-baseball" label={label}>
      <div className="sm-bb">
        <svg viewBox="0 0 240 190" role="img" aria-label={label} className="sm-diamond">
          <path d="M120 172 L200 100 A108 108 0 0 0 40 100 Z" fill="rgba(46,120,80,.22)" />
          <polygon points="120,172 168,120 120,72 72,120" fill="rgba(160,110,60,.28)" stroke="rgba(255,255,255,.32)" strokeWidth="2" />
          <line x1="120" y1="172" x2="200" y2="92" stroke="rgba(255,255,255,.2)" strokeWidth="1.5" />
          <line x1="120" y1="172" x2="40" y2="92" stroke="rgba(255,255,255,.2)" strokeWidth="1.5" />
          <circle cx="120" cy="124" r="6" fill="rgba(255,255,255,.35)" />
          {BASE_AT.map(([x, y], i) => (
            <rect key={i} data-testid={`base-${i + 1}`} data-on={b.bases[i] ? '1' : '0'} x={x - 11} y={y - 11} width="22" height="22" transform={`rotate(45 ${x} ${y})`} fill={b.bases[i] ? '#ffd166' : 'rgba(255,255,255,.14)'} stroke={b.bases[i] ? '#fff' : 'rgba(255,255,255,.45)'} strokeWidth="2" />
          ))}
          <polygon points="120,164 128,172 128,178 112,178 112,172" fill="#fff" />
        </svg>
        <div className="sm-count">
          <div><span>Balls</span><span className="sm-lamps">{lamps(b.balls, 3, 'ball')}</span></div>
          <div><span>Strikes</span><span className="sm-lamps">{lamps(b.strikes, 2, 'strike')}</span></div>
          <div><span>Outs</span><span className="sm-lamps">{lamps(b.outs, 3, 'out')}</span></div>
          {b.batter && <p><small>At bat</small><b>{b.batter}</b></p>}
          {b.pitcher && <p><small>Pitching</small><b>{b.pitcher}</b></p>}
        </div>
      </div>
    </Mod>
  );
}

// ---------- hockey ----------
function HockeyModuleBase({ d }: { d: GameDetail }) {
  const sogSvg = useSvgUnit<SVGSVGElement>(); // before the early returns: hooks keep their order
  const s = sides(d);
  if (!d.shots || d.shots.kind !== 'hockey' || !s) return null;
  const sog = sogByPeriod(d.shots.points);
  if (!sog) return null;
  const [ca, ch] = cols(d);
  const max = Math.max(1, ...sog.away, ...sog.home);
  const tot = (a: number[]) => a.reduce((x, y) => x + y, 0);
  const W = 100 / sog.labels.length;
  const dot = venueDot('hockey');
  const label = `Shots on goal by period: ${s[0].short} ${sog.away.join(', ')}; ${s[1].short} ${sog.home.join(', ')}`;
  return (
    <Mod title="Shots on goal" sub="by period" id="mod-hockey" label={label}>
      <div className="sm-hk">
        <div className="sm-sog">
          <svg ref={sogSvg.ref} viewBox="0 0 100 62" preserveAspectRatio="xMidYMid meet" role="img" aria-label={label}>
            <line x1="0" y1="48" x2="100" y2="48" stroke="rgba(255,255,255,.25)" strokeWidth=".6" />
            {sog.labels.map((l, i) => {
              const x0 = i * W + W * 0.16, bw = W * 0.3;
              const ha = (sog.away[i]! / max) * 38, hh = (sog.home[i]! / max) * 38;
              return (
                <g key={l}>
                  <rect data-testid="sog-bar" x={x0} y={48 - ha} width={bw} height={ha} rx="1.2" fill={ca} />
                  <rect data-testid="sog-bar" x={x0 + bw + 1} y={48 - hh} width={bw} height={hh} rx="1.2" fill={ch} />
                  <text x={x0 + bw * 0.5} y={48 - ha - 1.5} textAnchor="middle" className="sm-t">{sog.away[i]}</text>
                  <text x={x0 + bw * 1.5 + 1} y={48 - hh - 1.5} textAnchor="middle" className="sm-t">{sog.home[i]}</text>
                  <text x={i * W + W / 2} y="58" textAnchor="middle" className="sm-t dim">{l}</text>
                </g>
              );
            })}
          </svg>
          <p className="sm-key"><i style={{ background: ca }} />{s[0].short} <b>{tot(sog.away)}</b><i style={{ background: ch }} />{s[1].short} <b>{tot(sog.home)}</b></p>
        </div>
        <svg className="sm-rink" viewBox={venueViewBox('hockey')} role="img" aria-label={`Rink with ${d.shots.points.length} located shots`}>
          <Rink />
          {d.shots.points.map((p) => {
            const { x, y } = venuePos('hockey', p);
            const c = p.side === 'away' ? ca : ch;
            return p.made
              ? <circle key={p.id} data-testid="rink-goal" cx={x} cy={y} r={dot * 1.5} fill={c} stroke="#fff" strokeWidth=".5" />
              : <circle key={p.id} cx={x} cy={y} r={dot * 0.8} fill={c} opacity={p.result === 'save' ? 0.75 : 0.28} />;
          })}
        </svg>
      </div>
    </Mod>
  );
}

// ---------- soccer ----------
const PW = 105, PH = 68;
function Pitch() {
  const line = 'rgba(255,255,255,.4)';
  return (
    <g fill="none" stroke={line} strokeWidth=".35">
      <rect x="0" y="0" width={PW} height={PH} fill="rgba(46,120,80,.16)" />
      <line x1={PW / 2} y1="0" x2={PW / 2} y2={PH} />
      <circle cx={PW / 2} cy={PH / 2} r="9.15" />
      {[0, 1].map((e) => (
        <g key={e}>
          <rect x={e ? PW - 16.5 : 0} y="13.85" width="16.5" height="40.3" />
          <rect x={e ? PW - 5.5 : 0} y="24.85" width="5.5" height="18.3" />
          <rect x={e ? PW : -1.5} y="30.34" width="1.5" height="7.32" />
        </g>
      ))}
    </g>
  );
}
function SoccerModuleBase({ d }: { d: GameDetail }) {
  const pitchSvg = useSvgUnit<SVGSVGElement>();
  const momSvg = useSvgUnit<SVGSVGElement>();
  const s = sides(d);
  const shots = d.soccerShots;
  if (!shots || !s) return null;
  const [ca, ch] = cols(d);
  const bins = shotBins(shots);
  const max = Math.max(1, ...bins.map((b) => Math.max(b.away, b.home)));
  const ta = shotTally(shots, 'away'), th = shotTally(shots, 'home');
  const label = `Located shots: ${s[0].short} ${ta.total} (${ta.on} on target), ${s[1].short} ${th.total} (${th.on} on target)`;
  const BW = 100 / bins.length;
  return (
    <Mod title="Shot map" sub={`${shots.length} located shots`} id="mod-soccer" label={label}>
      <svg ref={pitchSvg.ref} className="sm-pitch" viewBox={`-3 -3 ${PW + 6} ${PH + 6}`} role="img" aria-label={label}>
        <Pitch />
        {shots.map((q) => {
          const p = pitchPos(q);
          const x = (p.x / 100) * PW, y = (p.y / 100) * PH;
          const c = q.side === 'away' ? ca : ch;
          const title = <title>{[q.player, q.clock, q.result === 'goal' ? 'goal' : q.result === 'on' ? 'on target' : q.result === 'block' ? 'blocked' : 'off target'].filter(Boolean).join(' · ')}</title>;
          if (q.result === 'goal') return <g key={q.id} data-testid="soccer-shot" data-r="goal">{title}<circle cx={x} cy={y} r="2.1" fill={c} stroke="#fff" strokeWidth=".6" /><circle cx={x} cy={y} r="3.4" fill="none" stroke="#fff" strokeWidth=".35" /></g>;
          if (q.result === 'on') return <g key={q.id} data-testid="soccer-shot" data-r="on">{title}<circle cx={x} cy={y} r="1.5" fill={c} stroke="#fff" strokeWidth=".3" /></g>;
          if (q.result === 'block') return <g key={q.id} data-testid="soccer-shot" data-r="block">{title}<rect x={x - 1.3} y={y - 1.3} width="2.6" height="2.6" fill="none" stroke={c} strokeWidth=".55" /></g>;
          return <g key={q.id} data-testid="soccer-shot" data-r="off">{title}<circle cx={x} cy={y} r="1.4" fill="none" stroke={c} strokeWidth=".55" opacity=".85" /></g>;
        })}
        <text x="2" y="-0.8" className="sm-t dim end">{s[1].short} attacks ←</text>
        <text x={PW - 2} y="-0.8" textAnchor="end" className="sm-t dim end">→ {s[0].short} attacks</text>
      </svg>
      <p className="sm-key">
        <span>● goal</span><span>● on target</span><span>▢ blocked</span><span>○ off target</span>
      </p>
      <div className="sm-pair">
        {([['away', s[0], ca, ta], ['home', s[1], ch, th]] as const).map(([k, sd, c, t]) => (
          <p key={k}><i style={{ background: c }} /><b>{sd.short}</b> {t.total} shots · {t.on} on target{t.goals ? ` · ${t.goals} goal${t.goals === 1 ? '' : 's'}` : ''}{t.blocked ? ` · ${t.blocked} blocked` : ''}</p>
        ))}
      </div>
      <h4 className="sm-sub">Shots by quarter hour</h4>
      <svg ref={momSvg.ref} className="sm-mom" viewBox="0 0 100 44" role="img" aria-label="Shots per 15 minutes, away above the line, home below">
        <line x1="0" y1="22" x2="100" y2="22" stroke="rgba(255,255,255,.3)" strokeWidth=".4" />
        {bins.map((b, i) => (
          <g key={b.label}>
            <rect data-testid="mom-bar" x={i * BW + BW * 0.18} y={22 - (b.away / max) * 18} width={BW * 0.64} height={(b.away / max) * 18} fill={ca} />
            <rect x={i * BW + BW * 0.18} y={22} width={BW * 0.64} height={(b.home / max) * 18} fill={ch} />
            {b.goals > 0 && <text x={i * BW + BW / 2} y="3.6" textAnchor="middle" className="sm-t">{'⚽'.repeat(Math.min(3, b.goals))}</text>}
            <text x={i * BW + BW / 2} y="43.4" textAnchor="middle" className="sm-t dim">{b.label}</text>
          </g>
        ))}
      </svg>
    </Mod>
  );
}

// ---------- football ----------
const KIND_WORD: Record<string, string> = { td: 'TD', fg: 'FG', turnover: 'TO', punt: 'PUNT', other: '' };
function FootballModuleBase({ d }: { d: GameDetail }) {
  const s = sides(d);
  const dr = d.drives;
  if (!dr || dr.length < 2 || !s) return null;
  const [ca, ch] = cols(d);
  const tally = driveTally(dr);
  const col = (side: 'away' | 'home') => (side === 'away' ? ca : ch);
  const ball = d.ball;
  const label = `${dr.length} drives: ${s[0].short} ${tally.away.drives} for ${tally.away.yards} yards, ${s[1].short} ${tally.home.drives} for ${tally.home.yards} yards`;
  const word = (k: string, r?: string) => ({ td: 'touchdown', fg: 'field goal', turnover: 'turnover', punt: 'punt' } as Record<string, string>)[k] ?? (r || 'drive');
  const tvRows = isTvLayout();
  // R20 (sports audit, Dec 2026): every drive is its own D-pad stop (the chart was one stop, so a TV viewer could not read a single drive)
  return (
    <section className="gm-panel sm-mod" data-testid="mod-football" aria-label={label}>
      <h3 className="gm-h">Drive chart<small className="gp-tier">{`${dr.length} drives`}</small></h3>
      <div className="sm-fb-ends"><span style={{ color: ch }}>{s[1].short} end zone</span><span style={{ color: ca }}>{s[0].short} end zone</span></div>
      <FocusSection focusKey="GM-drives" className="sm-fb" as="ul">
        {dr.map((x, i) => {
          const bar = driveBar(x);
          const team = x.side === 'away' ? s[0].short : s[1].short;
          const rowLabel = `${x.period ? `Quarter ${x.period}, ` : ''}${team} drive${x.yards != null ? `, ${x.yards} yards` : ''}, ${word(x.kind, x.result)}`;
          const cells = (
            <>
              <span className="sm-fb-q">{x.period ? `Q${x.period}` : ''}</span>
              <span className="sm-fb-track">
                <i className="sm-fb-bar" style={{ left: `${bar.x}%`, width: `${bar.w}%`, background: col(x.side) }} />
                <em className={`sm-fb-res k-${x.kind}`} style={{ [x.side === 'away' ? 'left' : 'right']: `${x.side === 'away' ? Math.min(92, bar.x + bar.w) : Math.min(92, 100 - bar.x)}%` }}>{KIND_WORD[x.kind] || x.result}</em>
              </span>
              <span className="sm-fb-y">{x.yards != null ? `${x.yards} yd` : ''}</span>
            </>
          );
          // a drive row is only a focus stop for the remote (TV); on touch it is plain text, not a 16px tap target
          return tvRows ? (
            <Focusable key={x.id} as="li" testId="drive-row" focusKey={`GM-drive-${i}`} className={`k-${x.kind}`} label={rowLabel}>
              {cells}
            </Focusable>
          ) : (
            <li key={x.id} data-testid="drive-row" className={`k-${x.kind}`} aria-label={rowLabel}>
              {cells}
            </li>
          );
        })}
        {ball && (
          <li data-testid="ball-row" className="sm-fb-ball">
            <span className="sm-fb-q">Now</span>
            <span className="sm-fb-track"><b style={{ left: `${driveX(ball.side, ball.progress)}%` }}>{'●'}</b></span>
            <span className="sm-fb-y">{ball.text ?? ''}</span>
          </li>
        )}
      </FocusSection>
      <p className="sm-key"><i style={{ background: ca }} />{s[0].short} drives right <b>{tally.away.drives}</b> · {tally.away.yards} yd<i style={{ background: ch }} />{s[1].short} drives left <b>{tally.home.drives}</b> · {tally.home.yards} yd</p>
    </section>
  );
}

// memoised: the live poll replaces `d` every few seconds, but these SVG scenes only change when their own inputs do
export const BaseballModule = memo(BaseballModuleBase);
export const HockeyModule = memo(HockeyModuleBase);
export const SoccerModule = memo(SoccerModuleBase);
export const FootballModule = memo(FootballModuleBase);

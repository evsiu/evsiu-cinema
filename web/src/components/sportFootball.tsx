// Football modules of the game page (batch 4): the field-position strip (the ball and the line to gain while a game is on; each side's average
// starting spot once drives exist), drive efficiency bars, passing / rushing / receiving / defence leaders from the box score, and the scoring
// summary by quarter. Counts and sums of what the feed gave: no model, no estimate. Chromium 85 safe; HTML labels over plain shapes.
import { useMemo } from 'react';
import { useNavigate } from 'react-router-dom';
import { Focusable } from '../nav/spatial';
import { driveRows, driveStats, fieldWord, footballLeaders, scoreWord, scoringByPeriod } from '../../../shared/football-ui';
import { driveX } from '../../../shared/sports-game-ui';
import type { GameDetail, SportSide } from '../../../shared/sports';
import { Badge } from '../pages/sportsHub';
import { pairColors } from '../pages/gameParts';
import { playerPath } from '../pages/PlayerPage';
import { Mod } from './sportScore';
import '../styles/sports-b4.css';

// ---------- field position ----------
/** the field as 12 sections (end zone, ten 10-yard bands, end zone): away drives to the right, home to the left (as the drive chart draws it) */
export function FBField({ d }: { d: GameDetail }) {
  const [away, home] = d.game.sides! as [SportSide, SportSide];
  const [ca, ch] = pairColors(away, home);
  const ball = d.ball;
  const stats = useMemo(() => (d.drives && d.drives.length >= 2 ? { a: driveStats(d.drives, 'away'), h: driveStats(d.drives, 'home') } : undefined), [d.drives]);
  if (!ball && !stats) return null;
  // the playing field is 100 yards between two 10 % end zones: position p (0..100 across, left to right) sits at 10 + 0.8 p percent
  const at = (p: number) => `${10 + 0.8 * Math.max(0, Math.min(100, p))}%`;
  const side = ball ? (ball.side === 'away' ? away : home) : undefined;
  const bx = ball ? driveX(ball.side, ball.progress) : 0;
  const dir = ball ? (ball.side === 'away' ? 1 : -1) : 1;
  const gainX = ball && ball.distance ? bx + dir * ball.distance : undefined;
  const label = ball
    ? `Field position: ${ball.text ?? `${side!.short} ${fieldWord(ball.progress)}`}`
    : `Average starting field position: ${away.short} ${fieldWord(stats!.a.avgStart ?? 0)}, ${home.short} ${fieldWord(stats!.h.avgStart ?? 0)}`;
  return (
    <Mod title="Field position" sub={ball ? 'the ball now' : 'where drives started'} id="mod-field" label={label}>
      <div className="b4-field" role="img" aria-label={label}>
        <span className="b4-ez l" style={{ background: `#${ch}` }} /><span className="b4-ez r" style={{ background: `#${ca}` }} />
        <div className="b4-yards">{Array.from({ length: 11 }, (_, i) => <i key={i} style={{ left: at(i * 10) }} />)}</div>
        {ball && (
          <>
            {gainX !== undefined && gainX >= 0 && gainX <= 100 && <i className="b4-gain" style={{ left: at(gainX) }} data-testid="field-gain" />}
            <i className="b4-ball" style={{ left: at(bx), background: `#${ball.side === 'away' ? ca : ch}` }} data-testid="field-ball" />
          </>
        )}
        {!ball && stats && ([['away', stats.a, ca, away], ['home', stats.h, ch, home]] as const).map(([k, s, c, sd]) => (
          s.avgStart !== undefined ? <i key={k} className={`b4-start ${k}`} style={{ left: at(driveX(k, s.avgStart)), borderColor: `#${c}` }} data-testid={`field-start-${k}`}><b>{sd.short}</b></i> : null
        ))}
      </div>
      <div className="b4-field-ends"><span style={{ color: `#${ch}` }}>{home.short} end zone</span><span style={{ color: `#${ca}` }}>{away.short} end zone</span></div>
      {ball ? (
        <p className="b4-read" data-testid="field-read"><b>{ball.text ?? `${side!.short} ball`}</b><span>{side!.short} drives {ball.side === 'away' ? 'right' : 'left'}</span>{ball.distance ? <em>{ball.distance} to go</em> : null}</p>
      ) : (
        <p className="b4-read" data-testid="field-read">
          <span><b style={{ color: `#${ca}` }}>{away.short}</b> average start {stats!.a.avgStart !== undefined ? fieldWord(stats!.a.avgStart) : '–'}</span>
          <span><b style={{ color: `#${ch}` }}>{home.short}</b> {stats!.h.avgStart !== undefined ? fieldWord(stats!.h.avgStart) : '–'}</span>
        </p>
      )}
    </Mod>
  );
}

// ---------- drive efficiency ----------
export function FBDrives({ d }: { d: GameDetail }) {
  const [away, home] = d.game.sides! as [SportSide, SportSide];
  const [ca, ch] = pairColors(away, home);
  const rows = useMemo(() => (d.drives ? driveRows(driveStats(d.drives, 'away'), driveStats(d.drives, 'home')) : []), [d.drives]);
  if (rows.length < 3) return null;
  return (
    <Mod title="Drive efficiency" sub={`${d.drives!.length} drives`} id="mod-fb-drives" label={`Drive efficiency: ${rows.map((r) => `${r.label} ${away.short} ${r.away}, ${home.short} ${r.home}`).join('; ')}`}>
      <div className="gm-mb-head"><span><Badge s={away} size={26} />{away.name}</span><span>{home.name}<Badge s={home} size={26} /></span></div>
      <div className="gm-mb">
        {rows.map((r) => (
          <Focusable key={r.label} as="div" className="gm-mb-row k-bar" testId={`drive-eff-${r.label}`} label={`${r.label}: ${away.short} ${r.away}, ${home.short} ${r.home}`}>
            <b className={`gm-mb-v a${r.lead === 'away' ? ' lead' : ''}`} style={r.lead === 'away' ? { color: `#${ca}` } : undefined}>{r.away}</b>
            <span className="gm-mb-l">{r.label}</span>
            <b className={`gm-mb-v h${r.lead === 'home' ? ' lead' : ''}`} style={r.lead === 'home' ? { color: `#${ch}` } : undefined}>{r.home}</b>
            <span className="gm-mb-bars" aria-hidden="true">
              <span className="gm-mb-half a"><i style={{ width: `${r.af * 100}%`, background: `#${ca}`, opacity: r.lead === 'home' ? 0.45 : 1 }} /></span>
              <span className="gm-mb-half h"><i style={{ width: `${r.hf * 100}%`, background: `#${ch}`, opacity: r.lead === 'away' ? 0.45 : 1 }} /></span>
            </span>
          </Focusable>
        ))}
      </div>
      <p className="b4-note">From the drive log. A three-and-out is three plays or fewer ending in a punt.</p>
    </Mod>
  );
}

// ---------- leaders ----------
export function FBLeaders({ d }: { d: GameDetail }) {
  const nav = useNavigate();
  const [away, home] = d.game.sides! as [SportSide, SportSide];
  const [ca, ch] = pairColors(away, home);
  const sets = useMemo(() => footballLeaders(d.boxscore), [d.boxscore]);
  if (!sets.length) return null;
  return (
    <Mod title="Game leaders" sub="from the box score" id="mod-fb-leaders" label="Passing, rushing, receiving and defence leaders of each team">
      <div className="gm-pf-head"><span><Badge s={away} size={26} />{away.short}</span><span>{home.short}<Badge s={home} size={26} /></span></div>
      {sets.map((s) => (
        <div key={s.key} className="b4-ld-set" data-testid={`fb-leaders-${s.key}`}>
          <em>{s.label}</em>
          <div className="b4-ld-pair">
            {([['away', s.away, ca], ['home', s.home, ch]] as const).map(([k, list, c]) => (
              <div key={k} className="b4-ld-col">
                {list.length ? list.map((p) => (
                  <Focusable key={p.name} as="div" className="b4-ld-p" style={{ ['--tc' as string]: `#${c}` }} onEnter={() => p.athleteId && nav(playerPath(d.league, p.athleteId))} testId={`fb-leader-${p.athleteId ?? p.name}`} label={`${p.name}, ${s.label}: ${p.line}. Player page`}>
                    <b>{p.name}{p.pos && <small>{p.pos}</small>}</b>
                    <span>{p.line}</span>
                  </Focusable>
                )) : <div className="b4-ld-p none" aria-hidden="true">–</div>}
              </div>
            ))}
          </div>
        </div>
      ))}
    </Mod>
  );
}

// ---------- scoring summary ----------
export function FBScoring({ d }: { d: GameDetail }) {
  const [away, home] = d.game.sides! as [SportSide, SportSide];
  const [ca, ch] = pairColors(away, home);
  const groups = useMemo(() => scoringByPeriod(d.timeline ?? []), [d.timeline]);
  if (!groups.length) return null;
  const n = groups.reduce((a, g) => a + g.items.length, 0);
  return (
    <Mod title="Scoring summary" sub={`${n} scores`} id="mod-fb-scoring" label="Every score of the game, by quarter">
      {groups.map((g) => (
        <div key={g.period} className="b4-sc-q" data-testid={`fb-scoring-${g.label}`}>
          <h4 className="b4-sub">{g.label}</h4>
          <ol>
            {g.items.map((t) => {
              const s = t.side === 'home' ? home : away;
              const c = t.side === 'home' ? ch : ca;
              const [pa, ph] = (t.score ?? '').split('–');
              return (
                <Focusable key={t.id} as="li" className="b4-sc" style={{ ['--tc' as string]: `#${c}` }} testId="fb-score-row" label={`${s.short} ${scoreWord(t)}, ${t.clock}: ${t.text}${t.score ? `. ${away.short} ${pa}, ${home.short} ${ph}` : ''}`}>
                  <span className="b4-sc-k" style={{ background: `#${c}` }}>{scoreWord(t)}</span>
                  <span className="b4-sc-x"><b><Badge s={s} size={22} />{s.short}<small>{t.clock}</small></b><span>{t.text}</span></span>
                  {t.score && <span className="b4-sc-s"><b className={t.side === 'away' ? 'on' : ''}>{pa}</b><i>–</i><b className={t.side === 'home' ? 'on' : ''}>{ph}</b></span>}
                </Focusable>
              );
            })}
          </ol>
        </div>
      ))}
    </Mod>
  );
}

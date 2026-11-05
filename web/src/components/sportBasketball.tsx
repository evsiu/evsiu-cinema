// Basketball modules of the game page (batch 4): the shot-zone summary (where each side shot from, how often and how well, from the feed's measured
// shot locations) and the box score split into starters, bench and did-not-play with +/-. Counts of what the feed reported: no model, no estimate.
// A shot the feed did not locate is not in the zones, and the panel says so. Chromium 85 safe, HTML labels over plain SVG shapes.
import { useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Focusable, FocusSection } from '../nav/spatial';
import { bbColumns, plusMinus, shotDiet, splitBox, zoneSummary, ZONES, type ZoneKey } from '../../../shared/basketball-ui';
import type { BoxRow, GameDetail, SportSide } from '../../../shared/sports';
import { Badge } from '../pages/sportsHub';
import { pairColors } from '../pages/gameParts';
import { playerPath } from '../pages/PlayerPage';
import { Mod } from './sportScore';
import '../styles/sports-b4.css';

// ---------- shot zones ----------
// The half court in feet, drawn from the baseline up (svg y = 47 - feet from the baseline): the three-point arc (23.75 ft, 22 ft in the corners), the lane, the rim circle.
const ARC = 'M3 47 L3 32.8 A23.75 23.75 0 0 1 47 32.8 L47 47 Z';
const pct = (n: number) => `${Math.round(n * 100)}%`;

function ZoneMap({ cells, color }: { cells: ReturnType<typeof zoneSummary>['zones']; color: string }) {
  const max = Math.max(1, ...cells.map((c) => c.att));
  const fill = (k: ZoneKey) => {
    const c = cells.find((x) => x.key === k)!;
    return c.att ? `#${color}` : 'rgba(255,255,255,.04)';
  };
  const op = (k: ZoneKey) => {
    const c = cells.find((x) => x.key === k)!;
    return c.att ? 0.22 + 0.7 * (c.att / max) : 1;
  };
  return (
    <svg className="b4-zmap" viewBox="0 0 50 47" role="img" aria-label="Half court coloured by where the shots were taken: the darker the zone, the more attempts" data-testid="zone-map">
      <rect x="0" y="0" width="50" height="47" fill={fill('ab3')} fillOpacity={op('ab3')} />
      <rect x="0" y="32.8" width="3" height="14.2" fill={fill('c3')} fillOpacity={op('c3')} data-zone="c3" />
      <rect x="47" y="32.8" width="3" height="14.2" fill={fill('c3')} fillOpacity={op('c3')} data-zone="c3" />
      <path d={ARC} fill={fill('mid')} fillOpacity={op('mid')} data-zone="mid" />
      <rect x="17" y="28" width="16" height="19" fill={fill('paint')} fillOpacity={op('paint')} data-zone="paint" />
      <path d="M20.5 47 A4.5 4.5 0 0 1 29.5 47 Z" fill={fill('ra')} fillOpacity={op('ra')} data-zone="ra" />
      <circle cx="25" cy="41.75" r="4.5" fill={fill('ra')} fillOpacity={op('ra')} />
      <g fill="none" stroke="rgba(255,255,255,.55)" strokeWidth=".35">
        <rect x=".2" y=".2" width="49.6" height="46.6" />
        <path d="M3 47 L3 32.8 A23.75 23.75 0 0 1 47 32.8 L47 47" />
        <rect x="17" y="28" width="16" height="19" />
        <circle cx="25" cy="28" r="6" />
        <circle cx="25" cy="41.75" r=".9" />
        <path d="M21 44 L29 44" />
      </g>
    </svg>
  );
}

export function BBZones({ d }: { d: GameDetail }) {
  const [away, home] = d.game.sides! as [SportSide, SportSide];
  const [ca, ch] = pairColors(away, home);
  const [who, setWho] = useState<'away' | 'home'>('away');
  const pts = d.shots!.points;
  const za = useMemo(() => zoneSummary(pts.filter((p) => p.side === 'away')), [pts]);
  const zh = useMemo(() => zoneSummary(pts.filter((p) => p.side === 'home')), [pts]);
  if (!za.att && !zh.att) return null;
  const da = shotDiet(za), dh = shotDiet(zh);
  const cur = who === 'away' ? za : zh;
  const mx = Math.max(1, ...za.zones.map((c) => c.att), ...zh.zones.map((c) => c.att));
  const cell = (z: typeof za, k: ZoneKey) => z.zones.find((c) => c.key === k)!;
  const fmt = (c: { made: number; att: number; pct: number | undefined }) => (c.att ? `${c.made}/${c.att}` : '–');
  return (
    <Mod title="Shot zones" sub={`${pts.length} located shots`} id="mod-zones" label={`Located shots by zone: ${away.short} ${za.made} of ${za.att}, ${home.short} ${zh.made} of ${zh.att}`}>
      <div className="b4-zones">
        <div className="b4-zmap-box">
          <FocusSection focusKey="B4-zone-who" className="gm-seg" row>
            {([['away', away], ['home', home]] as const).map(([k, s]) => (
              <Focusable key={k} className={`chip sm${who === k ? ' on' : ''}`} selected={who === k} onEnter={() => setWho(k)} testId={`zones-who-${k}`}>{s.short}</Focusable>
            ))}
          </FocusSection>
          <ZoneMap cells={cur.zones} color={who === 'away' ? ca : ch} />
          <p className="b4-note">Darker = more attempts. {cur.made} of {cur.att} located shots made.</p>
        </div>
        <div className="b4-zrows" data-testid="zone-rows">
          <div className="b4-zrow head"><span /><b>{away.short}</b><span className="b4-zl mid" /><b>{home.short}</b></div>
          {ZONES.map((z) => {
            const a = cell(za, z.key), h = cell(zh, z.key);
            return (
              <Focusable key={z.key} as="div" className="b4-zrow" testId={`zone-${z.key}`} label={`${z.label}: ${away.short} ${a.made} of ${a.att}${a.pct !== undefined ? ` (${pct(a.pct)})` : ''}, ${home.short} ${h.made} of ${h.att}${h.pct !== undefined ? ` (${pct(h.pct)})` : ''}`}>
                <span className="b4-zl">{z.label}</span>
                <span className="b4-zc a"><i style={{ width: `${(a.att / mx) * 100}%`, background: `#${ca}` }} /><b>{fmt(a)}{a.pct !== undefined && <small> {pct(a.pct)}</small>}</b></span>
                <span className="b4-zl mid" aria-hidden="true" />
                <span className="b4-zc h"><i style={{ width: `${(h.att / mx) * 100}%`, background: `#${ch}` }} /><b>{fmt(h)}{h.pct !== undefined && <small> {pct(h.pct)}</small>}</b></span>
              </Focusable>
            );
          })}
        </div>
      </div>
      {(da || dh) && (
        <p className="b4-diet" data-testid="zone-diet">
          {da && <span><b style={{ color: `#${ca}` }}>{away.short}</b> {pct(da.three)} of located shots were threes, {pct(da.rim)} at the rim</span>}
          {dh && <span><b style={{ color: `#${ch}` }}>{home.short}</b> {pct(dh.three)} threes, {pct(dh.rim)} at the rim</span>}
        </p>
      )}
      <p className="b4-note">Free throws and shots the feed did not locate are not in the zones.</p>
    </Mod>
  );
}

// ---------- box score: starters, bench, did not play ----------
export function BBBox({ d }: { d: GameDetail }) {
  const nav = useNavigate();
  const [t, setT] = useState(0);
  const [away, home] = d.game.sides! as [SportSide, SportSide];
  const [ca, ch] = pairColors(away, home);
  const team = d.boxscore![Math.min(t, d.boxscore!.length - 1)]!;
  const g = team.groups[0];
  const split = useMemo(() => (g ? splitBox(g) : undefined), [g]);
  if (!g || !split) return null;
  const keep = bbColumns(g.columns);
  const must = new Set(['MIN', 'PTS', 'REB', 'AST', '+/-']); // the columns a phone keeps
  const mobile = keep.filter((i) => must.has(g.columns[i]!.toUpperCase())).length;
  const topPts = Math.max(0, ...g.rows.map((r) => Number(r.values[g.columns.findIndex((c) => c.toUpperCase() === 'PTS')]) || 0));
  const ptsI = g.columns.findIndex((c) => c.toUpperCase() === 'PTS');
  const row = (r: BoxRow) => (
    <Focusable key={r.name} as="div" className={`gm-bx-row b4-bx-row${r.athleteId ? ' plink' : ''}`} onEnter={() => r.athleteId && nav(playerPath(d.league, r.athleteId))} testId={`box-player-${r.athleteId ?? r.name}`} label={`${r.name}${r.pos ? `, ${r.pos}` : ''}: ${keep.map((i) => `${g.columns[i]} ${r.values[i] ?? '–'}`).join(', ')}. Player page`}>
      <span className="b4-bx-name">{r.name}{r.pos && <small>{r.pos}</small>}</span>
      {keep.map((i) => {
        const c = g.columns[i]!.toUpperCase();
        const pm = c === '+/-' ? plusMinus(r.values[i]) : undefined;
        const hot = c === 'PTS' && topPts > 0 && Number(r.values[ptsI]) === topPts;
        return <em key={i} className={`${must.has(c) ? '' : 'opt '}${c === 'PTS' ? 'pts ' : ''}${hot ? 'hot ' : ''}${pm !== undefined ? (pm > 0 ? 'pos' : pm < 0 ? 'neg' : '') : ''}`}>{r.values[i] ?? '–'}</em>;
      })}
    </Focusable>
  );
  const head = (label: string) => (
    <div className="gm-bx-row b4-bx-row head"><span>{label}</span>{keep.map((i) => <b key={i} className={must.has(g.columns[i]!.toUpperCase()) ? '' : 'opt'}>{g.columns[i]}</b>)}</div>
  );
  return (
    <section className="gm-panel b4-bx" data-testid="boxscore" aria-label="Box score">
      <h3 className="gm-h">Box score<small className="gp-tier" data-testid="bb-box">starters and bench</small></h3>
      <FocusSection focusKey="GP-box-tabs" className="gm-seg" row>
        {d.boxscore!.map((b, i) => (
          <Focusable key={b.team.name} className={`chip sm${i === t ? ' on' : ''}`} style={i === t ? { boxShadow: `inset 0 -3px 0 #${b.team.name === away.name ? ca : ch}` } : undefined} onEnter={() => setT(i)} testId={`box-${i}`} selected={i === t}>
            <Badge s={b.team} size={22} /> {b.team.short}
          </Focusable>
        ))}
      </FocusSection>
      <div className="gm-bx b4-bx-table" style={{ ['--c' as string]: keep.length, ['--cm' as string]: mobile }}>
        <div data-testid="bb-box-starters">{head('Starters')}{split.starters.map(row)}</div>
        {split.bench.length > 0 && <div data-testid="bb-box-bench">{head('Bench')}{split.bench.map(row)}</div>}
        {g.totals && (
          <div className="gm-bx-row b4-bx-row tot"><span>Totals</span>{keep.map((i) => <em key={i} className={must.has(g.columns[i]!.toUpperCase()) ? '' : 'opt'}>{g.totals![i] || ''}</em>)}</div>
        )}
      </div>
      {split.dnp.length > 0 && (
        <p className="b4-dnp" data-testid="bb-box-dnp"><b>Did not play</b> {split.dnp.map((r) => `${r.name}${r.dnp ? ` (${r.dnp.toLowerCase()})` : ''}`).join(', ')}</p>
      )}
    </section>
  );
}

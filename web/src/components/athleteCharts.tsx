// The player and team pages' number pieces, split out of athlete.tsx (sports audit, Dec 2026) so the Sports hub's shared chunk does not carry
// them: the count-up number, the radar of percentiles, the mirrored comparison bars and the split averages. Plain SVG / CSS, transform +
// opacity animations only, all off for prefers-reduced-motion.
import { useEffect, useState } from 'react';
import { isNum, num } from './athlete';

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

export const ordinal = (n: number) => {
  const r = n % 100;
  return `${n}${r >= 11 && r <= 13 ? 'th' : (['th', 'st', 'nd', 'rd'][n % 10] ?? 'th')}`;
};
/** 0..100 → a tone class: bands are the usual "elite / good / average / below" split */
export const tone = (pct: number) => (pct >= 80 ? 'elite' : pct >= 55 ? 'good' : pct >= 30 ? 'avg' : 'low');

export interface RadarRow { label: string; pct: number; value?: string }

/** a radar of percentiles (centre = worst, outer ring = best, dashed ring = league median); `sel` lights one axis */
export function Radar({ rows, sel, size = 320, mini = false }: { rows: RadarRow[]; sel?: number; size?: number; mini?: boolean }) {
  const n = rows.length;
  if (n < 3) return null;
  const C = 160, R = mini ? 96 : 104;
  const at = (i: number, k: number): [number, number] => {
    const a = -Math.PI / 2 + (i * 2 * Math.PI) / n;
    return [C + Math.cos(a) * R * k, C + Math.sin(a) * R * k];
  };
  const ring = (k: number) => Array.from({ length: n }, (_, i) => at(i, k).join(',')).join(' ');
  const pts = rows.map((r, i) => at(i, Math.max(0.05, Math.min(1, r.pct / 100))));
  const hit = sel != null ? pts[sel] : undefined;
  return (
    <svg className={`ap-radar${mini ? ' mini' : ''}`} viewBox="0 0 320 320" width={size} height={size} role="img" aria-label={`Radar: ${rows.map((r) => `${r.label} ${ordinal(r.pct)} percentile`).join(', ')}`}>
      {[0.25, 0.5, 0.75, 1].map((k) => <polygon key={k} className={k === 0.5 ? 'ap-ring mid' : 'ap-ring'} points={ring(k)} />)}
      {rows.map((_, i) => { const [x, y] = at(i, 1); return <line key={i} className="ap-spoke" x1={C} y1={C} x2={x} y2={y} />; })}
      <g className="ap-shape">
        <polygon className="ap-area" points={pts.map((p) => p.join(',')).join(' ')} />
        {pts.map((p, i) => <circle key={i} className={`ap-dot${i === sel ? ' on' : ''}`} cx={p[0]} cy={p[1]} r={i === sel ? 7 : 4.5} />)}
      </g>
      {hit && <circle className="ap-halo" cx={hit[0]} cy={hit[1]} r={13} />}
      {rows.map((r, i) => {
        const [x, y] = at(i, 1.3);
        const dx = x - C;
        const anchor = Math.abs(dx) < 12 ? 'middle' : dx > 0 ? 'start' : 'end';
        return (
          <text key={r.label} className={`ap-axis${i === sel ? ' on' : ''}`} x={x + (anchor === 'start' ? -8 : anchor === 'end' ? 8 : 0)} y={y + 4} textAnchor={anchor}>
            {r.label}
            {!mini && <tspan className="ap-axis-v" x={x + (anchor === 'start' ? -8 : anchor === 'end' ? 8 : 0)} dy="15">{r.pct}</tspan>}
          </text>
        );
      })}
    </svg>
  );
}

/** a mirrored comparison bar: values on the outside, the label in the middle, two bars growing out from the centre (fractions 0..1) */
export function MirrorBar({ label, left, right, lf, rf, lead, sub }: { label: string; left: string; right: string; lf: number; rf: number; lead?: 'l' | 'r'; sub?: string }) {
  const f = (x: number) => Math.max(0.02, Math.min(1, x));
  return (
    <>
      <b className={`mr-v l${lead === 'l' ? ' lead' : ''}`}>{left}</b>
      <span className="mr-track l"><i style={{ ['--w' as string]: f(lf) }} /></span>
      <span className="mr-label">{label}{sub ? <small>{sub}</small> : null}</span>
      <span className="mr-track r"><i style={{ ['--w' as string]: f(rf) }} /></span>
      <b className={`mr-v r${lead === 'r' ? ' lead' : ''}`}>{right}</b>
    </>
  );
}

export interface LogGame { id: string; date: string; opp: string; home: boolean; result?: string; values: string[] }
export interface SplitRow { label: string; a: number; b: number; dp: number }
/** averages of every all-numeric game-log column for two groups of games ('a' / 'b'); needs two games on each side, hides the rest */
export function splitAverages(columns: string[], games: LogGame[], pick: (g: LogGame) => 'a' | 'b' | undefined, max = 6, first = -1): SplitRow[] {
  const A = games.filter((g) => pick(g) === 'a'), B = games.filter((g) => pick(g) === 'b');
  if (A.length < 2 || B.length < 2) return [];
  const out: SplitRow[] = [];
  columns.forEach((label, i) => {
    const all = [...A, ...B];
    if (!all.every((g) => isNum(g.values[i] ?? ''))) return;
    const mean = (gs: LogGame[]) => gs.reduce((s, g) => s + num(g.values[i]), 0) / gs.length;
    out.push({ label, a: mean(A), b: mean(B), dp: /\./.test(all.map((g) => g.values[i]).join('')) ? 1 : 1 });
  });
  const k = out.findIndex((r) => r.label === columns[first]);
  if (k > 0) out.unshift(out.splice(k, 1)[0]!);
  return out.slice(0, max);
}

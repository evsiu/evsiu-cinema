// Settings > Stats: one glass plate like every other list in Settings, a line per question. What is on the NAS now, everything that can be got on demand (an estimate
// from the server's random sample, server/src/catalog/reach.ts; "Counting" until it can say something) and this profile's watching.
// One cheap GET when Settings opens; the server answers from memory.
import { useEffect, useState } from 'react';
import type { AppStats, CinemaSource, ReachEstimate } from '../../../shared/types';
import { Focusable, FocusSection } from '../nav/spatial';

const fmt = (n: number) => n.toLocaleString('en-US');
/** a sampled figure is shown to the precision it has: thousands past 10,000, hundreds past 1,000 */
export function roundEstimate(n: number): number {
  return n >= 10_000 ? Math.round(n / 1000) * 1000 : n >= 1000 ? Math.round(n / 100) * 100 : n;
}

type Figure = { k: string; big: string; label: string; sub?: string };

/** one line of the plate: what it counts on the left, up to three thin figures in the same columns on every line. One D-pad stop per line */
export function StatRow({ k, label, hint, figures }: { k: string; label?: string; hint?: string; figures: Figure[] }) {
  const said = figures.map((f) => `${f.big} ${f.label}${f.sub ? `, ${f.sub}` : ''}`).join('. ');
  return (
    <Focusable as="div" focusKey={`STATS-${k}`} className={`setting stat-row${label ? '' : ' stat-row-wide'}`} testId={`stat-${k}`} label={`${label ? `${label}: ` : ''}${said}`}>
      {label && (
        <span className="stat-name">
          {label}
          {hint && <span className="stat-sub">{hint}</span>}
        </span>
      )}
      {figures.map((f) => (
        <span key={f.k} className="stat-fig" data-testid={`stat-${f.k}`}>
          <span className="stat-big">{f.big}</span>
          <span className="stat-label">{f.label}</span>
          {f.sub && <span className="stat-sub">{f.sub}</span>}
        </span>
      ))}
      {label && figures.length < 3 && <span className="stat-fig" aria-hidden />}
    </Focusable>
  );
}

/** what is said about a sampled figure: "Estimate" once it is within ±10 %, its 95 % range until then (a thin sample can
 * move by tens of thousands from one day to the next, so the range is part of the number, not a footnote) */
export function reachSub(r: ReachEstimate): string {
  if (r.precise) return 'Estimate';
  const lo = roundEstimate(r.low);
  const hi = roundEstimate(r.high);
  return lo === hi ? 'Estimate' : `Between ${fmt(lo)} and ${fmt(hi)}`;
}

/** the on-demand figure: an estimate once the sample can say something, "Counting" until then (never the library's count in its place) */
function reachFigure(k: string, label: string, r: ReachEstimate): Figure {
  if (!r.ready) return { k, big: 'Counting', label, sub: `${fmt(r.checked)} checked so far` };
  const sub = reachSub(r);
  return { k, big: `≈ ${fmt(roundEstimate(r.estimate))}`, label, sub: sub === 'Estimate' ? undefined : sub };
}

export function StatsSection({ source }: { source: CinemaSource }) {
  const [s, setS] = useState<AppStats | null | undefined>(undefined);
  useEffect(() => {
    let live = true;
    source.getStats().then((v) => live && setS(v), () => live && setS(null));
    return () => {
      live = false;
    };
  }, [source]);
  const lib = s?.library;
  const n = (x: number | undefined) => (x === undefined ? '–' : fmt(x));
  return (
    <section className="settings-section stats-section" id="stats" data-testid="stats">
      {s === null ? (
        <p className="muted" data-testid="stats-none">Stats aren’t available right now.</p>
      ) : (
        <FocusSection focusKey="SETTINGS-stats" className="settings-list stat-list">
          <StatRow
            k="library"
            label="In your library"
            figures={[
              { k: 'nas-movies', big: n(lib?.movies), label: 'Movies' },
              { k: 'nas-shows', big: n(lib?.shows), label: 'Shows' },
              { k: 'nas-episodes', big: n(lib?.episodes), label: 'Episodes' },
            ]}
          />
          {s?.reach && (
            <StatRow
              k="get"
              label="You can get"
              hint={s.reach.movie.ready || s.reach.show.ready ? 'Estimate' : undefined}
              figures={[reachFigure('get-movies', 'Movies', s.reach.movie), reachFigure('get-shows', 'Shows', s.reach.show)]}
            />
          )}
          <StatRow
            k="you"
            label="You’ve watched"
            figures={[
              { k: 'you-movies', big: n(s?.you.movies), label: s?.you.movies === 1 ? 'Movie' : 'Movies' },
              { k: 'you-hours', big: n(s?.you.hours), label: s?.you.hours === 1 ? 'Hour' : 'Hours' },
              { k: 'you-episodes', big: n(s?.you.episodes), label: s?.you.episodes === 1 ? 'Episode' : 'Episodes' },
            ]}
          />
        </FocusSection>
      )}
    </section>
  );
}

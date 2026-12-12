// Settings > Stats: quiet glass tiles in three short rows. What is on the NAS now, everything that can be got on demand (an estimate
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
const plural = (n: number, one: string) => `${fmt(n)} ${one}${n === 1 ? '' : 's'}`;

function Tile({ k, big, label, sub }: { k: string; big: string; label: string; sub?: string }) {
  return (
    <Focusable focusKey={`STATS-${k}`} className="stat-tile" testId={`stat-${k}`} label={`${label}: ${big}${sub ? `. ${sub}` : ''}`}>
      <span className="stat-big">{big}</span>
      <span className="stat-label">{label}</span>
      {sub && <span className="stat-sub">{sub}</span>}
    </Focusable>
  );
}

/** what the tile says under a sampled figure: "Estimate" once it is within ±10 %, its 95 % range until then (a thin sample can
 * move by tens of thousands from one day to the next, so the range is part of the number, not a footnote) */
export function reachSub(r: ReachEstimate): string {
  if (r.precise) return 'Estimate';
  const lo = roundEstimate(r.low);
  const hi = roundEstimate(r.high);
  return lo === hi ? 'Estimate' : `Between ${fmt(lo)} and ${fmt(hi)}`;
}

/** the on-demand figure: an estimate once the sample can say something, "Counting" until then (never the NAS count in its place) */
function reachTile(k: string, label: string, r: ReachEstimate | undefined) {
  return r?.ready ? (
    <Tile k={k} big={`≈ ${fmt(roundEstimate(r.estimate))}`} label={label} sub={reachSub(r)} />
  ) : (
    <Tile k={k} big="Counting" label={label} sub={r ? `${fmt(r.checked)} titles checked so far` : undefined} />
  );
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
  if (s === null) return null;
  const lib = s?.library;
  const dash = '–';
  return (
    <section className="settings-section stats-section" id="stats" data-testid="stats">
      <h2 className="row-title">Stats</h2>
      <FocusSection focusKey="SETTINGS-stats-nas" className="stat-tiles" row>
        <Tile k="nas-movies" big={lib ? fmt(lib.movies) : dash} label="Movies in your library" />
        <Tile k="nas-shows" big={lib ? fmt(lib.shows) : dash} label="Shows in your library" />
        <Tile k="nas-episodes" big={lib ? fmt(lib.episodes) : dash} label="Episodes in your library" />
      </FocusSection>
      {s?.reach && (
        <>
          <FocusSection focusKey="SETTINGS-stats-get" className="stat-tiles" row>
            {reachTile('get-movies', 'Movies you can get', s.reach.movie)}
            {reachTile('get-shows', 'Shows you can get', s.reach.show)}
          </FocusSection>
        </>
      )}
      <FocusSection focusKey="SETTINGS-stats-you" className="stat-tiles" row>
        <Tile k="you" big={s ? `${fmt(s.you.hours)} h` : dash} label="You’ve watched" sub={s ? `${plural(s.you.movies, 'movie')} · ${plural(s.you.episodes, 'episode')}` : ' '} />
      </FocusSection>
    </section>
  );
}

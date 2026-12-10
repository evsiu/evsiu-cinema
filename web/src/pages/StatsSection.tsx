// Settings > Stats: three quiet glass tiles. Movies and shows that can be watched (on the NAS now, plus everything an indexer can
// supply on demand, measured by the server's random sample: server/src/catalog/reach.ts) and this profile's own watching.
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

function Tile({ k, big, label, sub }: { k: string; big: string; label: string; sub: string }) {
  return (
    <Focusable focusKey={`STATS-${k}`} className="stat-tile" testId={`stat-${k}`} label={`${label}: ${big}. ${sub}`}>
      <span className="stat-big">{big}</span>
      <span className="stat-label">{label}</span>
      <span className="stat-sub">{sub}</span>
    </Focusable>
  );
}

const reachBig = (r: ReachEstimate | undefined, onNas: number) => (r?.ready ? `≈ ${fmt(roundEstimate(r.estimate))}` : fmt(onNas));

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
  const mv = s?.reach?.movie;
  const sh = s?.reach?.show;
  const ready = !!(mv?.ready && sh?.ready);
  return (
    <section className="settings-section stats-section" id="stats" data-testid="stats">
      <h2 className="row-title">Stats</h2>
      <FocusSection focusKey="SETTINGS-stats" className="stat-tiles" row>
        <Tile k="movies" big={s ? reachBig(mv, lib!.movies) : '–'} label="Movies" sub={s ? `${fmt(lib!.movies)} on the NAS` : ' '} />
        <Tile k="shows" big={s ? reachBig(sh, lib!.shows) : '–'} label="Shows" sub={s ? `${fmt(lib!.shows)} on the NAS · ${plural(lib!.episodes, 'episode')}` : ' '} />
        <Tile k="you" big={s ? `${fmt(s.you.hours)} h` : '–'} label="You’ve watched" sub={s ? `${plural(s.you.movies, 'movie')} · ${plural(s.you.episodes, 'episode')}` : ' '} />
      </FocusSection>
      {s?.reach && (
        <p className="stat-note" data-testid="stats-note">
          {ready ? `Ready to play now or on demand. Estimated from ${fmt(mv!.checked + sh!.checked)} titles checked at random.` : 'Counting what can be played on demand.'}
        </p>
      )}
    </section>
  );
}

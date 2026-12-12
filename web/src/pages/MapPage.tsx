// The Map tab (/map): your titles and the titles they point at, drawn edge to edge behind the glass top bar (no box, nothing
// clipped). The map itself is components/TasteMap.tsx; this page asks again while a profile's first map is still being built.
import { useEffect, useLayoutEffect, useMemo, useState } from 'react';
import { useApp, useData } from '../app/context';
import { TasteMap } from '../components/TasteMap';
import { EmptyState, ErrorNote, Spinner } from '../components/ui';
import { useInitialFocus } from '../nav/spatial';
import '../styles/taste-map.css';
import type { Galaxy } from '../../../shared/galaxy/types';
import { cleanTasteMap } from '../../../shared/catalog/taste-map';

export function MapPage() {
  const { source, profile, theme } = useApp();
  // the Map is always a night sky: with the day theme (a 'system' profile on a light-mode device) the top bar kept its dark
  // day labels over the black map and they all but vanished, so the page wears the night theme while it is open
  useLayoutEffect(() => {
    const root = document.documentElement;
    root.dataset.theme = 'night';
    return () => void (root.dataset.theme = theme);
  }, [theme]);
  const [tries, setTries] = useState(0);
  const { data: raw, error, reload } = useData(() => source.getTasteMap(), [profile?.id, tries], `map:${tries}`);
  // never trust the shape: a node without its title once blanked the whole app
  const data = useMemo(() => (raw ? cleanTasteMap(raw) : raw), [raw]);
  useEffect(() => {
    if (!data || data.ready) return;
    const t = setTimeout(() => setTries((n) => n + 1), 3000);
    return () => clearTimeout(t);
  }, [data]);
  // the galaxy (one shared file, cached by the browser for a day): wait for it a moment so the map opens in place, never jumps
  const [galaxy, setGalaxy] = useState<Galaxy | null | undefined>(undefined);
  useEffect(() => {
    let live = true;
    const give = setTimeout(() => live && setGalaxy((g) => (g === undefined ? null : g)), 2500);
    void source.getGalaxy().then((g) => live && setGalaxy(g), () => live && setGalaxy((g) => g ?? null));
    return () => {
      live = false;
      clearTimeout(give);
    };
  }, [source]);
  const ready = !!data?.ready && data.nodes.length > 0 && galaxy !== undefined;
  useInitialFocus(ready ? 'MAP-canvas' : null, [ready]);
  return (
    <div className="page map-page" data-testid="map-page">
      <h1 className="sr-only">Map</h1>
      {error && !data ? (
        <ErrorNote error={error} retry={reload} />
      ) : !data || !data.ready || (data.nodes.length > 0 && galaxy === undefined) ? (
        <Spinner />
      ) : !data.nodes.length ? (
        <EmptyState title="Watch or add a few titles and your map grows here." scene="list" testId="taste-map-empty" />
      ) : (
        <TasteMap data={data} galaxy={galaxy} />
      )}
    </div>
  );
}

// The Map tab (/map): your titles and the titles they point at, drawn edge to edge behind the glass top bar (no box, nothing
// clipped). The map itself is components/TasteMap.tsx; this page asks again while a profile's first map is still being built.
import { useEffect, useState } from 'react';
import { useApp, useData } from '../app/context';
import { TasteMap } from '../components/TasteMap';
import { EmptyState, ErrorNote, Spinner } from '../components/ui';
import { useInitialFocus } from '../nav/spatial';
import '../styles/taste-map.css';

export function MapPage() {
  const { source, profile } = useApp();
  const [tries, setTries] = useState(0);
  const { data, error, reload } = useData(() => source.getTasteMap(), [profile?.id, tries], `map:${tries}`);
  useEffect(() => {
    if (!data || data.ready) return;
    const t = setTimeout(() => setTries((n) => n + 1), 3000);
    return () => clearTimeout(t);
  }, [data]);
  const ready = !!data?.ready && data.nodes.length > 0;
  useInitialFocus(ready ? 'MAP-canvas' : null, [ready]);
  return (
    <div className="page map-page" data-testid="map-page">
      <h1 className="sr-only">Map</h1>
      {error && !data ? (
        <ErrorNote error={error} retry={reload} />
      ) : !data || !data.ready ? (
        <Spinner />
      ) : !data.nodes.length ? (
        <EmptyState title="Watch or add a few titles and your map grows here." scene="list" testId="taste-map-empty" />
      ) : (
        <TasteMap data={data} />
      )}
    </div>
  );
}

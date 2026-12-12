// The Map tab (/map): your titles and the titles they point at, drawn edge to edge behind the glass top bar (no box, nothing
// clipped). The map itself is components/TasteMap.tsx; this page asks again while a profile's first map is still being built.
import { useEffect, useLayoutEffect, useMemo, useState } from 'react';
import { useApp, useData } from '../app/context';
import { TasteMap } from '../components/TasteMap';
import { EmptyState, ErrorNote, Spinner } from '../components/ui';
import { FocusSection, Focusable, useInitialFocus } from '../nav/spatial';
import { usePageStateOf } from '../nav/restore';
import '../styles/taste-map.css';
import type { Galaxy } from '../../../shared/galaxy/types';
import { cleanTasteMap, isMapBasis, kindOnly } from '../../../shared/catalog/taste-map';
import type { MapBasis } from '../../../shared/types';
import { fadeSwap } from '../nav/pageFade';

const BASES: { id: MapBasis; label: string }[] = [{ id: 'all', label: 'Everything' }, { id: 'watched', label: 'Watched' }, { id: 'list', label: 'My List' }];
const KINDS: { id: 'all' | 'movie' | 'show'; label: string }[] = [{ id: 'all', label: 'Films & Shows' }, { id: 'movie', label: 'Films' }, { id: 'show', label: 'Shows' }];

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
  // what the map grows from (server side: picks follow the seeds) and which kind it shows (here: a filter of the same map);
  // both are page state, remembered on Back and a tab return, never part of the address
  const [basisRaw, setBasis] = usePageStateOf<string>('basis', 'all', true);
  const basis: MapBasis = isMapBasis(basisRaw) ? basisRaw : 'all';
  const [kindRaw, setKind] = usePageStateOf<string>('kind', 'all', true);
  const kind = kindRaw === 'movie' || kindRaw === 'show' ? kindRaw : 'all';
  const { data: raw, error, reload } = useData(() => source.getTasteMap(basis), [profile?.id, tries, basis], `map:${basis}:${tries}`);
  // never trust the shape: a node without its title once blanked the whole app
  const data = useMemo(() => (raw ? kindOnly(cleanTasteMap(raw), kind) : raw), [raw, kind]);
  useEffect(() => {
    if (!data || data.ready) return;
    const t = setTimeout(() => setTries((n) => n + 1), 3000);
    return () => clearTimeout(t);
  }, [data]);
  // the galaxy of every other title (tiny dots around yours) is not drawn: Edison (12 Dec) wants the first Map's look, every node
  // the same size. The engine and /api/galaxy stay; this is where it would be fetched again (source.getGalaxy()).
  const galaxy: Galaxy | null = null;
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
        <EmptyState
          title={basis === 'all' && kind === 'all' ? 'Watch or add a few titles and your map grows here.' : basis === 'watched' ? 'Nothing watched here yet.' : basis === 'list' ? 'Nothing on My List here yet.' : 'Nothing of this kind here yet.'}
          scene="list"
          testId="taste-map-empty"
        />
      ) : (
        <TasteMap key={`${basis}:${kind}`} data={data} galaxy={galaxy} />
      )}
      {data?.ready && (
        <div className="tm-filters" data-testid="taste-map-filters">
          <FocusSection focusKey="MAP-BASIS" className="sg-seg" row>
            {BASES.map((b) => (
              <Focusable key={b.id} focusKey={`MAP-BASIS-${b.id}`} className={`seg${basis === b.id ? ' on' : ''}`} selected={basis === b.id} onEnter={() => setBasis(b.id)} testId={`map-basis-${b.id}`} label={`Based on ${b.label}`}>
                {b.label}
              </Focusable>
            ))}
          </FocusSection>
          <FocusSection focusKey="MAP-KIND" className="sg-seg" row>
            {KINDS.map((k) => (
              <Focusable key={k.id} focusKey={`MAP-KIND-${k.id}`} className={`seg${kind === k.id ? ' on' : ''}`} selected={kind === k.id} onEnter={() => fadeSwap(() => setKind(k.id))} testId={`map-kind-${k.id}`}>
                {k.label}
              </Focusable>
            ))}
          </FocusSection>
        </div>
      )}
    </div>
  );
}

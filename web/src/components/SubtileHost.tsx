// Mounts the Hold-Select layer on demand: the layer's code (and its liquid, on capable devices) is a lazy chunk fetched while the app is idle,
// so none of it is in the initial JS. The host itself is only a store subscription.
import { lazy, Suspense, useEffect } from 'react';
import { useLayer } from './subtileStore';
import { warmSubtileFx } from '../fx/Libs';

const load = () => import('./SubtileLayer');
const Layer = lazy(load);

export function SubtileHost() {
  const layer = useLayer();
  useEffect(() => {
    const ric = (window as unknown as { requestIdleCallback?: (f: () => void, o?: { timeout: number }) => number }).requestIdleCallback;
    const go = () => {
      void load();
      warmSubtileFx();
    };
    const k = ric ? ric(go, { timeout: 5000 }) : (setTimeout(go, 3000) as unknown as number);
    return () => (ric ? (window as unknown as { cancelIdleCallback?: (n: number) => void }).cancelIdleCallback?.(k) : clearTimeout(k));
  }, []);
  return layer ? (
    <Suspense fallback={null}>
      <Layer />
    </Suspense>
  ) : null;
}

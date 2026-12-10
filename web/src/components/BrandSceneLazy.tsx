// The brand tiles' drawn scenes are ~5 KB gz of inline SVG: they come as their own chunk, fetched as soon as the app starts (long before
// the Home shelf has its data), so the initial bundle stays inside its budget without the tiles painting late. Until the chunk lands the tile
// keeps the same empty <svg> box (no layout shift).
import { lazy, Suspense } from 'react';

const load = () => import('./BrandScene');
// start now: by the time Home has data to draw a shelf, the chunk is there
if (typeof window !== 'undefined') void load().catch(() => undefined);
const Scene = lazy(() => load().then((m) => ({ default: m.BrandScene })));

export function BrandScene(props: { id: string; className?: string; look?: { accent: string; deep: string } }) {
  return (
    <Suspense fallback={<svg className={`brand-scene ${props.className ?? ''}`} viewBox="0 0 320 180" aria-hidden="true" focusable="false" />}>
      <Scene {...props} />
    </Suspense>
  );
}

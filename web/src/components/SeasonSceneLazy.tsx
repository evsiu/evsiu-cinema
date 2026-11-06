// The season / holiday tile art is 7 KB gz of inline SVG: it loads as its own chunk right after the first paint instead of weighing on the
// initial bundle. The tile (its gradient, label and focus ring) is already laid out, the picture fades in when the chunk lands.
import { lazy, Suspense } from 'react';
import type { SeasonTheme } from '../../../shared/catalog/collections';

const Scene = lazy(() => import('./SeasonScene').then((m) => ({ default: m.SeasonScene })));

export function SeasonScene({ theme, className = '', onReady }: { theme: SeasonTheme; className?: string; onReady?: (svg: SVGSVGElement) => void }) {
  return (
    <Suspense fallback={<svg className={`season-scene ${className}`} viewBox="0 0 320 180" aria-hidden="true" focusable="false" />}>
      <Scene theme={theme} className={className} onReady={onReady} />
    </Suspense>
  );
}
